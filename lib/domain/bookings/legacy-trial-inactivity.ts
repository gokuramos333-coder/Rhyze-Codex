import type { Prisma } from '@prisma/client';
import { eventGuestCheckIns } from './prior-event-guest-check-in';

export const LEGACY_TRIAL_INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;

export async function legacyTrialInactivity(
  tx: Prisma.TransactionClient,
  userIds: string[],
  paidAt: Date,
  now: Date,
  evidenceThrough = now,
): Promise<{ expiredAt: Date | null; inactiveNow: boolean }> {
  if (now.getTime() - paidAt.getTime() < LEGACY_TRIAL_INACTIVITY_MS) return { expiredAt: null, inactiveNow: false };

  const userId = { in: userIds };
  // Project a future class using visits that have actually occurred by the time of booking.
  const visitCutoff = new Date(Math.min(now.getTime(), evidenceThrough.getTime()));
  const window = { gte: paidAt, lte: visitCutoff };
  const [classes, imported, guests] = await Promise.all([
    // The roster can be marked retroactively. Count the attended class once, at its scheduled start.
    tx.classOccurrence.findMany({
      where: { startAt: window, OR: [
        { attendanceRecords: { some: { userId, status: { in: ['ATTENDED', 'CHECKED_IN'] } } } },
        { bookings: { some: { userId, status: 'ATTENDED' } } },
      ] },
      select: { id: true, startAt: true },
    }),
    // Date-only Somble exports retain the timestamp assigned by the importer. Workout totals have no dates.
    tx.sombleClientProfile.findMany({ where: { userId, lastWorkoutAt: window }, select: { lastWorkoutAt: true } }),
    eventGuestCheckIns(tx, userIds),
  ]);
  // A linked guest has a copy of the same visit on the roster. Keep the actual guest arrival.
  const guestOccurrences = new Set(guests.map(guest => guest.occurrenceId));
  const visits = [
    ...classes.filter(occurrence => !guestOccurrences.has(occurrence.id)).map(occurrence => occurrence.startAt),
    ...imported.flatMap(profile => profile.lastWorkoutAt ? [profile.lastWorkoutAt] : []),
    ...guests.map(guest => guest.guestCheckedInAt).filter(checkedInAt => checkedInAt >= paidAt && checkedInAt <= visitCutoff),
  ].sort((a, b) => a.getTime() - b.getTime());

  let nextExpiry = paidAt.getTime() + LEGACY_TRIAL_INACTIVITY_MS;
  let expiredAt: Date | null = null;
  for (const visit of visits) {
    if (visit.getTime() >= nextExpiry) expiredAt ??= new Date(nextExpiry);
    nextExpiry = visit.getTime() + LEGACY_TRIAL_INACTIVITY_MS;
  }
  const inactiveNow = now.getTime() >= nextExpiry;
  if (inactiveNow) expiredAt ??= new Date(nextExpiry);
  return { expiredAt, inactiveNow };
}
