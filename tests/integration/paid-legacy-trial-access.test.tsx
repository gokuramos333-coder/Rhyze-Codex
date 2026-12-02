import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import { processStripeEvent } from '@/lib/payments/webhook-processor';
import { paidLegacyTrialPurchases } from '@/lib/domain/bookings/paid-legacy-trial';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ member: vi.fn(), owner: vi.fn() }));
vi.mock('@/lib/db/prisma', () => ({ get prisma() { return db; } }));
vi.mock('@/lib/auth/session', () => ({ requireArea: auth.member, requireApprovedOwner: auth.owner, requireActiveUser: auth.owner }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Error(url); } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/notifications/email-queue', () => ({ queueEmail: vi.fn() }));
vi.mock('@/lib/notifications/admin-booking-cancellations', () => ({ notifyAdminBookingCancellation: vi.fn() }));

import { markAttendanceAction } from '@/app/(portal)/instructor/classes/[occurrenceId]/roster/actions';
import AdminRosterPage from '@/app/(studio)/admin/schedule/[occurrenceId]/roster/page';
import MemberHomePage from '@/app/(portal)/member/page';
import { bookOccurrenceAction } from '@/app/(portal)/member/bookings/actions';
import { rescheduleMemberBookingAction } from '@/app/(portal)/member/bookings/reschedule/actions';
import { addMemberToClassAction } from '@/app/(studio)/admin/schedule/[occurrenceId]/roster/actions';

const db = new PrismaClient({ datasourceUrl: process.env.INTRO_TEST_DATABASE_URL ?? 'postgresql://localhost/intro_test' });
const day = 86_400_000;
const at = (offset: number) => new Date(Date.now() + offset * day);
function form(fields: Record<string, string>) {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  return formData;
}

describe.skipIf(!process.env.INTRO_TEST_DATABASE_URL)('paid seven-day trial inactivity on booking paths', () => {
  let userId: string, email: string, productId: string, templateId: string, waiverId: string;
  beforeAll(async () => {
    const url = new URL(process.env.INTRO_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/intro_test') throw Error('Use a disposable local intro_test database.');
    const user = await db.user.create({ data: { email: randomUUID() + '@example.invalid', role: 'OWNER' } });
    auth.owner.mockResolvedValue(user);
    const product = await db.product.create({ data: { name: 'Legacy paid week', slug: randomUUID(), description: '', kind: 'INTRO_TRIAL', trialDays: 7, priceCents: 700, isUnlimited: true, eligibleCategoryIds: [] } });
    productId = product.id;
    const template = await db.classTemplate.create({ data: {
      name: 'Legacy test', slug: randomUUID(), description: '', durationMinutes: 60, defaultCapacity: 10, tags: [], equipment: [],
      category: { create: { name: 'Legacy trial expiry', slug: randomUUID() } },
    } });
    templateId = template.id;
    waiverId = (await db.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true } }) ??
      await db.waiverVersion.create({ data: { version: 1, title: 'Test', body: 'Test', isActive: true, effectiveAt: new Date() } })).id;
  });
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    email = randomUUID() + '@example.invalid';
    const user = await db.user.create({ data: { email, status: 'ACTIVE', waiverAcceptances: { create: { waiverVersionId: waiverId, signedDate: new Date() } } } });
    userId = user.id;
    auth.member.mockResolvedValue(user);
  });
  const occurrence = (offset: number) => db.classOccurrence.create({ data: { templateId, startAt: at(offset), endAt: at(offset + 1/24), capacity: 10 } });
  async function nativeTrial(age: number, paid = true, activatedAt: Date | null = null) {
    const paidAt = at(-age);
    const end = activatedAt && new Date(+activatedAt + 7 * day);
    return db.purchase.create({ data: {
      userId, productId, amountCents: paid ? 700 : 0, status: 'PAID', paidAt, stripePaymentIntentId: paid ? 'pi_' + randomUUID() : null,
      membership: { create: { userId, productId, activatedAt, currentPeriodStart: activatedAt ?? paidAt, currentPeriodEnd: end, status: 'TRIALING' } },
      creditAccount: { create: { userId, label: 'Trial', isUnlimited: true, validFrom: activatedAt ?? paidAt, validUntil: end } },
    }, include: { creditAccount: true, membership: true } });
  }
  it('does not restart a forfeited trial on a later webhook replay', async () => {
    const purchase = await nativeTrial(45);
    const replay = {
      id: 'evt_' + randomUUID(), type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'cs_' + randomUUID(), mode: 'payment', payment_status: 'paid', payment_intent: purchase.stripePaymentIntentId,
        currency: 'usd', amount_total: 700, metadata: { purchaseId: purchase.id } } },
    } as unknown as Stripe.Event;
    await db.$transaction(tx => processStripeEvent(tx, replay));
    expect((await db.purchase.findUniqueOrThrow({ where: { id: purchase.id } })).paidAt).toEqual(purchase.paidAt);
    await expect(bookOccurrenceAction(form({ occurrenceId: (await occurrence(1)).id, creditAccountId: purchase.creditAccount!.id }))).rejects.toThrow('result=access');
  });
  it('requires matching payment evidence and preserves unverified manual access', async () => {
    const manual = await nativeTrial(45);
    await db.purchase.update({ where: { id: manual.id }, data: { stripePaymentIntentId: null } });
    const paid = await nativeTrial(46);
    await db.purchase.update({ where: { id: paid.id }, data: { stripePaymentIntentId: null } });
    await db.paymentRecord.create({ data: { userId, purchaseId: paid.id, kind: 'PRODUCT_PURCHASE', status: 'SUCCEEDED', amountCents: 700, stripeCheckoutSessionId: 'cs_' + randomUUID(), stripeEventId: 'evt_' + randomUUID() } });
    const conflict = await nativeTrial(47);
    await db.paymentRecord.create({ data: { userId, purchaseId: conflict.id, kind: 'PRODUCT_PURCHASE', status: 'SUCCEEDED', amountCents: 100, stripePaymentIntentId: conflict.stripePaymentIntentId, stripeEventId: 'evt_' + randomUUID() } });
    const rejected = await nativeTrial(48);
    await db.auditLog.create({ data: { id: 'intro-return:' + rejected.id, entityType: 'Purchase', entityId: rejected.id, action: 'purchase.intro-return-required' } });
    const assigned = await nativeTrial(49);
    await db.purchase.update({ where: { id: assigned.id }, data: { policyAcceptance: { source: 'ADMIN_ASSIGNMENT' } } });
    await nativeTrial(50, false);
    expect((await paidLegacyTrialPurchases(db, [userId])).map(row => row.id)).toEqual([paid.id]);
  });
  it('denies member booking from a waitlist opening after the first 30-day gap, even after a later visit', async () => {
    const purchase = await nativeTrial(45);
    const attended = await db.booking.create({ data: { userId, occurrenceId: (await occurrence(-1)).id, status: 'ATTENDED' } });
    const next = await occurrence(1);
    await db.waitlistEntry.create({ data: { userId, occurrenceId: next.id } });
    await expect(bookOccurrenceAction(form({ occurrenceId: next.id, creditAccountId: purchase.creditAccount!.id }))).rejects.toThrow('result=access');
    expect(await db.booking.findUnique({ where: { id: attended.id } })).toMatchObject({ status: 'ATTENDED' });
    expect(await db.booking.findFirst({ where: { userId, occurrenceId: next.id } })).toBeNull();
    expect(await db.waitlistEntry.findFirst({ where: { userId, occurrenceId: next.id } })).toMatchObject({ status: 'WAITING' });
    expect(await db.purchase.findUnique({ where: { id: purchase.id } })).toMatchObject({ status: 'PAID', refundedAmountCents: 0, paidAt: purchase.paidAt });
  });
  it('hides the expired unactivated pass from member home and uses independent available credit', async () => {
    await nativeTrial(45);
    const html = renderToStaticMarkup(await MemberHomePage());
    expect(html).toContain('Trial expired');
    expect(html).not.toContain('UNLIMITED ACCESS / 7 DAY TRIAL');
    const pack = await db.creditAccount.create({ data: { userId, label: 'Independent paid pack', entries: { create: { quantity: 1, type: 'GRANT' } } } });
    const next = await occurrence(1);
    await expect(bookOccurrenceAction(form({ occurrenceId: next.id }))).rejects.toThrow('result=confirmed');
    expect(await db.booking.findFirst({ where: { occurrenceId: next.id, userId } })).toMatchObject({ policySnapshot: { creditAccountId: pack.id } });
  });
  it('keeps the earlier seven-day cap on the class date for staff bookings', async () => {
    await nativeTrial(10, true, at(-1));
    const next = await occurrence(7);
    await expect(addMemberToClassAction(form({ memberQuery: email, occurrenceId: next.id }))).rejects.toThrow('result=member-no-credit');
  });
  it('denies a staff roster addition from a stale paid pass', async () => {
    await nativeTrial(45);
    const next = await occurrence(1);
    await expect(addMemberToClassAction(form({ memberQuery: email, occurrenceId: next.id }))).rejects.toThrow('result=member-no-credit');
    expect(await db.booking.count({ where: { occurrenceId: next.id } })).toBe(0);
  });
  it('shows an expired client has no current roster plan and keeps the original trial payment label', async () => {
    const purchase = await nativeTrial(45);
    const source = await occurrence(1);
    await db.booking.create({ data: { occurrenceId: source.id, userId, policySnapshot: { accessType: 'INTRO_TRIAL', creditAccountId: purchase.creditAccount!.id } } });
    const html = renderToStaticMarkup(await AdminRosterPage({ params: Promise.resolve({ occurrenceId: source.id }) }));
    expect(html).toContain('Paid with: $7 intro trial');
    expect(html).toContain('Plan: No active plan');
  });
  it('keeps a confirmed booking in place when its stale trial can no longer fund a transfer', async () => {
    const purchase = await nativeTrial(45, true, at(-1));
    const source = await occurrence(1);
    const booking = await db.booking.create({ data: { occurrenceId: source.id, userId, policySnapshot: { accessType: 'INTRO_TRIAL', creditAccountId: purchase.creditAccount!.id } } });
    await expect(rescheduleMemberBookingAction(form({ bookingId: booking.id, destinationId: (await occurrence(2)).id }))).rejects.toThrow('reschedule-destination');
    expect(await db.booking.findUnique({ where: { id: booking.id } })).toMatchObject({ status: 'CONFIRMED', occurrenceId: source.id });
  });
  it('denies day 31 bookings from day 29 until an actual intervening visit is recorded', async () => {
    const purchase = await nativeTrial(29);
    const next = await occurrence(2);
    const request = form({ occurrenceId: next.id, creditAccountId: purchase.creditAccount!.id });
    await expect(bookOccurrenceAction(request)).rejects.toThrow('result=access');
    await expect(addMemberToClassAction(form({ memberQuery: email, occurrenceId: next.id }))).rejects.toThrow('result=member-no-credit');
    await db.attendanceRecord.create({ data: { userId, occurrenceId: (await occurrence(-1)).id, status: 'ATTENDED' } });
    await expect(bookOccurrenceAction(request)).rejects.toThrow('result=confirmed');
  });
  it('refuses stale admission without cancelling the existing booking or changing its payment', async () => {
    const purchase = await nativeTrial(31);
    const source = await occurrence(1/24);
    const booking = await db.booking.create({ data: { userId, occurrenceId: source.id, policySnapshot: { accessType: 'INTRO_TRIAL', creditAccountId: purchase.creditAccount!.id } } });
    await expect(markAttendanceAction(form({ occurrenceId: source.id, bookingId: booking.id, status: 'CHECKED_IN' }))).rejects.toThrow('legacy-trial-expired');
    expect(await db.attendanceRecord.count({ where: { bookingId: booking.id } })).toBe(0);
    expect(await db.booking.findUniqueOrThrow({ where: { id: booking.id } })).toMatchObject({ status: 'CONFIRMED' });
    expect(await db.paymentRecord.count({ where: { bookingId: booking.id } })).toBe(0);
  });
  it.each([[28, true], [45, false]] as const)('keeps originally eligible paid or free access (age %s, paid %s)', async (age, paid) => {
    await nativeTrial(age, paid);
    await expect(bookOccurrenceAction(form({ occurrenceId: (await occurrence(1)).id }))).rejects.toThrow('result=confirmed');
  });
  it('binds a generic imported Classpack payment only to a unique, same-time imported paid week', async () => {
    const paidAt = at(-45);
    const name = 'Intro Offer 7-Days';
    const transaction = { userId, transferredAt: paidAt, amountCents: 700, contentType: 'Classpack', supporterName: '', sourceFile: 'fixture', transferId: randomUUID(), paymentId: randomUUID() };
    const receipt = await db.sombleTransaction.create({ data: transaction });
    expect(await paidLegacyTrialPurchases(db, [userId])).toEqual([]);
    const product = await db.product.create({ data: { name, kind: 'INTRO_TRIAL', slug: randomUUID(), priceCents: 700, description: '', trialDays: 7, eligibleCategoryIds: [] } });
    const membership = await db.membership.create({ data: { userId, productId: product.id, currentPeriodStart: paidAt, status: 'ACTIVE' } });
    const account = await db.creditAccount.create({ data: { userId, label: 'Somble · ' + name + ' · ' + paidAt.toISOString(), isUnlimited: true, validFrom: paidAt } });
    expect(await paidLegacyTrialPurchases(db, [userId])).toEqual([{ source: 'somble', id: receipt.id, userId, paidAt, membershipId: membership.id, creditAccountId: account.id }]);
    await db.sombleTransaction.create({ data: { ...transaction, transferId: randomUUID(), paymentId: randomUUID() } });
    expect(await paidLegacyTrialPurchases(db, [userId])).toEqual([]);
  });
  it('denies only the exactly identified imported trial account on a staff roster', async () => {
    const paidAt = at(-45);
    const name = 'Intro Offer 7-Days';
    const product = await db.product.create({ data: { name, slug: randomUUID(), description: '', kind: 'INTRO_TRIAL', priceCents: 700, customPlanType: 'Legacy Somble import', eligibleCategoryIds: [] } });
    await db.sombleTransaction.create({ data: { userId, transferredAt: paidAt, amountCents: 700, contentType: name, transferId: randomUUID(), paymentId: 'ch_' + randomUUID(), supporterName: '', sourceFile: 'test' } });
    await db.membership.create({ data: { userId, productId: product.id, currentPeriodStart: paidAt, status: 'ACTIVE' } });
    await db.creditAccount.create({ data: { userId, label: 'Somble · ' + name + ' · ' + paidAt.toISOString(), isUnlimited: true, validFrom: paidAt } });
    const next = await occurrence(1);
    await expect(addMemberToClassAction(form({ memberQuery: email, occurrenceId: next.id }))).rejects.toThrow('result=member-no-credit');
    const pack = await db.creditAccount.create({ data: { userId, label: 'Somble · Different plan · ' + paidAt.toISOString(), isUnlimited: true, validFrom: paidAt } });
    await expect(addMemberToClassAction(form({ memberQuery: email, occurrenceId: next.id }))).rejects.toThrow('result=member-added');
    expect(await db.booking.findFirst({ where: { userId, occurrenceId: next.id } })).toMatchObject({ policySnapshot: { creditAccountId: pack.id } });
  });
});
