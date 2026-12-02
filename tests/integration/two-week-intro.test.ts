import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import { approveFinancialOperation, type FinancialProvider, type ReviewRow } from '@/lib/payments/refund-review';
import type { BoundReceipt } from '@/lib/payments/refund-review-policy';
import { linkStripePaymentRecordToMember } from '@/lib/admin/stripe-payment-linking';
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
    // Exercise checkout in its post-cutover state on the isolated database.
    const active = await db.product.updateMany({ where: { id: { in: [three, unlimited] } }, data: { isActive: true } });
    expect(active.count).toBe(2);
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
  async function approveReturn(purchaseId: string) {
    const payment = await db.paymentRecord.findFirstOrThrow({ where: { purchaseId } });
    const reviews = await db.$queryRaw<ReviewRow[]>`SELECT * FROM "FinancialReview" WHERE "paymentRecordId"=${payment.id}`;
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ requesterId: null, resolvedAt: null });
    expect(reviews[0].reason).toContain('No intro access');
    const owner = await db.user.upsert({ where: { email: 'vanessa@rhyzefit.com' }, update: {},
      create: { email: 'vanessa@rhyzefit.com', role: 'OWNER' } });
    let receipt: BoundReceipt | null = null;
    const provider: FinancialProvider = {
      inspect: async () => ({ paymentIntentId: payment.stripePaymentIntentId!, chargeId: 'ch_' + purchaseId,
        customerId: 'customer', cardId: 'card', accountId: 'account', livemode: false, bookingId: null,
        userId, originalAmountCents: payment.amountCents, refundedBeforeCents: 0, amountCents: payment.amountCents,
        currency: payment.currency, evidence: 'Fixture receipt' }),
      submit: vi.fn(async (op, beforeSubmission) => {
        await beforeSubmission();
        receipt = { id: 're_' + op.id, operationId: op.id, paymentIntentId: op.payload.paymentIntentId,
          chargeId: op.payload.chargeId, amountCents: payment.amountCents, currency: payment.currency, status: 'succeeded' };
        return receipt.id;
      }),
      receipt: async () => receipt,
    };
    const input = { actorId: userId, kind: 'REFUND' as const, paymentRecordId: payment.id, reviewId: reviews[0].id,
      reviewVersion: reviews[0].version, expectedAmountCents: payment.amountCents, reason: 'Approve the unfulfilled intro return' };
    await expect(approveFinancialOperation(db, provider, input)).rejects.toThrow('Only active owners');
    expect(provider.submit).not.toHaveBeenCalled();
    const approved = await approveFinancialOperation(db, provider, { ...input, actorId: owner.id });
    expect(approved.state).toBe('SUCCEEDED');
    await approveFinancialOperation(db, provider, { ...input, actorId: owner.id });
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(await db.purchase.findUnique({ where: { id: purchaseId } })).toMatchObject({ status: 'REFUNDED', refundedAmountCents: payment.amountCents });
    expect(vi.mocked((await import('@/lib/notifications/email-queue')).queueEmail)).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ dedupeKey: 'financial-refund-confirmed:' + approved.id }));
  }
  async function paidFlyer(daysAgo: number) {
    const paidAt = new Date(Date.now() - daysAgo * 86400000);
    const product = await db.product.create({ data: {
      slug: randomUUID(), name: 'Intro Offer 7-Days', kind: 'INTRO_TRIAL', trialDays: 7,
      description: '', priceCents: 700, isPublic: false, eligibleCategoryIds: [],
    } });
    const purchase = await db.purchase.create({ data: {
      userId, productId: product.id, amountCents: 700, paidAt, status: 'PAID',
      stripePaymentIntentId: 'pi_' + randomUUID(),
    } });
    await db.membership.create({ data: {
      userId, productId: product.id, purchaseId: purchase.id, status: 'EXPIRED', currentPeriodStart: paidAt,
    } });
  }
  it('lets a former $7-only client buy one replacement intro after 30 days away', async () => {
    await paidFlyer(45);
    await db.booking.create({ data: { userId, occurrenceId: (await occurrence(-65)).id, status: 'ATTENDED' } });
    expect(await checkout(unlimited)).toContain('example.invalid');
    expect(await fulfill(unlimited)).toMatchObject({ isUnlimited: true });
    expect(await checkout(three)).toContain('trial-ineligible');
  });
  it('recognizes the named historical $7 trial and disqualifies a paid studio plan acquired during checkout', async () => {
    const imported = (contentType: string, amountCents: number) => db.sombleTransaction.create({ data: {
      userId, contentType, amountCents, transferredAt: new Date(Date.now() - 40 * 86400000),
      transferId: randomUUID(), paymentId: randomUUID(), supporterName: 'Fixture', sourceFile: 'history-test',
    } });
    await imported('Intro Offer 7-Days', 700);
    expect(await checkout(three)).toContain('example.invalid');
    await imported('Classpack', 8000);
    expect(await fulfill(three)).toBeNull();
    expect(await checkout(unlimited)).toContain('trial-ineligible');
  });
  it('blocks recent visits and other paid plans, even when an old $7 purchase exists', async () => {
    await paidFlyer(45);
    await db.booking.create({ data: { userId, occurrenceId: (await occurrence(-40)).id, status: 'ATTENDED' } });
    expect(await checkout(three)).toContain('trial-ineligible');
    await db.booking.updateMany({ where: { userId }, data: { status: 'NO_SHOW' } });
    const pack = await db.product.create({ data: {
      kind: 'CLASS_PACK', slug: randomUUID(), name: 'Regular class pack', priceCents: 8000, description: '', eligibleCategoryIds: [],
    } });
    await db.purchase.create({ data: { userId, productId: pack.id, amountCents: 8000, paidAt: new Date(), status: 'PAID' } });
    expect(await checkout(three)).toContain('trial-ineligible');
  });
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
  it('allows a new client to buy an intro after a closed flyer payment was returned without access', async () => {
    const flyer = await db.product.create({ data: {
      slug: randomUUID(), name: 'Seven-day flyer', description: '', kind: 'INTRO_TRIAL',
      priceCents: 700, trialDays: 7, isPublic: false, availabilityEnd: new Date(Date.now() - 60000),
      eligibleCategoryIds: [],
    } });
    const purchase = await db.purchase.create({ data: {
      productId: flyer.id, userId, amountCents: 650, stripeCheckoutSessionId: 'cs_' + randomUUID(),
    } });
    expect(await fulfill(flyer.id)).toBeNull();
    expect(await db.auditLog.findUnique({ where: { id: 'intro-return:' + purchase.id } })).toMatchObject({
      after: { reason: 'flyer_sales_closed' },
    });
    expect(await checkout(three)).toContain('trial-ineligible');
    const payment = await db.paymentRecord.findFirstOrThrow({ where: { purchaseId: purchase.id } });
    expect(await db.inAppNotification.findUnique({ where: { dedupeKey: 'intro-no-access:' + purchase.id } }))
      .toMatchObject({ userId, link: '/member/billing' });
    const memberEmail = (await db.user.findUniqueOrThrow({ where: { id: userId } })).email;
    await db.paymentRecord.update({ where: { id: payment.id }, data: { purchaseId: null } });
    expect(await db.$transaction(tx => linkStripePaymentRecordToMember(tx, {
      paymentRecordId: payment.id, memberEmail, actorId: userId, grantIntroTrial: true,
    }))).toMatchObject({ ok: false, reason: 'intro-trial-already-granted' });
    await db.paymentRecord.update({ where: { id: payment.id }, data: { purchaseId: purchase.id } });
    await approveReturn(purchase.id);
    // The same verified refund on an ordinary sale does not erase purchase history.
    const denial = await db.auditLog.delete({ where: { id: 'intro-return:' + purchase.id } });
    expect(await checkout(three)).toContain('trial-ineligible');
    await db.auditLog.create({ data: { id: denial.id, entityType: 'Purchase', entityId: purchase.id, action: denial.action } });
    expect(await checkout(three)).toContain('example.invalid');
    expect((await fulfill(three))?.entries).toMatchObject([{ type: 'GRANT', quantity: 3 }]);
    expect(await checkout(unlimited)).toContain('trial-ineligible');
  });
  it('preserves the original settlement of a different historical intro product', async () => {
    const other = await db.product.create({ data: {
      slug: randomUUID(), name: 'Archive intro', kind: 'INTRO_TRIAL', trialDays: 14, description: '',
      priceCents: 4900, isPublic: false, availabilityEnd: new Date(Date.now() - 60000), eligibleCategoryIds: [],
    } });
    const purchase = await db.purchase.create({ data: {
      userId, productId: other.id, amountCents: 4900, stripeCheckoutSessionId: 'cs_' + randomUUID(),
    } });
    await fulfill(other.id);
    expect(await db.membership.findUnique({ where: { purchaseId: purchase.id } })).toMatchObject({ productId: other.id });
    expect(await db.auditLog.findUnique({ where: { id: 'intro-return:' + purchase.id } })).toBeNull();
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
  it('records a closed zero-dollar flyer without a cash review or a class, even on replay', async () => {
    const product = await db.product.create({ data: {
      slug: randomUUID(), name: 'Seven-day flyer', description: '', kind: 'INTRO_TRIAL', trialDays: 7,
      priceCents: 700, isPublic: false, availabilityEnd: new Date(Date.now() - 60000), eligibleCategoryIds: [],
    } });
    const purchase = await db.purchase.create({ data: { productId: product.id, userId, amountCents: 0, stripeCheckoutSessionId: 'cs_' + randomUUID() } });
    const event = { id: 'evt_' + randomUUID(), livemode: false, type: 'checkout.session.completed', created: Math.floor(Date.now()/1000),
      data: { object: { id: purchase.stripeCheckoutSessionId, mode: 'payment', status: 'complete', payment_status: 'no_payment_required',
        amount_total: 0, currency: 'usd', metadata: { purchaseId: purchase.id } } } } as unknown as Stripe.Event;
    const invalid = { ...event, id: 'evt_' + randomUUID(), data: { object: { ...event.data.object,
      payment_status: 'paid', payment_intent: 'pi_' + randomUUID() } } } as Stripe.Event;
    await expect(db.$transaction(tx => processStripeEvent(tx, invalid))).rejects.toThrow('matching');
    for (const id of [event.id, 'evt_' + randomUUID()]) await db.$transaction(tx => processStripeEvent(tx, { ...event, id }));
    expect(await db.purchase.findUnique({ where: { id: purchase.id } })).toMatchObject({ paidAt: null, status: 'FAILED' });
    expect(await db.auditLog.findUnique({ where: { id: 'intro-return:' + purchase.id } })).toMatchObject({ action: 'purchase.intro-no-charge' });
    expect(await db.paymentRecord.count({ where: { purchaseId: purchase.id } })).toBe(0);
    expect(await db.membership.count({ where: { purchaseId: purchase.id } })).toBe(0);
    expect(await db.creditAccount.count({ where: { sourcePurchaseId: purchase.id } })).toBe(0);
    expect(await checkout(three)).toContain('example.invalid');
  });
  it('does not take ownership of another receipt for an unfulfilled purchase', async () => {
    expect(await checkout(three)).toContain('example.invalid');
    await db.sombleClientProfile.create({ data: { userId, sourceStatus: 'active', sourceJoinedAt: new Date(), totalWorkouts: 1, sourceFile: 'test' } });
    const purchase = await db.purchase.findFirstOrThrow({ where: { userId } });
    const other = await db.user.create({ data: { email: randomUUID() + '@example.invalid' } });
    const unrelated = await db.paymentRecord.create({ data: { userId: other.id, kind: 'PRODUCT_PURCHASE',
      status: 'SUCCEEDED', amountCents: 3900, stripeEventId: randomUUID(), stripePaymentIntentId: 'pi_' + purchase.id } });
    await expect(fulfill(three)).rejects.toThrow('conflicting original payment');
    expect(await db.paymentRecord.findUnique({ where: { id: unrelated.id } })).toMatchObject({ userId: other.id, purchaseId: null });
    expect(await db.auditLog.findUnique({ where: { id: 'intro-return:' + purchase.id } })).toBeNull();
  });
  it('does not grant an intro or reopen a partially refunded receipt when settlement is replayed', async () => {
    expect(await checkout(three)).toContain('example.invalid');
    await db.sombleClientProfile.create({ data: { userId, sourceStatus: 'active', sourceJoinedAt: new Date(), totalWorkouts: 1, sourceFile: 'test' } });
    expect(await fulfill(three)).toBeNull();
    const purchase = await db.purchase.findFirstOrThrow({ where: { userId } });
    await db.paymentRecord.updateMany({ where: { purchaseId: purchase.id }, data: { status: 'PARTIALLY_REFUNDED', refundedAmountCents: 100 } });
    await db.sombleClientProfile.delete({ where: { userId } });
    expect(await fulfill(three)).toBeNull();
    expect(await checkout(unlimited)).toContain('trial-ineligible');
    expect(await db.paymentRecord.findFirst({ where: { purchaseId: purchase.id } }))
      .toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountCents: 100 });
  });
  it('queues just one owner review when competing settlement deliveries cannot grant the intro', async () => {
    expect(await checkout(three)).toContain('example.invalid');
    await db.sombleClientProfile.create({ data: { userId, sourceStatus: 'active', sourceJoinedAt: new Date(), totalWorkouts: 1, sourceFile: 'test' } });
    const results = await Promise.all([fulfill(three), fulfill(three)]);
    expect(results).toEqual([null, null]);
    const purchase = await db.purchase.findFirstOrThrow({ where: { userId } });
    expect(f.refund).not.toHaveBeenCalled();
    await approveReturn(purchase.id);
    expect(await checkout(unlimited)).toContain('trial-ineligible');
  });
});
