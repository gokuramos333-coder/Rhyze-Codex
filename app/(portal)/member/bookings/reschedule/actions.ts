'use server';
import { complimentaryBooking, isComplimentaryClass } from '@/lib/catalog/class-pricing';
import { specialEventIdentity } from '@/lib/payments/black-friday-new-friend';
import { confirmAttendanceService } from '@/lib/payments/refund-review';
import { transferCreditAccountsInclude } from '@/lib/domain/transfers/transfer-credit-accounts';
import { completeWaitlistBooking, notifyWaitlistOpening } from '@/lib/domain/bookings/waitlist';
import { classTicketCanTransfer } from '@/lib/payments/class-ticket';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { evaluateTransferWindow } from '@/lib/domain/transfers/transfer-policy';
import { queueEmail } from '@/lib/notifications/email-queue';
import { bookingPolicySnapshotWithAccess } from '@/lib/domain/bookings/booking-access';
import { chargeAttendanceFee, refundAttendanceFee } from '@/lib/payments/attendance-fee';
import { vipEntitlementInclude } from '@/lib/domain/credits/vip-access';
import { transferBookingAccessType, currentTransferEntitlementAllowed } from '@/lib/domain/transfers/transfer-entitlement';

export async function rescheduleMemberBookingAction(formData: FormData) {
  const user = await requireArea('member');
  const bookingId = String(formData.get('bookingId') || '');
  const destinationId = String(formData.get('destinationId') || '');
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, userId: user.id, status: 'CONFIRMED' },
    include: {
      user: {
        include: {
          instructorProfile: true, creditAccounts: transferCreditAccountsInclude,
          memberships: {
            include: vipEntitlementInclude,
          },
        },
      },
      occurrence: { include: { template: true } },
    },
  });
  if (!booking || complimentaryBooking(booking.policySnapshot) || isComplimentaryClass(booking.occurrence)) redirect('/member/bookings');

  const reservation = await prisma.creditLedgerEntry.findFirst({
    where: { bookingId: booking.id, type: 'RESERVE' },
    include: {
      creditAccount: {
        include: {
          sourcePurchase: { select: { policyAcceptance: true, product: { select: { kind: true } } } },
        },
      },
    },
  });
  if (!classTicketCanTransfer(booking.policySnapshot) || !classTicketCanTransfer(reservation?.creditAccount.sourcePurchase?.policyAcceptance)) redirect('/member/bookings?result=class-ticket-transfer');
  const reservedProductKind = reservation?.creditAccount.sourcePurchase?.product.kind ?? null;
  const accessType = transferBookingAccessType({
    policySnapshot: booking.policySnapshot,
    bookingSource: booking.source,
    reservation,
    memberships: booking.user.memberships,
  });
  const policy = evaluateTransferWindow(booking.occurrence.startAt, new Date(), accessType);
  if (policy === 'BLOCKED') redirect('/member/bookings?result=reschedule-blocked');

  const feeCents = policy === 'FEE_500' ? 500 : 0;

  const requestedDestination = await prisma.classOccurrence.findFirst({
    where: {
      id: destinationId,
      status: 'SCHEDULED',
      startAt: {
        gte: new Date(),
        lte: new Date(booking.occurrence.startAt.getTime() + 14 * 24 * 60 * 60_000),
      },
    },
    include: { template: true },
  });
  if (!requestedDestination || isComplimentaryClass(requestedDestination)) redirect('/member/bookings?result=reschedule-destination');
  if (!await currentTransferEntitlementAllowed(prisma, { accessType, creditAccountId: (booking.policySnapshot as { creditAccountId?: string } | null)?.creditAccountId ?? reservation?.creditAccount.id, user: booking.user, sourceIsEvent: booking.occurrence.template.isEvent,
    destinationIsEvent: requestedDestination.template.isEvent, destinationStartsAt: requestedDestination.startAt, now: new Date() })) {
    redirect('/member/bookings?result=reschedule-destination');
  }
  const [requestedOccupied, requestedOverlap] = await Promise.all([
    prisma.booking.count({ where: { occurrenceId: destinationId, status: 'CONFIRMED' } }),
    prisma.booking.findFirst({
      where: {
        userId: user.id,
        id: { not: booking.id },
        status: 'CONFIRMED',
        occurrence: {
          startAt: { lt: requestedDestination.endAt },
          endAt: { gt: requestedDestination.startAt },
        },
      },
      select: { id: true },
    }),
  ]);
  if (
    requestedOverlap ||
    requestedOccupied + requestedDestination.historicalSignupCount + (requestedDestination.pendingTicketSeats ?? 0) >= requestedDestination.capacity
  ) {
    redirect('/member/bookings?result=reschedule-destination');
  }

  const preflightUser = await prisma.user.findUnique({ where: { id: user.id }, include: { instructorProfile: true, creditAccounts: transferCreditAccountsInclude, memberships: { include: vipEntitlementInclude } } });
  if (!preflightUser || !await currentTransferEntitlementAllowed(prisma, {
    creditAccountId: (booking.policySnapshot as { creditAccountId?: string } | null)?.creditAccountId ?? reservation?.creditAccount.id,
    accessType: transferBookingAccessType({ policySnapshot: booking.policySnapshot, bookingSource: booking.source, reservation, memberships: preflightUser.memberships }),
    user: preflightUser, sourceIsEvent: booking.occurrence.template.isEvent,
    destinationIsEvent: requestedDestination.template.isEvent, destinationStartsAt: requestedDestination.startAt, now: new Date(),
  })) redirect('/member/bookings?result=reschedule-destination');
  if ([booking.occurrenceId, destinationId].some(id => specialEventIdentity(id))) throw new Error('Special-event ticket changes require staff ticket management; no transfer fee was charged.');
  const feeResult = feeCents > 0
    ? await chargeAttendanceFee({
        bookingId,
        userId: user.id,
        stripeCustomerId: booking.user.stripeCustomerId,
        feeType: 'TRANSFER',
        amountCents: feeCents,
        idempotencyKey: `member-transfer-fee-${booking.id}-${booking.occurrenceId}-${destinationId}`,
      })
    : null;
  if (feeResult?.status === 'FAILED') {
    redirect('/member/bookings?result=reschedule-payment');
  }
  const paymentIntentId = feeResult?.status === 'SUCCEEDED'
    ? feeResult.paymentIntentId
    : undefined;

  const moved = await prisma.$transaction(async (tx) => {
    // Lock both rosters in a consistent order, including concurrent waitlist joins.
    for (const id of [...new Set([booking.occurrenceId, destinationId])].sort()) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
    }
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${bookingId}))`;
    const lockedBooking = await tx.booking.findUniqueOrThrow({where:{id:bookingId}});
    if (lockedBooking.updatedAt.getTime() !== booking.updatedAt.getTime()) throw Error('Booking changed; reload before transfer');
    const destination = await tx.classOccurrence.findFirst({
      where: {
        id: destinationId,
        status: 'SCHEDULED',
        startAt: {
          gte: new Date(),
          lte: new Date(booking.occurrence.startAt.getTime() + 14 * 24 * 60 * 60_000),
        },
      },
      include: { template: true },
    });
    if (!destination || isComplimentaryClass(destination)) return false;
    const currentUser = await tx.user.findUnique({ where: { id: user.id }, include: { instructorProfile: true, creditAccounts: transferCreditAccountsInclude, memberships: { include: vipEntitlementInclude } } });
    if (!currentUser || !await currentTransferEntitlementAllowed(tx, {
      creditAccountId: (booking.policySnapshot as { creditAccountId?: string } | null)?.creditAccountId ?? reservation?.creditAccount.id,
      accessType: transferBookingAccessType({ policySnapshot: booking.policySnapshot, bookingSource: booking.source, reservation, memberships: currentUser.memberships }),
      user: currentUser, sourceIsEvent: booking.occurrence.template.isEvent,
      destinationIsEvent: destination.template.isEvent, destinationStartsAt: destination.startAt, now: new Date() })) return false;
    const occupied = await tx.booking.count({ where: { occurrenceId: destinationId, status: 'CONFIRMED' } });
    if (occupied + destination.historicalSignupCount + (destination.pendingTicketSeats ?? 0) >= destination.capacity) return false;
    const overlap = await tx.booking.findFirst({
      where: {
        userId: user.id,
        id: { not: booking.id },
        status: 'CONFIRMED',
        occurrence: { startAt: { lt: destination.endAt }, endAt: { gt: destination.startAt } },
      },
    });
    if (overlap) return false;

    await tx.booking.update({
      where: { id: booking.id },
      data: {
        occurrenceId: destination.id,
        policySnapshot: {
          ...bookingPolicySnapshotWithAccess({
            currentSnapshot: booking.policySnapshot,
            accessType,
            accessProductKind: reservedProductKind,
          }),
          transferredFrom: booking.occurrenceId,
          transferredAt: new Date().toISOString(),
          transferRequestedBy: 'MEMBER',
        },
      },
    });
    await completeWaitlistBooking(tx, destination.id, user.id);
    await notifyWaitlistOpening(tx, booking.occurrenceId, `transfer:${booking.id}:${booking.occurrenceId}:${destination.id}`);
    await tx.bookingTransfer.create({
      data: {
        bookingId,
        memberId: user.id,
        instructorId: booking.occurrence.instructorId || user.id,
        fromOccurrenceId: booking.occurrenceId,
        toOccurrenceId: destination.id,
        status: 'COMPLETED',
        feeCents,
        stripePaymentIntentId: paymentIntentId,
        reason: 'Member self-reschedule',
      },
    });
    await queueEmail(tx, {
      userId: user.id,
      to: user.email,
      subject: 'Your Rhyze class was rescheduled',
      template: 'BOOKING_TRANSFERRED',
      payload: {
        name: user.name || 'Rhyzer',
        previousClass: `${booking.occurrence.template.name} · ${booking.occurrence.startAt.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' })}`,
        newClass: `${destination.template.name} · ${destination.startAt.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' })}`,
        bookingsUrl: '/member/bookings',
      },
      dedupeKey: `member-booking-transfer:${booking.id}:${destination.id}`,
    });
    if (paymentIntentId) await confirmAttendanceService(tx,bookingId,paymentIntentId);
    return true;
  });

  if (!moved) {
    if (paymentIntentId) {
      await refundAttendanceFee({
        paymentIntentId,
        amountCents: feeCents,
        idempotencyKey: `refund-member-transfer-fee-${booking.id}-${booking.occurrenceId}-${destinationId}`,
      });
    }
    redirect('/member/bookings?result=reschedule-destination');
  }
  revalidatePath('/member/bookings');
  revalidatePath('/schedule');
  redirect('/member/bookings?result=rescheduled');
}
