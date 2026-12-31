'use server';
import { isComplimentaryClass } from '@/lib/catalog/class-pricing';
import { isBellBodyDemo } from '@/lib/domain/schedule/bell-body-demo';
import { authorizeNativeEventAdmission, singleEventCreditCovers } from '@/lib/payments/special-event-credit';
import { specialEventIdentity, specialEventOfferMatches } from '@/lib/payments/black-friday-new-friend';
import { bookableCreditStart, introAccountAllows, isTwoWeekAccount } from '@/lib/domain/bookings/two-week-intro';
import { legacyTrialExpiry } from '@/lib/domain/bookings/legacy-trial-access';
import { memberTrialForBooking } from '@/lib/domain/bookings/member-booking-credits';
import { activateIntroAccount } from '@/lib/domain/bookings/intro-entitlement';
import { giftCreditAllowsOccurrence } from '@/lib/domain/credits/gift-credit';
import { vipRenewalReservation, vipRenewalEntitlementInclude } from '@/lib/domain/bookings/vip-renewal-reservation';
import { isOwnerUnlimitedAccess } from '@/lib/domain/credits/owner-unlimited-access';
import { occurrenceDurationMinutes } from '@/lib/domain/schedule/occurrence-management';
import { completeWaitlistBooking } from '@/lib/domain/bookings/waitlist';
import { classTicketPolicySnapshot } from '@/lib/payments/class-ticket';
import { currentCreditProduct } from '@/lib/domain/credits/current-credit-product';
import { prioritizeMemberEventCredits } from '@/lib/domain/bookings/member-event-credits';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireApprovedOwner } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import {
  complimentaryStandardAccessCanBook,
  creditAccountCanBook,
  EVENT_CREDIT_LABEL_PREFIX,
  eventCreditCanBook,
  instructorStandardClassAccess,
  standardSingleClassCreditCanBook,
} from '@/lib/domain/bookings/booking-rules';
import { availableMembershipCredits } from '@/lib/domain/credits/membership-renewal';
import { vipCreditAccountCanBook, vipCreditBenefit } from '@/lib/domain/credits/vip-access';
import { bookingPolicySnapshotWithAccess } from '@/lib/domain/bookings/booking-access';
import { accessTypeForProductKind } from '@/lib/domain/bookings/cancellation-policy';

const ownerEmails = new Set([
  'vanessa@rhyzefit.com',
  'melissa@rhyzefit.com',
]);

function rosterPath(occurrenceId: string, result?: string) {
  return `/admin/schedule/${occurrenceId}/roster${result ? `?result=${result}` : ''}`;
}

function creditBalance(entries: { quantity: number }[], includedCredits: number | null) {
  return availableMembershipCredits({ entries, includedCredits });
}

export async function addMemberToClassAction(formData: FormData) {
  const actor = await requireApprovedOwner();
  const occurrenceId = String(formData.get('occurrenceId') || '');
  const memberQuery = String(formData.get('memberQuery') || '').trim();
  if (!occurrenceId || memberQuery.length < 2) redirect(rosterPath(occurrenceId, 'member-search'));

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${occurrenceId}))`;
    const occurrence = await tx.classOccurrence.findUnique({
      where: { id: occurrenceId },
      include: { template: true, instructor: true },
    });
    if (!occurrence || occurrence.status !== 'SCHEDULED') return 'unavailable';

    // Preserve the earlier November staff-add workflow, including restored credits.
    const decemberOffer = specialEventIdentity(occurrence.id)?.startAt.startsWith('2026-12-');
    if (decemberOffer && (!specialEventOfferMatches(occurrence) || !occurrence.template.isActive ||
        occurrence.template.archivedAt || occurrence.archivedAt)) return 'unavailable';

    const matches = await tx.user.findMany({
      where: {
        AND: [{ OR: [
          { role: { in: ['MEMBER', 'INSTRUCTOR'] } },
          { role: { in: ['OWNER', 'ADMIN', 'MANAGER'] }, instructorProfile: { is: { isActive: true } } },
        ] }],
        status: 'ACTIVE',
        OR: [
          { email: { contains: memberQuery, mode: 'insensitive' } },
          { name: { contains: memberQuery, mode: 'insensitive' } },
        ],
      },
      orderBy: [{ email: 'asc' }],
      include: { instructorProfile: true },
    });
    const exact = matches.filter(candidate => candidate.email.toLowerCase() === memberQuery.toLowerCase());
    const candidates = exact.length ? exact : matches;
    if (!candidates.length) return 'member-not-found';
    if (candidates.length !== 1) return 'member-ambiguous';
    await lockMembershipEntitlements(tx, candidates[0].id);
    // Search precedes the lock: reread identity, eligibility and renewal state.
    const member = await tx.user.findUnique({
      where: { id: candidates[0].id },
      include: { instructorProfile: true, memberships: { include: vipRenewalEntitlementInclude } },
    });
    if (!member || member.status !== 'ACTIVE' || !(
      ['MEMBER', 'INSTRUCTOR'].includes(member.role) ||
      (['OWNER', 'ADMIN', 'MANAGER'].includes(member.role) && member.instructorProfile?.isActive)
    )) return 'member-not-found';
    const now = new Date();
    const freeClass = isComplimentaryClass(occurrence);
    const complimentaryAccess = freeClass || instructorStandardClassAccess({ user: member, isEvent: occurrence.template.isEvent });

    const existing = await tx.booking.findUnique({
      where: { occurrenceId_userId: { occurrenceId, userId: member.id } },
    });
    if (existing && existing.status === 'CONFIRMED') return 'member-already-booked';
    // Recovery is deliberately not an admin-add operation: retain funding/history.
    const previousSnapshot = existing?.policySnapshot;
    if (previousSnapshot && typeof previousSnapshot === 'object' && !Array.isArray(previousSnapshot) &&
      ['vipRenewalReservation', 'vipRenewalRelease', 'vipRenewalRecovery'].some(key => key in previousSnapshot)) {
      return 'member-renewal-recovery';
    }
    const activeWaiver = await tx.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true }, select: { id: true } });
    if (!activeWaiver || !(await tx.waiverAcceptance.findUnique({
      where: { waiverVersionId_userId: { waiverVersionId: activeWaiver.id, userId: member.id } },
    }))) return 'member-waiver';

    const overlap = await tx.booking.findFirst({
      where: {
        userId: member.id,
        status: 'CONFIRMED',
        occurrence: {
          startAt: { lt: occurrence.endAt },
          endAt: { gt: occurrence.startAt },
        },
      },
    });
    if (overlap && overlap.occurrenceId !== occurrenceId) return 'member-overlap';

    const confirmed = await tx.booking.count({ where: { occurrenceId, status: 'CONFIRMED' } });
    if (confirmed + occurrence.historicalSignupCount + (occurrence.pendingTicketSeats ?? 0) >= occurrence.capacity) return 'full';

    const accounts = await tx.creditAccount.findMany({
      where: {
        userId: member.id,
        AND: [bookableCreditStart(now)],
        OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
      },
      include: {
        entries: true,
        sourcePurchase: {
          include: {
            membership: { select: { id: true, status: true, product: true } },
            product: { select: { includedCredits: true, kind: true, customPlanType: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    const expiry = await legacyTrialExpiry(tx, member.id, now, member.memberships, accounts, occurrence.startAt);
    const trial = !freeClass && accounts.some(account => currentCreditProduct(account)?.kind === 'INTRO_TRIAL')
      ? await memberTrialForBooking(tx, member.id, occurrence, now, expiry) : null;
    const creditAccount = freeClass ? undefined : prioritizeMemberEventCredits(accounts, occurrence.template).find((account) => {
      if (expiry.creditAccounts.has(account.id)) return false;
      if (decemberOffer && !singleEventCreditCovers(account, now, occurrence.startAt)) return false;
      const productKind = currentCreditProduct(account)?.kind ?? null;
      if (productKind === 'INTRO_TRIAL' && (!trial?.trialAccess?.allowed || account.sourcePurchaseId !== trial.trial?.purchaseId)) return false;
      const isEventCredit = eventCreditCanBook({
        label: account.label,
          occurrenceStartsAt: occurrence.startAt, now, validFrom: account.validFrom, validUntil: account.validUntil,
        sourceProductKind: productKind,
        isEvent: occurrence.template.isEvent,
        className: occurrence.template.name,
        instructorName: occurrence.instructor?.name ?? occurrence.instructor?.email,
      });
      const validEventAccess = occurrence.template.isEvent
        ? isEventCredit
        : true;
      const productAllowsOccurrence = complimentaryStandardAccessCanBook({
        customPlanType: currentCreditProduct(account)?.customPlanType,
        isEvent: occurrence.template.isEvent,
        durationMinutes: occurrenceDurationMinutes(occurrence),
      });
      const validSingleClassCredit = productKind !== 'DROP_IN' || standardSingleClassCreditCanBook({
        productKind,
        paidAt: account.sourcePurchase?.paidAt,
        purchasePolicy: account.sourcePurchase?.policyAcceptance,
        purchaseStatus: account.sourcePurchase?.status,
        refundedAmountCents: account.sourcePurchase?.refundedAmountCents,
        occurrenceId: occurrence.id,
        occurrenceStartsAt: occurrence.startAt,
        isEvent: occurrence.template.isEvent,
        validUntil: account.validUntil,
      });
      return (
        introAccountAllows(account, occurrence.startAt, occurrence.template.isEvent) &&
          giftCreditAllowsOccurrence(account, now, occurrence.startAt, occurrence.template) &&
          productAllowsOccurrence &&
        validEventAccess &&
        creditAccountCanBook({ membershipStatus: account.sourcePurchase?.membership?.status ?? null }) &&
        (vipCreditAccountCanBook({ account, memberships: member.memberships, now, occurrenceStartsAt: occurrence.startAt }) ||
          vipRenewalReservation({ account, memberships: member.memberships, now, occurrenceStartsAt: occurrence.startAt, isEvent: occurrence.template.isEvent })) &&
        validSingleClassCredit &&
        (account.isUnlimited || creditBalance(
          account.entries,
          currentCreditProduct(account)?.includedCredits ?? null,
        ) > 0)
      );
    });
    if (!creditAccount && !complimentaryAccess) return 'member-no-credit';

    const accessProductKind = complimentaryAccess ? null : creditAccount && vipCreditBenefit(creditAccount) ? 'VIP' : currentCreditProduct(creditAccount)?.kind ?? null;
    const renewal = !complimentaryAccess && creditAccount
      ? vipRenewalReservation({ account: creditAccount, memberships: member.memberships, now, occurrenceStartsAt: occurrence.startAt, isEvent: occurrence.template.isEvent })
      : null;
    const policySnapshot = bookingPolicySnapshotWithAccess({
      currentSnapshot: { ...(freeClass ? { complimentaryClass: true, bellBodyDemo: isBellBodyDemo(occurrence) } : {}), ...(renewal ? { vipRenewalReservation: renewal } : {}), creditAccountId: complimentaryAccess ? null : creditAccount?.id ?? null, ...(!complimentaryAccess ? classTicketPolicySnapshot(creditAccount?.sourcePurchase?.policyAcceptance) : {}) },
      accessType: (complimentaryAccess || isOwnerUnlimitedAccess(creditAccount)) ? 'COMPLIMENTARY' : isTwoWeekAccount(creditAccount) ? 'TWO_WEEK_INTRO' : accessTypeForProductKind(accessProductKind),
      accessProductKind,
    });

    if (decemberOffer) {
      if (!creditAccount) return 'member-no-credit';
      await authorizeNativeEventAdmission(tx, occurrence.id, member.id, creditAccount.id);
    }
    const booking = await tx.booking.upsert({
      where: { occurrenceId_userId: { occurrenceId, userId: member.id } },
      update: { status: 'CONFIRMED', source: 'ADMIN_ADDED', cancelledAt: null, bookedAt: new Date(), policySnapshot },
      create: { occurrenceId, userId: member.id, source: 'ADMIN_ADDED', policySnapshot },
    });
    if (!complimentaryAccess) await activateIntroAccount(tx, creditAccount, occurrence.startAt);
    await completeWaitlistBooking(tx, occurrenceId, member.id);
    if (!complimentaryAccess && creditAccount && !creditAccount.isUnlimited) {
      await tx.creditLedgerEntry.create({
        data: {
          creditAccountId: creditAccount.id,
          bookingId: booking.id,
          type: 'RESERVE',
          quantity: -1,
          reason: 'Admin added member to class',
        },
      });
    }
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'booking.admin-add-member',
        entityType: 'ClassOccurrence',
        entityId: occurrenceId,
        after: { memberId: member.id, memberEmail: member.email, creditAccountId: complimentaryAccess ? null : creditAccount?.id, complimentaryInstructor: !freeClass && complimentaryAccess, complimentaryClass: freeClass, bellBodyDemo: freeClass && isBellBodyDemo(occurrence) },
      },
    });
    return 'member-added';
  });

  revalidatePath(rosterPath(occurrenceId));
  revalidatePath('/admin');
  revalidatePath('/schedule');
  revalidatePath('/member/bookings');
  redirect(rosterPath(occurrenceId, result));
}

export async function addOwnerComplimentaryBookingAction(formData: FormData) {
  const actor = await requireApprovedOwner();
  const occurrenceId = String(formData.get('occurrenceId') || '');
  const email = String(formData.get('email') || '').trim().toLowerCase();
  if (!occurrenceId || !ownerEmails.has(email)) return;

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${occurrenceId}))`;
    const [occurrence, owner] = await Promise.all([
      tx.classOccurrence.findUnique({ where: { id: occurrenceId } }),
      tx.user.findUnique({ where: { email } }),
    ]);
    if (!occurrence || occurrence.status !== 'SCHEDULED' || !owner || owner.role !== 'OWNER') return;
    const confirmed = await tx.booking.count({ where: { occurrenceId, status: 'CONFIRMED' } });
    if (confirmed + occurrence.historicalSignupCount + (occurrence.pendingTicketSeats ?? 0) >= occurrence.capacity) return;

    await tx.booking.upsert({
      where: { occurrenceId_userId: { occurrenceId, userId: owner.id } },
      update: { status: 'CONFIRMED', source: 'OWNER_COMPLIMENTARY', cancelledAt: null, bookedAt: new Date() },
      create: { occurrenceId, userId: owner.id, source: 'OWNER_COMPLIMENTARY' },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        action: 'booking.owner-complimentary',
        entityType: 'ClassOccurrence',
        entityId: occurrenceId,
        after: { attendeeEmail: email },
      },
    });
  });

  revalidatePath(`/admin/schedule/${occurrenceId}/roster`);
  revalidatePath('/admin');
  revalidatePath('/schedule');
}
