import { isComplimentaryClass } from '@/lib/catalog/class-pricing';
import { isBellBodyDemo } from '@/lib/domain/schedule/bell-body-demo';
import { giftCreditAllowsOccurrence } from '@/lib/domain/credits/gift-credit';
import { bookableCreditStart, introAccountAllows } from '@/lib/domain/bookings/two-week-intro';
import { paidEventDisplayCounts } from '@/lib/domain/bookings/paid-event-display';
import { bookingAvailability } from '@/lib/catalog/booking-availability';
import { occurrenceDurationMinutes } from '@/lib/domain/schedule/occurrence-management';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import { currentCreditProduct } from '@/lib/domain/credits/current-credit-product';
import { isMemberClassEvent, isPublicEvent, MEMBER_CLASS_EVENT_COPY } from '@/lib/catalog/member-class-event';
import { EventBadge } from '@/components/catalog/EventBadge';
import {
  ArrowLeft,
  Calendar,
  Clock,
  Tag,
} from 'lucide-react';
import { categoryLabel, classes, getClass } from '@/lib/classes';
import {
  complimentaryStandardAccessCanBook,
  instructorStandardClassAccess,
  creditAccountCanBook,
  standardSingleClassCreditCanBook,
} from '@/lib/domain/bookings/booking-rules';
import { instructors } from '@/lib/instructors';
import { ownedSchedule } from '@/lib/rhyze-platform';
import { publicBookingCountLabel } from '@/lib/catalog/public-booking-count';
import { auth } from '@/auth';
import { prisma } from '@/lib/db/prisma';
import { resolveClassArtwork } from '@/lib/domain/schedule/class-artwork';
import { vipCreditAccountCanBook, vipEntitlementInclude } from '@/lib/domain/credits/vip-access';
import { legacyTrialExpiry } from '@/lib/domain/bookings/legacy-trial-access';
import { memberTrialForBooking } from '@/lib/domain/bookings/member-booking-credits';
import { confirmedRosterBookingWhere } from '@/lib/domain/bookings/known-cancellations';
import { occurrenceInstructorName, occurrenceLocalTimeZone, occurrenceTitle } from '@/lib/domain/schedule/occurrence-management';

export const metadata: Metadata = {
  title: 'Book on Rhyze',
  robots: { index: false },
};

export function generateStaticParams() {
  return classes.map((c) => ({ slug: c.slug }));
}

function stripInstructorFromTitle(title: string) {
  return title
    .replace(/\s+w\/\s+.+$/i, '')
    .replace(/\s+with\s+[^"]+$/i, '')
    .trim();
}

export default async function BookingPage(
  props: {
    params: Promise<{ slug: string }>;
    searchParams: Promise<{ occurrence?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const catalogClass = getClass(params.slug);
  const template = catalogClass ? null : await prisma.classTemplate.findFirst({
    where: { slug: params.slug, isActive: true, archivedAt: null, isEvent: false },
    include: { category: true },
  });
  const cls = catalogClass ?? (template ? {
    name: template.name,
    category: template.category.name,
    duration: template.durationMinutes,
    tagline: template.description.split(/[.!?]/)[0] || template.name,
    description: template.description,
    whatToExpect: template.tags.length ? template.tags : [template.description],
    whatToBring: template.equipment,
  } : null);
  if (!cls) notFound();
  const session = await auth();
  const now = new Date();
  const [occurrence, bookingProducts, currentUser, creditAccounts] = await Promise.all([
    prisma.classOccurrence.findFirst({
      where: {
        template: { slug: params.slug },
        status: 'SCHEDULED',
        ...(searchParams.occurrence
          ? { id: searchParams.occurrence }
          : { startAt: { gt: now } }),
      },
      orderBy: { startAt: 'asc' },
      include: {
        template: { select: { isActive: true, archivedAt: true, isEvent: true, durationMinutes: true, name: true, imageUrl: true } },
        instructor: { include: { instructorProfile: true } },
        series: { select: { recurrenceRule: true } },
        _count: {
          select: {
            bookings: { where: confirmedRosterBookingWhere() },
            waitlistEntries: { where: { status: 'WAITING' } },
          },
        },
      },
    }),
    prisma.product.findMany({
      where: {
        isActive: true,
        isPublic: true,
        kind: {
           in: [
             'INTRO_TRIAL',
             'DROP_IN',
           ],
        },
      },
      select: {
        id: true,
        kind: true,
        name: true,
        description: true,
        priceCents: true,
        billingInterval: true,
      },
      orderBy: [{ displayOrder: 'asc' }, { priceCents: 'asc' }],
    }),
    session?.user?.id
      ? prisma.user.findUnique({
          where: { id: session.user.id },
          include: { instructorProfile: true, memberships: { include: vipEntitlementInclude } },
        })
      : Promise.resolve(null),
    session?.user?.id
      ? prisma.creditAccount.findMany({
          where: {
            userId: session.user.id,
            AND: [bookableCreditStart(now)],
            OR: [{ validUntil: null }, { validUntil: { gt: now } }],
          },
          include: {
            entries: true,
            sourcePurchase: {
              include: { membership: { select: { id: true, status: true, product: true } }, product: { select: { kind: true, customPlanType: true } } },
            },
          },
        })
      : Promise.resolve([]),
  ]);
  const freeClass = !!occurrence && isComplimentaryClass(occurrence);
  const demo = freeClass && isBellBodyDemo(occurrence);
  const freeLabel = demo ? 'Complimentary Demo' : 'Complimentary Class';
  const expiry = !freeClass && currentUser ? await legacyTrialExpiry(prisma, currentUser.id, now, currentUser.memberships, creditAccounts, occurrence?.startAt ?? now) : null;
  const activeMembership = currentUser?.memberships.find(m => !expiry?.memberships.has(m.id) &&
    ['ACTIVE', 'TRIALING'].includes(m.status) && (!m.currentPeriodEnd || m.currentPeriodEnd > now));
  const memberClassEvent = isMemberClassEvent({ slug: params.slug, isEvent: occurrence?.template.isEvent ?? false });
  const trial = currentUser && expiry && occurrence && currentUser.memberships.some(m => m.product.kind === 'INTRO_TRIAL')
    ? await memberTrialForBooking(prisma, currentUser.id, occurrence, now, expiry) : null;
  const trialAccess = trial?.trialAccess?.allowed === true;
  const eligibleCreditAccounts = occurrence
    ? creditAccounts.filter((account) => {
        if (expiry?.creditAccounts.has(account.id)) return false;
        const productKind = currentCreditProduct(account)?.kind ?? null;
        const productAllowsOccurrence = complimentaryStandardAccessCanBook({
          customPlanType: currentCreditProduct(account)?.customPlanType,
          isEvent: occurrence.template.isEvent,
          durationMinutes: occurrenceDurationMinutes(occurrence),
        });
        return giftCreditAllowsOccurrence(account, now, occurrence.startAt, occurrence.template) && introAccountAllows(account, occurrence.startAt, occurrence.template.isEvent) && currentUser?.status === 'ACTIVE' && productAllowsOccurrence &&
          creditAccountCanBook({ membershipStatus: account.sourcePurchase?.membership?.status ?? null }) &&
          vipCreditAccountCanBook({ account, memberships: currentUser.memberships, now, occurrenceStartsAt: occurrence.startAt }) &&
          (productKind !== 'INTRO_TRIAL' || (trialAccess && account.sourcePurchaseId === trial?.trial?.purchaseId)) && (productKind !== 'DROP_IN' || standardSingleClassCreditCanBook({
          productKind,
          paidAt: account.sourcePurchase?.paidAt,
          purchasePolicy: account.sourcePurchase?.policyAcceptance,
          purchaseStatus: account.sourcePurchase?.status,
          refundedAmountCents: account.sourcePurchase?.refundedAmountCents,
          occurrenceId: occurrence.id,
          occurrenceStartsAt: occurrence.startAt,
          isEvent: occurrence.template.isEvent,
          validUntil: account.validUntil,
        }));
      })
    : creditAccounts.filter(account => !expiry?.creditAccounts.has(account.id));
  const availableCredits = eligibleCreditAccounts.reduce(
    (total, account) =>
      total +
      (account.isUnlimited
        ? 0
        : account.entries.reduce((balance, entry) => balance + entry.quantity, 0)),
    0,
  );
  const hasUnlimitedAccess =
    eligibleCreditAccounts.some((account) => account.isUnlimited) ||
    (currentUser?.status === 'ACTIVE' && trialAccess);
  const hasInstructorStandardAccess = occurrence
    ? instructorStandardClassAccess({
        user: currentUser,
        isEvent: occurrence.template.isEvent,
      })
    : false;
  const hasMembershipAccess = Boolean(
    hasInstructorStandardAccess ||
    hasUnlimitedAccess ||
    availableCredits > 0,
  );
  const creditDisplay = hasInstructorStandardAccess
    ? 'Instructor access: regular classes are free (events excluded)'
    : hasUnlimitedAccess
    ? 'Unlimited standard classes available'
    : `${availableCredits} credit${availableCredits === 1 ? '' : 's'} remaining`;
  const returnPath = occurrence
    ? `/book/${params.slug}?occurrence=${occurrence.id}`
    : `/book/${params.slug}`;
  const memberBookingDestination = occurrence
    ? `/member/bookings/new?occurrence=${occurrence.id}`
    : `/book/next-step?type=class&slug=${encodeURIComponent(params.slug)}`;
  const bookingHref = !session?.user
    ? `/sign-in?callbackUrl=${encodeURIComponent(memberBookingDestination)}`
    : hasMembershipAccess
      ? memberBookingDestination
      : `/memberships?returnTo=${encodeURIComponent(returnPath)}`;
  const purchaseHref = (productId?: string) => {
    if (!productId) return '/memberships';
    const destination = `/member/membership?selected=${encodeURIComponent(productId)}&returnTo=${encodeURIComponent(returnPath)}`;
    return session?.user
      ? destination
      : `/sign-in?callbackUrl=${encodeURIComponent(destination)}`;
  };

  const matchingSlot =
    ownedSchedule.find((slot) => slot.classSlug === params.slug) ?? null;
  const isWeekly = Boolean(occurrence?.series || matchingSlot);
  const instructor = instructors.find((person) => {
    const className = cls.name.toLowerCase();
    const firstName = person.firstName.toLowerCase();
    const lastName = person.lastName.toLowerCase();

    return (
      className.includes(firstName) ||
      (lastName && className.includes(lastName))
    );
  });
  const instructorName =
    occurrence ? occurrenceInstructorName(occurrence) :
    matchingSlot?.instructor ??
    [instructor?.firstName, instructor?.lastName].filter(Boolean).join(' ');
  const artworkTemplate = occurrence?.template ?? template ?? await prisma.classTemplate.findFirst({
    where: { slug: params.slug, isActive: true, archivedAt: null },
    select: { imageUrl: true },
  });
  const instructorPhoto = resolveClassArtwork({ ...occurrence, template: artworkTemplate }, instructorName);
  const bookingTitle = occurrence ? occurrenceTitle(occurrence) : stripInstructorFromTitle(cls.name);
  const paidCounts = await paidEventDisplayCounts(occurrence ? [occurrence.id] : []);
  const occurrenceOccupiedCount = occurrence
    ? occurrence._count.bookings + occurrence.historicalSignupCount + (occurrence.pendingTicketSeats ?? 0)
    : 0;
  const availability = occurrence ? bookingAvailability(occurrenceOccupiedCount, occurrence.capacity, occurrence._count.waitlistEntries) : null;
  const occurrenceBookingCount = occurrence
    ? paidCounts.get(occurrence.id) ?? (occurrence._count.bookings + occurrence.historicalSignupCount)
    : 0;
  const soldOut = Boolean(availability?.soldOut);
  const effectiveBookingHref = (soldOut || freeClass) && occurrence
    ? session?.user
      ? memberBookingDestination
      : `/sign-in?callbackUrl=${encodeURIComponent(memberBookingDestination)}`
    : bookingHref;
  const singleClassProduct = bookingProducts.find(
    (product) => product.kind === 'DROP_IN',
  );
  const occurrenceTicketDestination = occurrence && typeof occurrence.priceCents === 'number' && occurrence.priceCents !== singleClassProduct?.priceCents
    ? `/member/class-checkout?occurrence=${encodeURIComponent(occurrence.id)}`
    : null;
  const singleClassPrice =
    occurrence?.priceCents ?? singleClassProduct?.priceCents ?? 2500;

  return (
    <main className="mx-auto max-w-6xl px-6 pb-20 pt-8 md:pt-10">
      <Link
        href="/classes"
        className="focus-ring mb-6 inline-flex items-center gap-2 text-xs uppercase tracking-widest text-rhyze-cream/60 hover:text-rhyze-coral"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        Back to Classes
      </Link>

      <section className="grid gap-8 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="space-y-6">
          <div className="rounded-3xl border border-white/10 bg-rhyze-charcoal p-6">
            <div className={instructorPhoto ? 'grid gap-6 sm:grid-cols-[260px_1fr] sm:items-center' : ''}>
              {instructorPhoto && (
                  <div className="relative h-72 overflow-hidden rounded-2xl border border-rhyze-gold/35 bg-rhyze-black">
                    <Image
                      src={instructorPhoto}
                      alt={`${bookingTitle} class artwork`}
                      unoptimized={instructorPhoto.startsWith('/api/media/')}
                      fill
                      sizes="(min-width: 640px) 260px, calc(100vw - 72px)"
                      className="object-cover object-top"
                    />
                  </div>
              )}
              <div>
                <p className="text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">
                  {memberClassEvent ? 'Event Booking' : 'Class Booking'}
                </p>
                <h1 className="mt-3 font-display text-5xl leading-none tracking-wider md:text-6xl">
                  {bookingTitle.toUpperCase()}
                </h1>
                <div className="mt-5">
                  <p className="text-[0.65rem] font-bold uppercase tracking-[0.3em] text-rhyze-gold">
                    Instructor
                  </p>
                  <h2 className="mt-1 flex flex-wrap items-center gap-2 font-display text-4xl tracking-wider">
                    <span>{instructorName || 'Rhyze Instructor'}</span>
                    {occurrence?.isSubstitute && (
                      <span className="rounded-sm bg-rhyze-coral px-1.5 py-0.5 text-[0.55rem] font-black uppercase tracking-widest text-white">
                        SUB
                      </span>
                    )}
                  </h2>
                  {instructor?.role && (
                    <p className="mt-1 text-xs font-semibold uppercase tracking-widest text-rhyze-cream/60">
                      {instructor.role}
                    </p>
                  )}
                </div>
                {demo ? <p className="mt-3 text-lg font-bold text-rhyze-gold">Complimentary Bell Body demo</p> : (
                  <p className="mt-3 text-lg italic text-rhyze-gold">{cls.tagline}</p>
                )}
                <p className="mt-4 flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-widest text-rhyze-cream/65">
                  {catalogClass ? categoryLabel[catalogClass.category] : cls.category}
                  {isPublicEvent({ slug: params.slug, isEvent: occurrence?.template.isEvent ?? false }) && <EventBadge />}
                  <span aria-hidden>·</span>
                  <Clock className="h-3.5 w-3.5" aria-hidden />
                  {occurrence ? occurrenceDurationMinutes(occurrence) : cls.duration} min
                </p>
              </div>
            </div>
          </div>

          <div className="rounded-3xl border border-white/10 bg-rhyze-charcoal p-6">
              <h2 className="font-display text-4xl tracking-wider">
                Class Details
              </h2>
              <p className="mt-3 text-base leading-relaxed text-rhyze-cream/75">
                {freeClass ? (demo ? 'Join Kenzie for a free Bell Body demo. No membership, class credit or payment required.' : 'This class is free. No membership, class credit or payment required.') : occurrence?.publicNotes || cls.description}
              </p>
          </div>

          <div className="grid gap-6 md:grid-cols-2">
              <div className="rounded-3xl border border-white/10 bg-rhyze-charcoal p-6">
                <h2 className="mb-4 font-display text-3xl tracking-wider">
                  What To Expect
                </h2>
                <ul className="space-y-3 text-sm leading-relaxed text-rhyze-cream/75">
                  {(freeClass ? ['Sign in or create a free account and complete the waiver to reserve your spot.'] : cls.whatToExpect).map((item) => (
                    <li key={item} className="flex gap-2">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-rhyze-gold" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-3xl border border-white/10 bg-rhyze-charcoal p-6">
                <h2 className="mb-4 font-display text-3xl tracking-wider">
                  What To Bring
                </h2>
                <ul className="space-y-3 text-sm leading-relaxed text-rhyze-cream/75">
                  {cls.whatToBring.map((item) => (
                    <li key={item} className="flex gap-2">
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-rhyze-coral" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
          </div>

          <div className="rounded-3xl border border-rhyze-gold/30 bg-rhyze-gold/10 p-6">
              <div className="mb-5 inline-flex rounded-2xl border border-rhyze-gold/40 bg-rhyze-black/30 p-4">
                <Calendar className="h-8 w-8 text-rhyze-gold" aria-hidden />
              </div>
              <h2 className="font-display text-4xl tracking-wider">Schedule</h2>
              {occurrence ? (
                <div className="mt-4 grid gap-3 text-sm text-rhyze-cream/75 sm:grid-cols-2">
                  <p className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-rhyze-gold" aria-hidden />
                    {occurrence.startAt.toLocaleString('en-US', {
                      timeZone: occurrenceLocalTimeZone(),
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </p>
                  <p className="flex items-center gap-2">
                    <Tag className="h-4 w-4 text-rhyze-gold" aria-hidden />
                    {freeClass ? freeLabel : '$' + ((occurrence.priceCents ?? 2500) / 100).toFixed(0)}
                  </p>
                  {!freeClass && isWeekly && !memberClassEvent && (
                    <p className="flex items-center gap-2 font-semibold text-rhyze-gold">
                      <Calendar className="h-4 w-4" aria-hidden />
                      Weekly recurring class
                    </p>
                  )}
                  {publicBookingCountLabel(
                    occurrenceBookingCount,
                    occurrence.capacity,
                  ) && (
                    <p className="text-rhyze-gold">
                      {publicBookingCountLabel(
                        occurrenceBookingCount,
                        occurrence.capacity,
                      )}
                    </p>
                  )}
                </div>
              ) : matchingSlot ? (
                <div className="mt-4 grid gap-3 text-sm text-rhyze-cream/75 sm:grid-cols-2">
                  <p className="flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-rhyze-gold" aria-hidden />
                    {matchingSlot.day}, {matchingSlot.date} at{' '}
                    {matchingSlot.time}
                  </p>
                  <p className="flex items-center gap-2">
                    <Tag className="h-4 w-4 text-rhyze-gold" aria-hidden />
                    {matchingSlot.price}
                  </p>
                  <p className="flex items-center gap-2 font-semibold text-rhyze-gold">
                    <Calendar className="h-4 w-4" aria-hidden />
                    Weekly recurring class
                  </p>
                  {publicBookingCountLabel(
                    matchingSlot.booked,
                    matchingSlot.capacity,
                  ) && (
                    <p className="text-rhyze-gold">
                      {publicBookingCountLabel(
                        matchingSlot.booked,
                        matchingSlot.capacity,
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-sm leading-relaxed text-rhyze-cream/75">
                  This class is part of the Rhyze catalog. Upcoming dates will
                  appear here once they are added to the live schedule.
                </p>
              )}
          </div>
        </div>

        {freeClass ? (
          <aside className="h-fit rounded-3xl border border-rhyze-gold bg-rhyze-charcoal p-6">
            <h2 className="font-display text-4xl text-rhyze-gold">{freeLabel}</h2>
            <p className="mt-3 text-white">Free to everyone. No class credit will be used.</p>
            {soldOut && availability?.waitlistFull ? <p>Waiting list full</p> : (
              <Link className="mt-5 block rounded-xl bg-rhyze-gold p-4 text-center font-bold text-black" href={effectiveBookingHref}>
                {soldOut ? 'Join waiting list' : 'Book for free'}
              </Link>
            )}
            {!session?.user && <Link className="mt-4 block underline" href={'/sign-up?callbackUrl=' + encodeURIComponent(memberBookingDestination)}>Create a free account</Link>}
          </aside>
        ) : <aside className="h-fit rounded-3xl border border-white/10 bg-rhyze-charcoal p-6 lg:sticky lg:top-28">
          {memberClassEvent && <p className="mb-5 rounded-2xl border border-rhyze-gold/30 bg-rhyze-gold/10 p-4 text-sm leading-relaxed text-rhyze-gold">{MEMBER_CLASS_EVENT_COPY}</p>}
          <p className="mb-3 text-xs uppercase tracking-[0.3em] text-rhyze-gold">
            Choose How To Book
          </p>
          {soldOut && <p className="mb-4 text-sm font-black text-rhyze-gold">{availability?.label}</p>}
          <div className="space-y-4">
            {soldOut && availability?.waitlistFull ? <p className="rounded-2xl bg-white/10 p-4 font-bold text-rhyze-cream/60">Waiting list full</p> : <Link
              href={effectiveBookingHref}
              className="focus-ring block rounded-2xl border border-rhyze-coral/50 bg-rhyze-coral/10 p-4 transition hover:border-rhyze-coral hover:bg-rhyze-coral/20"
            >
              <p className="text-[0.65rem] font-black uppercase tracking-[0.25em] text-rhyze-coral">
                {session?.user ? 'Your membership' : 'Already have a plan?'}
              </p>
              <div className="mt-1 flex items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-2xl tracking-wider">
                    {soldOut ? 'Join Waiting List' : 'Use Membership Credit'}
                  </h3>
                  <p className="mt-1 text-sm text-rhyze-cream/60">
                    {soldOut
                      ? 'This class is sold out. Join the five-person waiting list without being charged.'
                      : !session?.user
                      ? 'Sign in to check your membership and credits.'
                      : hasMembershipAccess
                        ? creditDisplay
                        : 'No available membership credits. Explore membership options below.'}
                  </p>
                </div>
                <span className="text-2xl text-rhyze-coral" aria-hidden>→</span>
              </div>
            </Link>}

            {activeMembership && !hasMembershipAccess && (
              <div className="rounded-2xl border border-rhyze-orange/50 bg-rhyze-orange/10 p-4">
                <p className="text-[0.65rem] font-black uppercase tracking-[0.25em] text-rhyze-orange">
                  Credits used
                </p>
                <h3 className="mt-1 font-display text-2xl tracking-wider">
                  Upgrade To Keep Booking
                </h3>
                <p className="mt-1 text-sm text-rhyze-cream/60">
                  Your account has 0 credits remaining. Choose a plan below to continue.
                </p>
              </div>
            )}

            {!activeMembership && !memberClassEvent && <Link
              href="/intro-offers"
              className="focus-ring block rounded-2xl border border-rhyze-gold/45 bg-rhyze-gold/10 p-4 transition hover:border-rhyze-gold hover:bg-rhyze-gold/20"
            >
              <p className="text-[0.65rem] font-black uppercase tracking-[0.25em] text-rhyze-gold">
                First-time clients
              </p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-2xl tracking-wider">
                    2-week intro offers
                  </h3>
                  <p className="mt-1 text-sm text-rhyze-cream/60">
                    3 Class Intro for $39 or Unlimited 2 Week Intro for $69.
                  </p>
                </div>
                <span className="font-display text-3xl text-rhyze-gold">
                  From $39
                </span>
              </div>
            </Link>}

            {(!activeMembership || memberClassEvent) && <Link
              href={occurrenceTicketDestination
                ? session?.user ? occurrenceTicketDestination : `/sign-in?callbackUrl=${encodeURIComponent(occurrenceTicketDestination)}`
                : purchaseHref(singleClassProduct?.id)}
              className="focus-ring block rounded-2xl border border-white/15 bg-rhyze-black/50 p-4 transition hover:border-rhyze-orange hover:bg-rhyze-orange/10"
            >
              <p className="text-[0.65rem] font-black uppercase tracking-[0.25em] text-rhyze-orange">
                No membership needed
              </p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-2xl tracking-wider">
                    {memberClassEvent ? 'Pay for this event' : 'Single Class'}
                  </h3>
                  <p className="mt-1 text-sm text-rhyze-cream/60">
                    {occurrenceTicketDestination
                      ? 'One ticket for this class and date only.'
                      : 'Purchase one credit for this class, valid for 1 month.'}
                  </p>
                </div>
                <span className="font-display text-3xl text-rhyze-gold">
                  ${(singleClassPrice / 100).toFixed(0)}
                </span>
              </div>
            </Link>}

            <div className="space-y-3 border-t border-rhyze-gold/25 pt-5">
              <div>
                <p className="text-[0.65rem] font-black uppercase tracking-[0.25em] text-rhyze-gold">
                  Save With A Membership
                </p>
                <p className="mt-1 text-sm text-rhyze-cream/60">
                  Join for the month and keep moving with Rhyze.
                </p>
              </div>
              <Link
                href={`/memberships?returnTo=${encodeURIComponent(returnPath)}`}
                className="focus-ring block rounded-2xl border border-rhyze-gold/45 bg-rhyze-gold/10 px-5 py-4 text-center text-xs font-black uppercase tracking-[0.18em] text-rhyze-gold transition hover:border-rhyze-gold hover:bg-rhyze-gold/20"
              >
                Explore Membership Options
              </Link>
            </div>
          </div>

        </aside>}
      </section>
    </main>
  );
}
