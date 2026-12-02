import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { legacyTrialInactivity } from '@/lib/domain/bookings/legacy-trial-inactivity';

const url = process.env.INTRO_GUEST_TEST_DATABASE_URL;
const db = new PrismaClient({ datasourceUrl: url ?? 'postgresql://localhost/intro_guest_test' });
const paidAt = new Date('2026-10-05T16:00:00Z');
const day = 24 * 60 * 60 * 1000;
const afterPayment = (days: number) => new Date(paidAt.getTime() + days * day);

describe.skipIf(!url)('legacy trial visit history', () => {
  let templateId: string;
  const user = () => db.user.create({ data: { email: randomUUID() + '@example.invalid' } });
  const occurrence = (days: number) => db.classOccurrence.create({ data: {
    templateId, startAt: afterPayment(days), endAt: new Date(+afterPayment(days) + 60 * 60 * 1000), capacity: 10,
  } });
  const inactivity = (userIds: string[], now: Date) => db.$transaction(tx => legacyTrialInactivity(tx, userIds, paidAt, now));

  beforeAll(async () => {
    const target = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/intro_guest_test') {
      throw new Error('Requires a disposable local intro_guest_test database.');
    }
    expect(await db.$queryRaw`SELECT current_database() AS name`).toEqual([{ name: 'intro_guest_test' }]);
    templateId = (await db.classTemplate.create({ data: {
      name: 'Legacy trial visit', slug: randomUUID(), description: '', durationMinutes: 60, defaultCapacity: 10,
      equipment: [], tags: [], category: { create: { name: 'Legacy trial', slug: randomUUID() } },
    } })).id;
  });
  afterAll(() => db.$disconnect());

  it('expires exactly 720 hours after payment with no actual visit, across the fall clock change', async () => {
    const { id: userId } = await user();
    for (const status of ['CONFIRMED', 'NO_SHOW', 'CANCELLED', 'LATE_CANCELLED'] as const) {
      const { id: occurrenceId } = await occurrence(27);
      await db.booking.create({ data: { userId, occurrenceId, status } });
      if (status === 'NO_SHOW') await db.attendanceRecord.create({ data: { userId, occurrenceId, status } });
    }
    for (const days of [-3, 45]) {
      await db.attendanceRecord.create({ data: { userId, occurrenceId: (await occurrence(days)).id, status: 'ATTENDED' } });
    }
    await db.sombleClientProfile.create({ data: {
      userId, sourceStatus: 'active', sourceFile: 'fixture', sourceJoinedAt: afterPayment(5),
      totalWorkouts: 16, importedAt: afterPayment(20), lastLoginAt: afterPayment(25),
    } });
    expect(await inactivity([userId], afterPayment(-1))).toEqual({ expiredAt: null, inactiveNow: false });
    expect(await inactivity([userId], new Date(+afterPayment(30) - 1))).toEqual({ expiredAt: null, inactiveNow: false });
    expect(await inactivity([userId], afterPayment(30))).toEqual({ expiredAt: afterPayment(30), inactiveNow: true });
  });

  it('combines attended bookings, roster marks and dated imported workouts across matching accounts', async () => {
    const { id } = await user();
    const { id: alias } = await user();
    await db.booking.create({ data: { userId: id, occurrenceId: (await occurrence(15)).id, status: 'ATTENDED', bookedAt: paidAt } });
    await db.attendanceRecord.create({ data: {
      userId: alias, occurrenceId: (await occurrence(42)).id, status: 'CHECKED_IN', checkedInAt: afterPayment(125),
    } });
    await db.sombleClientProfile.create({ data: {
      userId: id, sourceStatus: 'active', sourceFile: 'fixture', sourceJoinedAt: paidAt, lastWorkoutAt: afterPayment(70),
    } });
    const accounts = [id, alias];
    expect(await inactivity(accounts, afterPayment(99))).toEqual({ expiredAt: null, inactiveNow: false });
    expect(await inactivity(accounts, afterPayment(100))).toEqual({ expiredAt: afterPayment(100), inactiveNow: true });
    // Arriving exactly when the full gap ends resets current eligibility but cannot restore the old pass.
    await db.attendanceRecord.create({ data: { userId: id, occurrenceId: (await occurrence(100)).id, status: 'ATTENDED' } });
    expect(await inactivity(accounts, afterPayment(100))).toEqual({ expiredAt: afterPayment(100), inactiveNow: false });
    expect(await inactivity(accounts, afterPayment(130))).toEqual({ expiredAt: afterPayment(100), inactiveNow: true });
  });
});
