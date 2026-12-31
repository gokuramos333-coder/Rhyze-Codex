import { isComplimentaryClass } from '@/lib/catalog/class-pricing';
import { isBellBodyDemo } from '@/lib/domain/schedule/bell-body-demo';
import { INTRO_ACCOUNT_PREFIX, isTwoWeekAccount } from '@/lib/domain/bookings/two-week-intro';
import { memberBookingAccess } from '@/lib/domain/bookings/member-booking-credits';
import { vipRenewalEntitlementInclude } from '@/lib/domain/bookings/vip-renewal-reservation';
import { instructorStandardClassAccess } from '@/lib/domain/bookings/booking-rules';
import { BIRTHDAY_CLASS_PREFIX, isSelectableGiftAccount } from '@/lib/domain/credits/gift-credit';
import { availableMembershipCredits } from '@/lib/domain/credits/membership-renewal';
import { currentCreditProduct } from '@/lib/domain/credits/current-credit-product';
import { specialEventOfferMatches } from '@/lib/payments/black-friday-new-friend';
import { occurrenceInstructorName, occurrenceTitle } from '@/lib/domain/schedule/occurrence-management';
import { isNovember2026EventDate, vipEventAccessCopy } from '@/lib/domain/credits/november-vip-policy';
import { bookingAvailability } from '@/lib/catalog/booking-availability';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db/prisma';
import { bookOccurrenceAction } from '../actions';
import { memberBookingDateTimeLabel } from '@/lib/domain/schedule/occurrence-display';
import { requireArea } from '@/lib/auth/session';
import { bookingWaiverDestination } from '@/lib/domain/waivers/acceptance';
import { isMemberClassEvent, isPublicEvent, MEMBER_CLASS_EVENT_COPY } from '@/lib/catalog/member-class-event';
import { EventBadge } from '@/components/catalog/EventBadge';

export default async function NewBookingPage(
  props: {
    searchParams: Promise<{ occurrence?: string }>;
  }
) {
  const user = await requireArea('member');
  const searchParams = await props.searchParams;
  const occurrence = searchParams.occurrence
    ? await prisma.classOccurrence.findUnique({
        where: { id: searchParams.occurrence },
        include: { template: true, instructor: true, room: true, _count: { select: { bookings: { where: { status: 'CONFIRMED' } }, waitlistEntries: { where: { status: 'WAITING' } } } } },
      })
    : null;
  if (!occurrence || occurrence.status !== 'SCHEDULED' || occurrence.startAt <= new Date()) notFound();
  const specialEvent = specialEventOfferMatches(occurrence);
  const availability = bookingAvailability(occurrence._count.bookings + occurrence.historicalSignupCount + (occurrence.pendingTicketSeats ?? 0), occurrence.capacity, occurrence._count.waitlistEntries);

  const activeWaiver = await prisma.waiverVersion.findFirst({
    where: { isActive: true, requiresSign: true },
    select: { id: true },
    orderBy: { effectiveAt: 'desc' },
  });
  const waiverAcceptance = activeWaiver
    ? await prisma.waiverAcceptance.findUnique({
        where: {
          waiverVersionId_userId: {
            waiverVersionId: activeWaiver.id,
            userId: user.id,
          },
        },
        select: { id: true },
      })
    : null;
  const missingWaiver = !activeWaiver || !waiverAcceptance;

  const now = new Date();
  const freeClass = isComplimentaryClass(occurrence);
  const offerAccount = !freeClass && !missingWaiver && !availability.soldOut ? await prisma.creditAccount.findFirst({
    where: { userId: user.id, OR: [
      { id: { startsWith: `gift-credit:${occurrence.template.isEvent ? 'EVENT' : 'CLASS'}:sold:` }, validFrom: { lte: now }, validUntil: { gt: occurrence.startAt } },
      { id: { startsWith: `gift-credit:${occurrence.template.isEvent ? 'EVENT' : 'CLASS'}:milestone:` }, validFrom: { lte: now }, validUntil: { gt: occurrence.startAt } },
      ...(isMemberClassEvent(occurrence.template) ? [{ id: { startsWith: 'gift-credit:EVENT:sold:' }, validFrom: { lte: now }, validUntil: { gt: occurrence.startAt } }] : []),
      ...(!occurrence.template.isEvent ? [{ id: { startsWith: BIRTHDAY_CLASS_PREFIX }, validFrom: { lte: now }, validUntil: { gt: occurrence.startAt } }] : []),
      { id: { startsWith: INTRO_ACCOUNT_PREFIX }, OR: [{ validUntil: null }, { validUntil: { gt: now } }] },
    ] }, select: { id: true },
  }) : null;
  const member = offerAccount ? await prisma.user.findUnique({
    where: { id: user.id }, include: { instructorProfile: true, memberships: { include: vipRenewalEntitlementInclude } },
  }) : null;
  const { eligible: credits } = member
    ? await memberBookingAccess(prisma, user.id, occurrence, now, member.memberships, specialEvent)
    : { eligible: [] };
  const instructorAccess = instructorStandardClassAccess({ user: member, isEvent: occurrence.template.isEvent });

  return (
    <>
      <p className="flex flex-wrap items-center gap-2 text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">{availability.soldOut ? 'Join waiting list' : 'Confirm booking'} {isPublicEvent(occurrence.template) && <EventBadge />}</p>
      <h1 className="mt-3 font-display text-6xl tracking-wider">{occurrenceTitle(occurrence)}</h1>
      <div className="mt-8 border-t-4 border-rhyze-gold bg-white p-6">
        <p className="font-bold">{memberBookingDateTimeLabel(occurrence)} · {occurrenceInstructorName(occurrence)}{occurrence.isSubstitute && <span className="ml-2 font-bold text-red-700">Substitute</span>}</p>
        <p className="mt-2 text-sm text-rhyze-black/55">{occurrence.room?.name || 'Room TBA'} · {occurrence.capacity} spots</p>
         {freeClass && <p className="mt-3 font-bold">{isBellBodyDemo(occurrence) ? 'Complimentary Demo' : 'Complimentary Class'} · No payment or class credit required.</p>}
        {availability.soldOut && <div className="mt-4 border-l-4 border-rhyze-gold bg-rhyze-gold/10 p-4"><p className="font-black">{availability.label}</p><p className="mt-2 text-sm">Up to 5 people can wait. Joining is free and uses no credit. If a place opens before the start, everyone on the list receives an email with a booking link. Places are first come, first served; you must complete booking and are not automatically booked or charged.</p></div>}
        {isMemberClassEvent(occurrence.template) && <p className="mt-4 border-l-4 border-rhyze-orange bg-rhyze-orange/10 p-3 text-sm font-bold text-rhyze-black/65">{MEMBER_CLASS_EVENT_COPY}</p>}
        {occurrence.template.isEvent && !specialEvent && isNovember2026EventDate(occurrence.startAt) && (
          <p className="mt-4 border-l-4 border-rhyze-orange bg-rhyze-orange/10 p-3 text-sm font-bold text-rhyze-black/65">{vipEventAccessCopy(occurrence.startAt)}</p>
        )}
        {specialEvent && <p className="mt-4 border-l-4 border-rhyze-orange bg-rhyze-orange/10 p-3 text-sm font-bold">One gift certificate event credit or eligible VIP event credit covers your admission. Your credit must be valid on the event date.</p>}
        {occurrence.template.isEvent && !specialEvent && (
          <p className="mt-4 border-l-4 border-rhyze-orange bg-rhyze-orange/10 p-3 text-sm font-bold text-rhyze-black/65">
            Cancellation-issued event credits can be used for specialty events or standard classes and expire 30 days after the cancellation that issued them.
          </p>
        )}
        {missingWaiver && (
          <div
            role="dialog"
            aria-labelledby="missing-waiver-title"
            className="mt-6 border-4 border-rhyze-coral bg-rhyze-coral/10 p-5 shadow-xl"
          >
            <p id="missing-waiver-title" className="font-display text-3xl tracking-wider text-rhyze-black">
              Missing required waivers
            </p>
            <p className="mt-3 text-sm font-bold leading-6 text-rhyze-black/70">
              Before you can book, open the waiver page, review the waiver and cancellation policy, then check the large required agreement box near the bottom and tap the signature button. We will bring you right back here to finish booking.
            </p>
            <ol className="mt-4 grid gap-2 text-sm font-bold text-rhyze-black/70 sm:grid-cols-3">
              <li className="border border-rhyze-coral/30 bg-white/80 p-3">1. Review waiver + cancellation policy</li>
              <li className="border border-rhyze-coral/30 bg-white/80 p-3">2. Check the required agreement box</li>
              <li className="border border-rhyze-coral/30 bg-white/80 p-3">3. Tap Accept and digitally sign</li>
            </ol>
            <a
              href={bookingWaiverDestination(occurrence.id)}
              className="mt-4 inline-block min-h-12 bg-rhyze-gradient px-5 py-4 text-xs font-black uppercase tracking-widest text-rhyze-black"
            >
              Review and sign waiver
            </a>
          </div>
        )}
        {!missingWaiver ? (
          <form action={bookOccurrenceAction}>
            {credits.some(isTwoWeekAccount) && <p className="mt-3 text-sm">Your intro runs for 14 days from the date of your first booked class. Cancel more than two hours before class to get your reserved credit back. A late cancellation or no-show uses a class on the 3 Class Intro.</p>}
            <input type="hidden" name="occurrenceId" value={occurrence.id} />
            {credits.some(isSelectableGiftAccount) && (
              <fieldset className="mt-5 grid gap-2 border-l-4 border-rhyze-gold px-4">
                <legend className="font-bold">Choose the balance for this booking</legend>
                {instructorAccess && <label><input type="radio" name="creditAccountId" value="" defaultChecked /> Instructor access</label>}
                {credits.map((credit, index) => {
                  const quantity = availableMembershipCredits({ entries: credit.entries, includedCredits: currentCreditProduct(credit)?.includedCredits ?? null });
                  return <label key={credit.id} className="flex items-start gap-2">
                    <input className="mt-1" type="radio" name="creditAccountId" value={credit.id} defaultChecked={!instructorAccess && index === 0} />
                    <span>{credit.label} · {credit.isUnlimited ? 'Unlimited' : `${quantity} available`}
                      {credit.validUntil && ` · through ${new Date(+credit.validUntil - 1).toLocaleDateString('en-US', { timeZone: 'America/New_York' })}`}</span>
                  </label>;
                })}
              </fieldset>
            )}
            <button disabled={availability.soldOut && availability.waitlistFull} className="mt-6 bg-rhyze-gradient px-6 py-4 text-xs font-black uppercase tracking-widest disabled:opacity-50">{availability.soldOut ? availability.waitlistFull ? 'Waiting list full' : 'Join waiting list' : 'Confirm my place'}</button>
          </form>
        ) : (
          <button
            className="mt-6 cursor-not-allowed bg-rhyze-black/15 px-6 py-4 text-xs font-black uppercase tracking-widest text-rhyze-black/45"
            disabled
            type="button"
          >
            Waiver required before booking
          </button>
        )}
      </div>
    </>
  );
}
