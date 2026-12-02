import { randomInt, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hasPriorStudioAccess, introClientAccounts } from '@/lib/domain/bookings/intro-entitlement';
import { legacyTrialInactivity } from '@/lib/domain/bookings/legacy-trial-inactivity';
import { hasPriorEventGuestCheckIn } from '@/lib/domain/bookings/prior-event-guest-check-in';
import { checkInGuest, linkGuestAccount, recordGuestPaperWaiver } from '@/lib/payments/special-event-guests';

const url = process.env.INTRO_GUEST_TEST_DATABASE_URL;
const db = new PrismaClient({ datasourceUrl: url ?? 'postgresql://localhost/intro_guest_test' });
vi.mock('@/lib/db/prisma', () => ({ get prisma() { return db; } }));

describe.skipIf(!url)('intro eligibility after a special event guest visit', () => {
  const occurrenceId = 'schedule-import-d7e5b1377dccf88d1d90068c557d';
  const phoneDigits = '201' + String(randomInt(10000000)).padStart(7, '0');
  const profile = (name: string, phone: string) => db.user.create({
    data: { name, email: randomUUID() + '@example.invalid', memberProfile: { create: { phone } } },
  });
  const priorAccess = (id: string) => db.$transaction(async tx =>
    hasPriorStudioAccess(tx, await introClientAccounts(tx, id)));

  beforeAll(async () => {
    const target = new URL(url!);
    if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/intro_guest_test') {
      throw new Error('Requires a disposable local intro_guest_test database with the special event migrations.');
    }
    expect(await db.$queryRaw`SELECT current_database() AS name`).toEqual([{ name: 'intro_guest_test' }]);
  });
  afterAll(() => db.$disconnect());

  it('counts an unlinked guest only after arrival and only for the matching full name and phone', async () => {
    const staff = await db.user.create({ data: { email: randomUUID() + '@example.invalid', role: 'ADMIN' } });
    const buyer = await db.user.create({ data: { email: randomUUID() + '@example.invalid' } });
    const waiver = await db.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true }, orderBy: { effectiveAt: 'desc' } })
      ?? await db.waiverVersion.create({ data: { version: 1, title: 'Guest waiver', body: 'Fixture', isActive: true, effectiveAt: new Date() } });
    await db.classOccurrence.upsert({ where: { id: occurrenceId }, update: {}, create: {
      id: occurrenceId, startAt: new Date('2026-12-12T00:30:00Z'), endAt: new Date('2026-12-12T01:45:00Z'), capacity: 1000,
      template: { create: { name: 'Guest event', slug: randomUUID(), description: '', isEvent: true, durationMinutes: 75,
        defaultCapacity: 1000, tags: [], equipment: [], category: { create: { name: 'Test event', slug: randomUUID() } } } },
    } });
    const payment = { userId: buyer.id, kind: 'EVENT' as const, amountCents: 5000,
      stripeCheckoutSessionId: 'cs_' + randomUUID(), stripePaymentIntentId: 'pi_' + randomUUID() };
    const order = await db.commerceOrder.create({ data: { ...payment, occurrenceId, status: 'PAID', paidAt: new Date() } });
    await db.paymentRecord.create({ data: { ...payment, commerceOrderId: order.id, status: 'SUCCEEDED', stripeEventId: 'evt_' + randomUUID() } });
    await db.$executeRaw`INSERT INTO "BlackFridayTicket" ("orderId", "occurrenceId", "userId", state, seats, "buyerName",
      "guestName", "guestPhone", "expiresAt", parameters)
      VALUES (${order.id}, ${occurrenceId}, ${buyer.id}, 'PAID', 2, 'Event Buyer', 'Jamie   Lee', ${'+1' + phoneDigits}, now(), '{}')`;
    const formattedPhone = '(' + phoneDigits.slice(0, 3) + ') ' + phoneDigits.slice(3, 6) + '-' + phoneDigits.slice(6);
    const invitee = await profile('JAMIE Lee', formattedPhone);
    expect(await priorAccess(invitee.id)).toBe(false);
    await recordGuestPaperWaiver({ orderId: order.id, displayedWaiverVersionId: waiver.id }, staff);
    expect(await priorAccess(invitee.id)).toBe(false);
    await db.user.delete({ where: { id: invitee.id } });
    await checkInGuest({ orderId: order.id }, staff);
    const guest = await profile('JAMIE Lee', formattedPhone);
    expect(await priorAccess(guest.id)).toBe(true);
    const relative = await profile('Casey Lee', formattedPhone);
    expect(await priorAccess(relative.id)).toBe(false);
    expect(await priorAccess((await profile('Jamie Lee', '7185550102')).id)).toBe(false);
    const [ticket] = await db.$queryRaw<{guestCheckedInAt: Date}[]>`SELECT "guestCheckedInAt" FROM "BlackFridayTicket" WHERE "orderId"=${order.id}`;
    const day = 24 * 60 * 60 * 1000;
    const paidAt = new Date(+ticket.guestCheckedInAt - 20 * day);
    const now = new Date(+ticket.guestCheckedInAt + 10 * day);
    const history = (id: string) => db.$transaction(tx => legacyTrialInactivity(tx, [id], paidAt, now));
    expect(await history(guest.id)).toEqual({expiredAt: null, inactiveNow: false});
    expect(await history(relative.id)).toEqual({expiredAt: now, inactiveNow: true});
    await linkGuestAccount({ orderId: order.id, selectedUserId: guest.id, identityConfirmed: true }, staff);
    await db.user.update({ where: { id: guest.id }, data: { name: 'Jamie Smith' } });
    expect(await priorAccess(guest.id)).toBe(true);
    expect(await priorAccess((await profile('Jamie Lee', formattedPhone)).id)).toBe(false);
    const expiresAfterVisit = new Date(+ticket.guestCheckedInAt + 30 * day);
    expect(await db.$transaction(tx => legacyTrialInactivity(tx, [guest.id], paidAt, expiresAfterVisit)))
      .toEqual({expiredAt: expiresAfterVisit, inactiveNow: true});
    // Staff correcting the linked roster supersedes the original ticket stamp.
    await db.attendanceRecord.delete({ where: { occurrenceId_userId: { userId: guest.id, occurrenceId } } });
    expect(await priorAccess(guest.id)).toBe(false);
    expect(await history(guest.id)).toEqual({expiredAt: now, inactiveNow: true});
  });

  it('preserves eligibility on databases without guest check-in records', async () => {
    const guest = await profile('Eligible Guest', '2015550188');
    await db.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL search_path TO pg_catalog`;
      expect(await hasPriorEventGuestCheckIn(tx, [guest.id])).toBe(false);
      await tx.$executeRaw`CREATE TEMP TABLE "BlackFridayTicket" ("orderId" text) ON COMMIT DROP`;
      expect(await hasPriorEventGuestCheckIn(tx, [guest.id])).toBe(false);
    });
  });
});
