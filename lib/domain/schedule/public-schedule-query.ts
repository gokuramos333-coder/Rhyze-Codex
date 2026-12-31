import { isComplimentaryClass } from '@/lib/catalog/class-pricing';
import { isBellBodyDemo } from '@/lib/domain/schedule/bell-body-demo';
import { paidEventDisplayCounts } from '@/lib/domain/bookings/paid-event-display';
import 'server-only';
import { bookingAvailability } from '@/lib/catalog/booking-availability';
import { occurrenceDurationMinutes } from '@/lib/domain/schedule/occurrence-management';
import { isPublicEvent } from '@/lib/catalog/member-class-event';
import { prisma } from '@/lib/db/prisma';
import { resolveClassArtwork } from './class-artwork';
import {
  buildPublicScheduleFilterOptions,
  localDateKey,
  publicScheduleDetailHref,
  type PublicCalendarSlot,
} from './public-calendar';
import {
  occurrenceInstructorName,
  occurrenceTitle,
  occurrenceTitleWithInstructor,
} from './occurrence-management';

function datePart(
  date: Date,
  timezone: string,
  options: Intl.DateTimeFormatOptions,
) {
  return date.toLocaleString('en-US', { timeZone: timezone, ...options });
}

function isAugust2026WednesdayReplacementWindow(date: Date, timezone: string) {
  const localDate = localDateKey(date, timezone);
  return localDate >= '2026-08-17' && localDate <= '2026-08-31';
}

function isThisWeekIgniteSub(date: Date, timezone: string, templateName: string) {
  const localDate = localDateKey(date, timezone);
  return (
    localDate >= '2026-08-17' &&
    localDate <= '2026-08-23' &&
    templateName.toLowerCase().startsWith('ignite')
  );
}

export async function loadPublicScheduleSlots(
  from?: Date,
  filters: {
    classSlug?: string;
    categorySlug?: string;
    instructorId?: string;
  } = {},
): Promise<PublicCalendarSlot[]> {
  const occurrences = await prisma.classOccurrence.findMany({
    where: {
      archivedAt: null,
      status: from ? 'SCHEDULED' : { in: ['SCHEDULED', 'COMPLETED'] },
      ...(from ? { startAt: { gte: from } } : { OR: [{ startAt: { lt: new Date() } }, { template: { isActive: true } }] }),
      template: {
        ...(from ? { isActive: true } : {}),
        archivedAt: null,
        ...(filters.classSlug ? { slug: filters.classSlug } : {}),
        ...(filters.categorySlug
          ? { category: { slug: filters.categorySlug } }
          : {}),
      },
      ...(filters.instructorId
        ? { instructorId: filters.instructorId }
        : {}),
    },
    include: {
      template: { include: { category: true } },
      instructor: { include: { instructorProfile: true } },
      room: true,
      _count: {
        select: {
          bookings: { where: { status: 'CONFIRMED' } },
          waitlistEntries: { where: { status: 'WAITING' } },
        },
      },
    },
    orderBy: { startAt: 'asc' },
  });

  const paidCounts = await paidEventDisplayCounts(occurrences.map((occurrence) => occurrence.id));
  return occurrences.flatMap((occurrence) => {
    const timezone = occurrence.timezone || 'America/New_York';
    const templateName = occurrence.template.name;
    const isWednesdayReplacement = isAugust2026WednesdayReplacementWindow(occurrence.startAt, timezone);
    const lowerTemplateName = templateName.toLowerCase();
    if (
      isWednesdayReplacement &&
      (lowerTemplateName.includes('core 360') || lowerTemplateName.includes('core with carla'))
    ) {
      return [];
    }
    const isWorkAndToneReplacement =
      isWednesdayReplacement && lowerTemplateName.includes('grind & grow');
    const isIgniteSub = isThisWeekIgniteSub(occurrence.startAt, timezone, templateName);
    const instructorName = isWorkAndToneReplacement || isIgniteSub ? 'Vanessa Ramos' : occurrenceInstructorName(occurrence);
    const dateKey = localDateKey(occurrence.startAt, timezone);

    const baseClassName = isWorkAndToneReplacement
      ? 'Work & Tone'
      : isIgniteSub
        ? 'Ignite with Vanessa'
        : occurrenceTitle(occurrence);

    const complimentaryClass = isComplimentaryClass(occurrence);
    const complimentaryDemo = complimentaryClass && isBellBodyDemo(occurrence);
    const nativeBooked = occurrence._count.bookings + occurrence.historicalSignupCount;
    const availability = bookingAvailability(nativeBooked + (occurrence.pendingTicketSeats ?? 0), occurrence.capacity, occurrence._count.waitlistEntries);
    return {
      id: occurrence.id,
      startsAt: occurrence.startAt.toISOString(),
      isPast: occurrence.status === 'COMPLETED' || occurrence.startAt <= new Date(),
      dateKey,
      dayLabel: datePart(occurrence.startAt, timezone, { weekday: 'long' }),
      shortDay: datePart(occurrence.startAt, timezone, { weekday: 'short' }),
      dateLabel: datePart(occurrence.startAt, timezone, {
        month: 'short',
        day: 'numeric',
      }),
      timeLabel: datePart(occurrence.startAt, timezone, {
        hour: 'numeric',
        minute: '2-digit',
      }),
      templateSlug: occurrence.template.slug,
      className: occurrenceTitleWithInstructor(baseClassName, instructorName),
      category: occurrence.template.category.name,
      instructor: instructorName,
      photo: resolveClassArtwork(occurrence, instructorName),
      isEvent: isPublicEvent(occurrence.template),
      isSubstitute: occurrence.isSubstitute || isIgniteSub,
      room: occurrence.room?.name || 'Rhyze Floor',
      duration: `${occurrenceDurationMinutes(occurrence)} min`,
      capacity: occurrence.capacity,
      booked: paidCounts.get(occurrence.id) ?? nativeBooked,
      availability,
      waitlist: occurrence._count.waitlistEntries,
      complimentaryDemo,
      complimentaryClass,
      price: complimentaryDemo ? 'Complimentary Demo' : complimentaryClass ? 'Complimentary Class' : `$${((occurrence.priceCents ?? 2500) / 100).toFixed(0)}`,
      bookingHref: publicScheduleDetailHref({
        occurrenceId: occurrence.id,
        templateSlug: occurrence.template.slug,
        isEvent: isPublicEvent(occurrence.template),
      }),
    };
  });
}

export async function loadPublicScheduleFilterOptions(from?: Date) {
  const occurrences = await prisma.classOccurrence.findMany({
    where: {
      archivedAt: null,
      status: from ? 'SCHEDULED' : { in: ['SCHEDULED', 'COMPLETED'] },
      ...(from ? { startAt: { gte: from } } : { OR: [{ startAt: { lt: new Date() } }, { template: { isActive: true } }] }),
      template: { ...(from ? { isActive: true } : {}), archivedAt: null },
    },
    select: {
      instructor: { select: { id: true, name: true } },
      template: {
        select: {
          category: { select: { name: true, slug: true } },
        },
      },
    },
    orderBy: { startAt: 'asc' },
  });

  return buildPublicScheduleFilterOptions(
    occurrences.map((occurrence) => ({
      instructor: occurrence.instructor,
      category: occurrence.template.category,
    })),
  );
}
