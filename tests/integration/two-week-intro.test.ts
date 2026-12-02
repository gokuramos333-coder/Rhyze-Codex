import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { reconcileIntroPaymentReturns } from '@/lib/payments/intro-payment-return';
import { introWindow } from '@/lib/domain/bookings/two-week-intro';

const f = vi.hoisted(() => ({ auth: vi.fn(), create: vi.fn(), retrieve: vi.fn(), expire: vi.fn(), refund: vi.fn() }));
vi.mock('@/lib/db/prisma', () => ({ get prisma() { return db; } }));
vi.mock('@/lib/auth/session', () => ({ requireArea: f.auth }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Error('redirect ' + url); } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/payments/stripe', () => ({ stripeIsConfigured: () => true, getStripe: () => ({ checkout: { sessions: { create: f.create, retrieve: f.retrieve, expire: f.expire } }, refunds: { create: f.refund } }) }));
vi.mock('@/lib/notifications/email-queue', () => ({ queueEmail: vi.fn() }));
vi.mock('@/lib/notifications/admin-booking-cancellations', () => ({ notifyAdminBookingCancellation: vi.fn() }));
import { startCheckoutAction } from '@/app/(portal)/member/membership/actions';
import { bookOccurrenceAction, cancelBookingAction } from '@/app/(portal)/member/bookings/actions';
import { processStripeEvent } from '@/lib/payments/webhook-processor';

const db = new PrismaClient({ datasourceUrl: process.env.INTRO_TEST_DATABASE_URL ?? 'postgresql://localhost/intro_test' });
const three = 'intro-three-classes';
const unlimited = 'intro-unlimited-two-weeks';
const form = (key: string, value: string) => { const data = new FormData(); data.set(key, value); return data; };
const sessions = new Map<string, { id: string; url: string; status: string }>();
describe.skipIf(!process.env.INTRO_TEST_DATABASE_URL)('two-week intro against disposable Postgres', () => {
  let userId: string, categoryId: string, waiverId: string;
  const firstDate = new Date(Date.now() + 32 * 86400000);
  const occurrence = async (offsetDays: number, isEvent = false) => {
    const startAt = new Date(+firstDate + offsetDays * 86400000);
    return db.classOccurrence.create({ data: {
      startAt, endAt: new Date(+startAt + 3600000), capacity: 10,
      template: { create: { name: 'Intro test', slug: randomUUID(), description: '', categoryId, isEvent, durationMinutes: 60, defaultCapacity: 10, tags: [], equipment: [] } },
    } });
  };
  beforeAll(async () => {
    const url = new URL(process.env.INTRO_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/intro_test') throw Error('Use an owned local intro_test database.');
    const identity = await db.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    expect(identity[0].db).toBe('intro_test');
    categoryId = (await db.classCategory.create({ data: { name: 'Intro test', slug: randomUUID() } })).id;
    waiverId = (await db.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true } }) ??
      await db.waiverVersion.create({ data: { version: 1, title: 'Test', body: 'Test', effectiveAt: new Date(), isActive: true } })).id;
  });
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    const user = await db.user.create({ data: { email: randomUUID() + '@example.invalid', status: 'ACTIVE' } });
    userId = user.id;
    await db.waiverAcceptance.create({ data: { userId, waiverVersionId: waiverId, signedDate: new Date() } });
    f.auth.mockResolvedValue(user);
    f.create.mockImplementation(async (params, opts) => {
      expect(params.mode).toBe('payment');
      expect(params.payment_intent_data.setup_future_usage).toBeUndefined();
      expect(params.subscription_data).toBeUndefined();
      let session = sessions.get(opts.idempotencyKey);
      if (!session) {
        session = { id: 'cs_' + params.metadata.purchaseId, url: 'https://example.invalid/' + params.metadata.purchaseId, status: 'open' };
        sessions.set(opts.idempotencyKey, session);
      }
      return session;
    });
    f.retrieve.mockImplementation(async id => [...sessions.values()].find(x => x.id === id));
    f.expire.mockImplementation(async id => { const session = [...sessions.values()].find(x => x.id === id)!; session.status = 'expired'; return session; });
    f.refund.mockResolvedValue({ id: 're_test', status: 'succeeded' });
  });
  const checkout = (sku: string) => startCheckoutAction(form('productId', sku)).catch(e => String(e));
  const book = (id: string) => bookOccurrenceAction(form('occurrenceId', id)).catch(e => String(e));
  async function fulfill(productId: string) {
    const purchase = await db.purchase.findFirstOrThrow({ where: { productId, userId, status: { in: ['PENDING', 'PAID'] } } });
    const event = { id: 'evt_' + randomUUID(), livemode: false, type: 'checkout.session.completed', created: Math.floor(Date.now()/1000),
      data: { object: { id: purchase.stripeCheckoutSessionId, mode: 'payment', status: 'complete', payment_status: 'paid', amount_total: purchase.amountCents,
        currency: 'usd', payment_intent: 'pi_' + purchase.id, metadata: { purchaseId: purchase.id } } } } as unknown as Stripe.Event;
    await db.$transaction(tx => processStripeEvent(tx, event));
    return db.creditAccount.findUnique({ where: { sourcePurchaseId: purchase.id }, include: { entries: true } });
  }
  it('reuses simultaneous checkout, grants three credits once, enforces dates, eligibility and exhaustion', async () => {
    const results = await Promise.all([checkout(three), checkout(three)]);
    expect(results[0]).toMatch(/https:\/\/example.invalid/);
    expect(results[1]).toBe(results[0]);
    expect(await db.purchase.count({ where: { userId } })).toBe(1);
    const account = await fulfill(three);
    expect(account?.validUntil).toBeNull();
    expect((await fulfill(three))?.entries).toHaveLength(1);
    expect(await checkout(unlimited)).toContain('trial-ineligible');
    expect(await book((await occurrence(0, true)).id)).toContain('result=access');
    expect(await book((await occurrence(0)).id)).toContain('result=confirmed');
    const updated = await db.creditAccount.findUnique({ where: { id: account!.id } });
    expect(updated).toMatchObject(introWindow(firstDate));
    expect(await book((await occurrence(-1)).id)).toContain('result=access');
    expect(await book((await occurrence(14)).id)).toContain('result=access');
    expect(await book((await occurrence(1)).id)).toContain('result=confirmed');
    expect(await book((await occurrence(13)).id)).toContain('result=confirmed');
    expect(await book((await occurrence(12)).id)).toContain('result=access');
    expect(await db.membership.count({ where: { userId } })).toBe(0);
  });
  it('recognizes another email for the same name and cell without blocking other household members', async () => {
    const phone = '202' + Math.floor(1000000 + Math.random() * 9000000);
    const name = 'Same Member ' + randomUUID();
    await db.user.update({ where: { id: userId }, data: { name, memberProfile: { create: { phone } } } });
    expect(await checkout(three)).toContain('example.invalid');
    const second = await db.user.create({ data: { name: name.toUpperCase(), email: randomUUID() + '@example.invalid', status: 'ACTIVE', memberProfile: { create: { phone: '+1' + phone } } } });
    await db.waiverAcceptance.create({ data: { userId: second.id, waiverVersionId: waiverId, signedDate: new Date() } });
    f.auth.mockResolvedValue(second);
    expect(await checkout(unlimited)).toContain('trial-ineligible');
    await fulfill(three);
    expect(await checkout(unlimited)).toContain('trial-ineligible');
    await db.user.update({ where: { id: second.id }, data: { name: 'Relative ' + randomUUID() } });
    expect(await checkout(unlimited)).toContain('example.invalid');
  });
  it('switches an open checkout and resets only a last timely pre-start cancellation', async () => {
    expect(await checkout(three)).toContain('example.invalid');
    expect(await checkout(unlimited)).toContain('example.invalid');
    const account = await fulfill(unlimited);
    expect(account).toMatchObject({ isUnlimited: true, validUntil: null });
    const first = await occurrence(2);
    expect(await book(first.id)).toContain('result=confirmed');
    const booking = await db.booking.findUniqueOrThrow({ where: { occurrenceId_userId: { userId, occurrenceId: first.id } } });
    await cancelBookingAction(form('bookingId', booking.id)).catch(e => expect(String(e)).toContain('redirect'));
    expect(await db.creditAccount.findUnique({ where: { id: account!.id } })).toMatchObject({ validUntil: null });
    expect(await book((await occurrence(20)).id)).toContain('result=confirmed');
    expect(await book((await occurrence(32)).id)).toContain('result=confirmed');
    expect(await book((await occurrence(34)).id)).toContain('result=access');
  });
  it('refunds a checkout which settled after the customer ceased to be eligible', async () => {
    expect(await checkout(three)).toContain('example.invalid');
    await db.sombleClientProfile.create({ data: { userId, sourceStatus: 'active', sourceJoinedAt: new Date(), totalWorkouts: 1, sourceFile: 'test' } });
    expect(await fulfill(three)).toBeNull();
    const purchase = await db.purchase.findFirstOrThrow({ where: { userId } });
    const charge = { id: 'ch_' + purchase.id, paid: true, captured: true, amount_captured: 3900, amount_refunded: 0, currency: 'usd' };
    const provider = { paymentIntents: { retrieve: vi.fn(async () => ({ id: 'pi_' + purchase.id, status: 'succeeded', metadata: { purchaseId: purchase.id }, latest_charge: charge })) },
      refunds: { list: vi.fn(async () => ({ data: [], has_more: false })), create: f.refund } } as unknown as Stripe;
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'aaaaaaaaaaaaaaaaaaaaaaaa');
    vi.stubEnv('RHYZE_FINANCIAL_SOURCE_SHA', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    await db.$executeRaw`UPDATE "FinancialRelease" SET "enabledDeployId"=null, "sourceSha"=null, "evidenceHash"=null, "activatedAt"=null WHERE id='rhyze'`;
    expect(await reconcileIntroPaymentReturns(db, provider)).toMatchObject({ completed: 0 });
    expect(f.refund).not.toHaveBeenCalled();
    expect(await fulfill(three)).toBeNull();
    await db.$executeRaw`UPDATE "FinancialRelease" SET "enabledDeployId"='aaaaaaaaaaaaaaaaaaaaaaaa', "sourceSha"='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', "evidenceHash"=repeat('e',64), "activatedAt"=now(), "activatedBy"='disposable-fixture' WHERE id='rhyze'`;
    f.refund.mockResolvedValue({ id: 're_test', status: 'succeeded', amount: 3900, currency: 'usd', charge: charge.id });
    expect(await reconcileIntroPaymentReturns(db, provider)).toMatchObject({ completed: 1 });
    expect(await reconcileIntroPaymentReturns(db, provider)).toMatchObject({ completed: 0 });
    expect(f.refund).toHaveBeenCalledOnce();
    vi.unstubAllEnvs();
    expect(await checkout(unlimited)).toContain('trial-ineligible');
  });
});
