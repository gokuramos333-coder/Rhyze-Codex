import { legacyTrialExpiryForMembers } from '@/lib/domain/bookings/legacy-trial-access';
import { paidEventDisplayCounts } from '@/lib/domain/bookings/paid-event-display';
import { specialEventIdentity } from '@/lib/payments/black-friday-new-friend';
import { specialEventRoster } from '@/lib/payments/special-event-roster';
import { checkInAction, linkAccountAction, recordPaperWaiverAction, searchAccountsAction } from '@/app/(portal)/instructor/classes/[occurrenceId]/roster/guest-actions';
import { instructorOccurrenceTitle } from '@/lib/domain/schedule/occurrence-management';
import { notFound } from 'next/navigation';
import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { rosterHistoryBookingWhere, rosterConfirmedBookings } from '@/lib/domain/bookings/roster-history';
import { memberBookingDateTimeLabel } from '@/lib/domain/schedule/occurrence-display';
import { BlackFridayPendingRoster } from '@/components/attendance/BlackFridayPendingRoster';
import { BookingAttendanceControls, Roster } from '@/components/attendance/Roster';
import Link from 'next/link';
import { rosterPaymentDetails } from '@/lib/domain/bookings/roster-payment';
import { importedBookingParty } from '@/lib/domain/bookings/imported-booking-party';
import { evaluateTransferWindow } from '@/lib/domain/transfers/transfer-policy';
import { LiveDataRefresh } from '@/components/live/LiveDataRefresh';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function InstructorRosterPage(props: { params: Promise<{ occurrenceId: string }>; searchParams?: Promise<{result?:string}> }) {
  const params = await props.params;
  const result = (await props.searchParams)?.result;
  const user = await requireArea('instructor');
  const occurrence = await prisma.classOccurrence.findFirst({
    where: {
      id: params.occurrenceId,
      ...(user.role === 'INSTRUCTOR' ? { instructorId: user.id } : {}),
    },
    include: {
      template: true, instructor: { select: { name: true } },
      room: true,
      bookings: {
        where: rosterHistoryBookingWhere(),
        include: {
          user: {
            include: {
              memberships: {
                where: { status: { in: ['ACTIVE', 'TRIALING', 'PAUSED', 'PAST_DUE'] } },
                include: { product: true, purchase: { select: { paidAt: true } } },
                orderBy: { createdAt: 'desc' },
              },
            },
          },
          attendance: true,
        },
        orderBy: { bookedAt: 'desc' },
      },
    },
  });
  if (!occurrence) notFound();
  const [specialRoster, paidCounts] = await Promise.all([
    specialEventIdentity(occurrence.id) ? specialEventRoster(occurrence.id, { id: user.id }) : null,
    paidEventDisplayCounts([occurrence.id]),
  ]);
  const excludedBookings = new Set(specialRoster?.linkedBookingIds);
  const ordinaryBookings = occurrence.bookings.filter((booking) => !excludedBookings.has(booking.id));
  const ledgerEntries = await prisma.creditLedgerEntry.findMany({
    where: { bookingId: { in: ordinaryBookings.map((booking) => booking.id) }, type: 'RESERVE' },
    include: { creditAccount: true },
  });
  const ledgerByBooking = new Map(ledgerEntries.map((entry) => [entry.bookingId, entry]));
  const expiry = await legacyTrialExpiryForMembers(prisma, ordinaryBookings.map(booking => booking.user), new Date());
  const rosterBookings = ordinaryBookings.map((booking) => {
    const membership = booking.user.memberships.find(plan => !expiry.memberships.has(plan.id));
    const imported = importedBookingParty(booking.policySnapshot);
    const payment = rosterPaymentDetails({
      bookingSource: booking.source,
      bookedAccessType: (booking.policySnapshot as { accessType?: string } | null)?.accessType,
      currentPlanName: membership?.product.name || null,
      currentPlanKind: membership?.product.kind || null,
      reservedCreditLabel: ledgerByBooking.get(booking.id)?.creditAccount.label || null,
      importedAccessType: imported.accessType,
    });
    return { ...booking, bookedAt: booking.bookedAt, ...payment };
  });
  const confirmedBookings = rosterConfirmedBookings(ordinaryBookings);
  const booked = paidCounts.get(occurrence.id) ?? (confirmedBookings.length + occurrence.historicalSignupCount);
  const namedImportedGuests = confirmedBookings.reduce(
    (total, booking) =>
      total + importedBookingParty(booking.policySnapshot).guestNames.length,
    0,
  );
  const unnamedHistoricalSignups = Math.max(
    0,
    occurrence.historicalSignupCount - namedImportedGuests,
  );
  const transfersAvailable = evaluateTransferWindow(occurrence.startAt, new Date(), 'STANDARD') !== 'BLOCKED';

  return (
    <>
      <LiveDataRefresh />
      {result === 'legacy-trial-expired' && <p role="alert" className="border p-4">The $7 trial does not cover this class. The reservation is still on the roster. Review the member’s available credit or replacement intro. If the member chooses to cancel, staff can add them again using valid access.</p>}
      {result === 'attendance-fee-review' && <p role="status" className="border p-4">Attendance corrected; fee unchanged. Any outstanding no-show fee requires approved-owner financial review.</p>}
      <p className="text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">Class roster</p>
      <h1 className="mt-3 font-display text-6xl tracking-wider">{instructorOccurrenceTitle(occurrence)}</h1>
      {occurrence.instructorId === user.id && <Link href={`/instructor/classes/${occurrence.id}/artwork`} className="mt-4 inline-block border border-rhyze-orange px-4 py-3 text-xs font-black uppercase tracking-widest text-rhyze-coral">Manage class / event photo</Link>}
      <p className="mt-3 text-rhyze-black/55">{memberBookingDateTimeLabel(occurrence)} · {occurrence.room?.name || 'Room TBA'} · {booked}/{occurrence.capacity} booked</p>
      {occurrence.status === 'CANCELLED' && (
        <p className="mt-5 border-l-4 border-red-700 bg-red-100 p-4 text-sm font-black uppercase tracking-widest text-red-900">
          CLASS CANCELED · This class is canceled and no longer accepting bookings.
        </p>
      )}
      {unnamedHistoricalSignups > 0 && <p className="mt-2 bg-rhyze-orange/10 p-3 text-sm font-bold">{unnamedHistoricalSignups} additional signup{unnamedHistoricalSignups === 1 ? '' : 's'} came from a Somble schedule snapshot without roster names.</p>}
      <Link href={`/instructor/classes/${occurrence.id}/message`} className="mt-5 inline-block bg-rhyze-black px-4 py-3 text-xs font-black uppercase tracking-widest text-white">Message or cancel this class</Link>
      {!transfersAvailable && <p className="mt-4 border-l-4 border-red-700 bg-red-100 p-3 text-sm font-bold text-red-900">Transfers close 2 hours before class. Late cancellations and no-shows keep the used credit.</p>}
      {specialRoster && (
        <BlackFridayPendingRoster
          roster={specialRoster}
          actions={{ checkInAction, linkAccountAction, recordPaperWaiverAction, searchAccountsAction }}
          renderNativeAttendance={(attendee) => attendee.bookingId && (
            <BookingAttendanceControls
              occurrenceId={occurrence.id}
              bookingId={attendee.bookingId}
              attendanceStatus={attendee.attendanceStatus}
              canCheckIn={attendee.role === 'BUYER' || attendee.waiver !== 'NEEDED'}
            />
          )}
        />
      )}
      {(!specialRoster?.groups.length || rosterBookings.length > 0) && (
        <Roster occurrenceId={occurrence.id} bookings={rosterBookings} canTransfer={transfersAvailable} />
      )}
    </>
  );
}
