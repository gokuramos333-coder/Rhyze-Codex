import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest';
import { refundTestDatabase } from '@/scripts/release/refund-test-database';
const config = refundTestDatabase(process.env);
const db = new PrismaClient({ datasourceUrl: config.url });
const h = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn(), owner: vi.fn() }));
vi.mock('@/lib/db/prisma', () => ({
  get prisma() {
    return db;
  },
}));
vi.mock('@/lib/auth/session', () => ({ requireApprovedOwner: h.owner, requireArea: h.owner }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Error('REDIRECT:' + url);
  },
}));
vi.mock('@/lib/notifications/email-queue', () => ({ queueEmail: vi.fn() }));
vi.mock('@/lib/storage/object-storage', () => ({ deleteObject: vi.fn(), putPublicImage: vi.fn() }));
// Provider and authentication doubles ONLY. Native transactions, actual action and processor.
vi.mock('@/lib/payments/stripe', async () => {
  const { default: Stripe } = await import('stripe');
  const sdk = new Stripe('sk_test_fictional_local_only');
  return {
    stripeIsConfigured: () => true,
    stripeAccountMode: () => 'test',
    getStripe: () => ({
      webhooks: sdk.webhooks,
      accounts: { retrieve: async () => ({ id: 'acct_fictional' }) },
      paymentIntents: { retrieve: async (id: string) => ({ id, livemode: false, latest_charge: null }) },
      checkout: { sessions: { create: h.create, retrieve: h.retrieve } },
    }),
  };
});
import Stripe from 'stripe';
import { POST } from '@/app/api/stripe/webhook/route';
import {
  createAdminPackLinkAction,
  startAdminMembershipCheckoutAction,
} from '@/app/(studio)/admin/members/[userId]/actions';
import { processStripeEvent } from '@/lib/payments/webhook-processor';
const productId = 'product-eight-class-pack-2026';
let userId: string;
const sessions = new Map<string, any>();
beforeAll(async () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_fictional_local_only');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_fictional_local_only');
  const [identity] = await db.$queryRaw<
    any[]
  >`SELECT current_database() AS database,current_setting('data_directory') AS directory,current_setting('port') AS port,current_user AS username,inet_server_addr()::text AS address`;
  expect(identity).toEqual({
    database: 'refund_review_test',
    directory: config.identity.dir,
    port: String(config.identity.port),
    username: 'refund_test',
    address: null,
  });
  const owner = await db.user.create({
    data: { email: 'fictional-owner@example.test', role: 'OWNER', status: 'ACTIVE' },
  });
  h.owner.mockResolvedValue(owner);
  await db.product.create({
    data: {
      id: productId,
      slug: 'fictional-eight-pack',
      name: '8-Class Pack',
      description: 'Fictional fixture',
      kind: 'CLASS_PACK',
      billingInterval: 'ONE_TIME',
      priceCents: 17900,
      includedCredits: 8,
      isUnlimited: false,
      isActive: true,
      isPublic: true,
      eligibleCategoryIds: [],
      stripePriceId: 'price_stale_recurring',
    },
  });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.$disconnect();
});
function request(e: any, signature?: string) {
  const body = JSON.stringify(e);
  const header =
    signature ??
    Stripe.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_fictional_local_only' });
  return new Request('http://localhost/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': header },
    body,
  });
}
it('actual signed HTTP handler rejects invalid signature before retaining evidence', async () => {
  await invoke(offer);
  const p = await purchase();
  const e = event(p);
  expect((await POST(request(e, 'invalid'))).status).toBe(400);
  expect(await db.stripeEvent.findUnique({ where: { id: e.id } })).toBeNull();
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
});
it('actual signed HTTP handler processes concurrent duplicate and distinct deliveries exactly once', async () => {
  await invoke(offer);
  const p = await purchase();
  const e = event(p);
  const responses = await Promise.all([POST(request(e)), POST(request(e)), POST(request(event(p)))]);
  expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
  expect((await db.stripeEvent.findUniqueOrThrow({ where: { id: e.id } })).processedAt).not.toBeNull();
  const account = await db.creditAccount.findUniqueOrThrow({
    where: { sourcePurchaseId: p.id },
    include: { entries: true },
  });
  expect(account.entries.map((x) => [x.type, x.quantity])).toEqual([['GRANT', 8]]);
  expect(await db.paymentRecord.count({ where: { purchaseId: p.id } })).toBe(1);
  expect(await (await POST(request(e))).json()).toEqual({ received: true, duplicate: true });
});
it('signed wrong amount retains failed event without credits and valid retry settles', async () => {
  await invoke(offer);
  const p = await purchase();
  const bad = event(p, { amount_total: 1 });
  expect((await POST(request(bad))).status).toBe(500);
  const receipt = await db.stripeEvent.findUniqueOrThrow({ where: { id: bad.id } });
  expect(receipt.processedAt).toBeNull();
  expect(receipt.error).toContain('saved one-time quote');
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
  expect((await POST(request(event(p)))).status).toBe(200);
});
it('settlement blocked behind a real purchase lock cannot undo a refund winner', async () => {
  await invoke(offer);
  const p = await purchase();
  await paid(p);
  let release!: () => void;
  let locked!: () => void;
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  const ready = new Promise<void>((r) => {
    locked = r;
  });
  const winner = db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id=${p.id} FOR UPDATE`;
      locked();
      await barrier;
      await tx.purchase.update({
        where: { id: p.id },
        data: { status: 'REFUNDED', refundedAmountCents: p.amountCents },
      });
    },
    { timeout: 15000 },
  );
  await ready;
  const delivery = POST(request(event(p)));
  let observed = false;
  try {
    for (let i = 0; i < 100; i++) {
      const rows = await db.$queryRaw<
        any[]
      >`SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%Purchase%'`;
      if (rows.length) {
        observed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    release();
  }
  await winner;
  const response = await delivery;
  expect(observed).toBe(true);
  expect(response.status).toBe(200);
  expect((await purchase()).status).toBe('REFUNDED');
  const account = await db.creditAccount.findUniqueOrThrow({
    where: { sourcePurchaseId: p.id },
    include: { entries: true },
  });
  expect(account.entries.map((x) => [x.type, x.quantity])).toEqual([['GRANT', 8]]);
});
beforeEach(async () => {
  userId = (await db.user.create({ data: { email: randomUUID() + '@example.test', status: 'ACTIVE' } }))
    .id;
  sessions.clear();
  h.create.mockReset();
  h.retrieve.mockReset();
  h.create.mockImplementation(async (p: any) => {
    const s = {
      ...p,
      id: 'cs_' + p.client_reference_id,
      url: 'https://checkout.stripe.com/fictional',
      status: 'open',
      payment_status: 'unpaid',
      amount_total: p.line_items[0].price_data.unit_amount,
      currency: 'usd',
      subscription: null,
      customer: null,
    };
    sessions.set(s.id, s);
    return s;
  });
  h.retrieve.mockImplementation(async (id: string) => sessions.get(id));
});
async function invoke(extra: Record<string, string> = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({ userId, productId, ...extra })) f.set(k, v);
  try {
    await startAdminMembershipCheckoutAction(f);
  } catch (e) {
    return String(e);
  }
  return 'returned';
}
const offer = {
  packDiscountType: 'percent',
  packDiscountValue: '20',
  discountReason: 'Fictional offer',
};
async function purchase() {
  return db.purchase.findFirstOrThrow({ where: { userId } });
}
function event(p: any, extra: Record<string, unknown> = {}) {
  return {
    id: 'evt_' + randomUUID(),
    type: 'checkout.session.completed',
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    data: {
      object: {
        ...sessions.get(p.stripeCheckoutSessionId),
        payment_status: 'paid',
        status: 'complete',
        payment_intent: 'pi_' + p.id,
        ...extra,
      },
    },
  } as any;
}
async function paid(p: any, extra: Record<string, unknown> = {}) {
  return db.$transaction((tx) => processStripeEvent(tx, event(p, extra)), { timeout: 15000 });
}
it('actual action persists discounted quote; no credits until paid; concurrent callback replay grants exactly eight once', async () => {
  expect(await invoke(offer)).toContain('REDIRECT:https://checkout.stripe.com/');
  const p = await purchase();
  expect(p.amountCents).toBe(14320);
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
  await Promise.all([paid(p), paid(p)]);
  const account = await db.creditAccount.findUniqueOrThrow({
    where: { sourcePurchaseId: p.id },
    include: { entries: true },
  });
  expect(account.entries.map((e) => [e.type, e.quantity])).toEqual([['GRANT', 8]]);
  expect(await db.membership.count({ where: { userId } })).toBe(0);
  expect(await db.paymentRecord.count({ where: { purchaseId: p.id } })).toBe(1);
  const before = await db.purchase.findUnique({ where: { id: p.id } });
  await paid(p);
  expect(await db.purchase.findUnique({ where: { id: p.id } })).toEqual(before);
  expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).priceCents).toBe(17900);
});
it.each([
  { amount_total: 1 },
  { currency: 'eur' },
  { mode: 'subscription' },
  { client_reference_id: 'wrong' },
  { metadata: { purchaseId: 'placeholder', userId: 'wrong', productId } },
])('rejects mismatched provider payment %j', async (bad) => {
  await invoke(offer);
  const p = await purchase();
  if (bad.metadata) bad = { metadata: { ...bad.metadata, purchaseId: p.id } } as typeof bad;
  await expect(paid(p, bad)).rejects.toThrow();
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
  expect((await purchase()).status).toBe('PENDING');
});
it('serializes competing attempts and keeps unknown results reserved with no retry', async () => {
  h.create.mockRejectedValue(Error('unknown provider result'));
  await Promise.all([invoke(offer), invoke(offer)]);
  expect(await db.purchase.count({ where: { userId } })).toBe(1);
  expect(h.create).toHaveBeenCalledTimes(1);
  await invoke(offer);
  expect(h.create).toHaveBeenCalledTimes(1);
  expect((await purchase()).status).toBe('PENDING');
});
it.each([
  'intent',
  'session',
  'user',
  'purchase',
  'amount',
  'currency',
  'subscription',
  'event-only',
  'split',
])('rejects conflicting existing payment %s without rewriting evidence', async (conflict) => {
  await invoke(offer);
  const p = await purchase();
  const e = event(p);
  const other = await db.user.create({
    data: { email: randomUUID() + '@example.test', status: 'ACTIVE' },
  });
  const otherPurchase = await db.purchase.create({
    data: { userId: other.id, productId, amountCents: p.amountCents, status: 'PENDING' },
  });
  const data: any = {
    userId,
    purchaseId: p.id,
    kind: 'PRODUCT_PURCHASE',
    status: 'SUCCEEDED',
    amountCents: p.amountCents,
    currency: 'usd',
    stripeEventId: 'evt_prior_' + randomUUID(),
    stripePaymentIntentId: 'pi_' + p.id,
    stripeCheckoutSessionId: p.stripeCheckoutSessionId,
  };
  if (conflict === 'intent') data.stripePaymentIntentId = 'pi_wrong_' + randomUUID();
  if (conflict === 'session') data.stripeCheckoutSessionId = 'cs_wrong_' + randomUUID();
  if (conflict === 'user') data.userId = other.id;
  if (conflict === 'purchase') data.purchaseId = otherPurchase.id;
  if (conflict === 'amount') data.amountCents = 1;
  if (conflict === 'currency') data.currency = 'eur';
  if (conflict === 'subscription') data.stripeSubscriptionId = 'sub_wrong';
  if (conflict === 'event-only') {
    data.stripeEventId = e.id;
    data.stripePaymentIntentId = 'pi_wrong_' + randomUUID();
    data.stripeCheckoutSessionId = 'cs_wrong_' + randomUUID();
    data.purchaseId = otherPurchase.id;
  }
  if (conflict === 'split') {
    data.stripeCheckoutSessionId = null;
    await db.paymentRecord.create({
      data: {
        ...data,
        stripeEventId: 'evt_second_' + randomUUID(),
        stripePaymentIntentId: null,
        stripeCheckoutSessionId: p.stripeCheckoutSessionId,
      },
    });
  }
  await db.paymentRecord.create({ data });
  const before = await db.paymentRecord.findMany({ orderBy: { id: 'asc' } });
  expect((await POST(request(e))).status).toBe(500);
  expect(await db.paymentRecord.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
  expect((await purchase()).status).toBe('PENDING');
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
});
it('dollar-off signed settlement preserves an existing recurring membership byte-for-byte', async () => {
  const recurring = await db.product.create({
    data: {
      slug: randomUUID(),
      name: 'Fictional VIP',
      description: 'fixture',
      kind: 'VIP',
      billingInterval: 'MONTHLY',
      priceCents: 14900,
      eligibleCategoryIds: [],
    },
  });
  const prior = await db.purchase.create({
    data: { userId, productId: recurring.id, amountCents: 14900, status: 'PAID', paidAt: new Date() },
  });
  const membership = await db.membership.create({
    data: {
      userId,
      productId: recurring.id,
      purchaseId: prior.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
    },
  });
  await invoke({
    packDiscountType: 'amount',
    packDiscountValue: '29',
    discountReason: 'Fictional offer',
  });
  const p = await db.purchase.findFirstOrThrow({ where: { userId, productId } });
  expect(p.amountCents).toBe(15000);
  expect((await POST(request(event(p)))).status).toBe(200);
  expect(await db.membership.findMany({ where: { userId } })).toEqual([membership]);
  expect(await db.purchase.findUnique({ where: { id: prior.id } })).toEqual(prior);
  expect(
    (
      await db.creditAccount.findUniqueOrThrow({
        where: { sourcePurchaseId: p.id },
        include: { entries: true },
      })
    ).entries.map((x) => x.quantity),
  ).toEqual([8]);
});
it('resumes same exact open checkout but rejects changed offer or provider identity', async () => {
  await invoke(offer);
  expect(await invoke(offer)).toContain('REDIRECT:https://checkout.stripe.com/');
  expect(h.create).toHaveBeenCalledTimes(1);
  expect(await invoke({ ...offer, packDiscountValue: '10' })).toContain('checkout-error');
  const p = await purchase();
  sessions.get(p.stripeCheckoutSessionId!).metadata.userId = 'wrong';
  expect(await invoke(offer)).toContain('checkout-error');
  expect(h.create).toHaveBeenCalledTimes(1);
});
it.each(['intent', 'user', 'amount', 'currency', 'purchase', 'event'] as const)(
  'rejects conflicting retained payment %s without rewriting history',
  async (conflict) => {
    await invoke(offer);
    const p = await purchase();
    const e = event(p);
    const other = await db.user.create({ data: { email: randomUUID() + '@example.test' } });
    const otherPurchase = await db.purchase.create({
      data: { userId: other.id, productId, amountCents: p.amountCents },
    });
    const record = await db.paymentRecord.create({
      data: {
        userId: conflict === 'user' ? other.id : userId,
        purchaseId: conflict === 'purchase' ? otherPurchase.id : p.id,
        kind: 'PRODUCT_PURCHASE',
        status: 'SUCCEEDED',
        amountCents: conflict === 'amount' ? 1 : p.amountCents,
        currency: conflict === 'currency' ? 'eur' : 'usd',
        stripeEventId: conflict === 'event' ? e.id : 'evt_prior_' + randomUUID(),
        stripeCheckoutSessionId:
          conflict === 'event' ? 'cs_other_' + randomUUID() : p.stripeCheckoutSessionId,
        stripePaymentIntentId:
          conflict === 'intent' || conflict === 'event' ? 'pi_other_' + randomUUID() : 'pi_' + p.id,
        occurredAt: new Date(),
      },
    });
    await expect(db.$transaction((tx) => processStripeEvent(tx, e))).rejects.toThrow('retained payment');
    expect(await db.paymentRecord.findUnique({ where: { id: record.id } })).toEqual(record);
    expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
    expect((await purchase()).status).toBe('PENDING');
  },
);
it('deterministic retention insertion conflict preserves original signed payload', async () => {
  await invoke(offer);
  const p = await purchase();
  const e = event(p);
  const payload = { ...e, fixtureMarker: 'original-retained-by-competing-delivery' };
  await db.stripeEvent.create({ data: { id: e.id, type: e.type, payload } });
  const { Prisma } = await import('@prisma/client');
  const spy = vi
    .spyOn(db.stripeEvent, 'upsert')
    .mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('fixture competing insert', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
  try {
    expect((await POST(request(e))).status).toBe(200);
  } finally {
    spy.mockRestore();
  }
  expect((await db.stripeEvent.findUniqueOrThrow({ where: { id: e.id } })).payload).toEqual(payload);
});
it('dollar discount settles exactly eight credits', async () => {
  await invoke({
    packDiscountType: 'amount',
    packDiscountValue: '29',
    discountReason: 'Fictional exact dollar offer',
  });
  const p = await purchase();
  expect(p.amountCents).toBe(15000);
  expect((await POST(request(event(p)))).status).toBe(200);
  const a = await db.creditAccount.findUniqueOrThrow({
    where: { sourcePurchaseId: p.id },
    include: { entries: true },
  });
  expect(a.entries.map((x) => x.quantity)).toEqual([8]);
});
it('supports pack purchase alongside existing recurring membership', async () => {
  const recurring = await db.product.create({
    data: {
      slug: randomUUID(),
      name: 'Fictional VIP',
      description: 'fixture',
      kind: 'VIP',
      billingInterval: 'MONTHLY',
      priceCents: 14900,
      eligibleCategoryIds: [],
    },
  });
  const prior = await db.purchase.create({
    data: { userId, productId: recurring.id, amountCents: 14900, status: 'PAID', paidAt: new Date() },
  });
  await db.membership.create({
    data: {
      userId,
      productId: recurring.id,
      purchaseId: prior.id,
      status: 'ACTIVE',
      currentPeriodStart: new Date(),
    },
  });
  expect(await invoke()).toContain('REDIRECT:https://checkout.stripe.com/');
  expect(h.create.mock.calls[0][0].mode).toBe('payment');
  const before = await db.membership.findMany({ where: { userId } });
  const pack = await db.purchase.findFirstOrThrow({ where: { userId, productId } });
  await paid(pack);
  expect(await db.membership.findMany({ where: { userId } })).toEqual(before);
  expect(await db.purchase.findUnique({ where: { id: prior.id } })).toEqual(prior);
});
function linkForm() {
  const data = new FormData();
  for (const [key, value] of Object.entries({ userId, productId, ...offer })) data.set(key, value);
  return data;
}
it('returns a durable personal link without disturbing the separate pending membership', async () => {
  const product = await db.product.create({
    data: {
      slug: randomUUID(),
      name: 'Monthly',
      description: 'fixture',
      kind: 'LIMITED_MEMBERSHIP',
      billingInterval: 'MONTHLY',
      priceCents: 9200,
      eligibleCategoryIds: [],
    },
  });
  const prior = await db.purchase.create({
    data: {
      userId,
      productId: product.id,
      status: 'PENDING',
      amountCents: 9200,
      policyAcceptance: { source: 'ADMIN_CHECKOUT' },
    },
  });
  const first = await createAdminPackLinkAction(linkForm());
  expect(first).toEqual({ url: 'https://checkout.stripe.com/fictional' });
  expect(await createAdminPackLinkAction(linkForm())).toEqual(first);
  expect(h.create).toHaveBeenCalledTimes(1);
  expect(h.create.mock.calls[0][0].success_url).toContain('/member/membership?result=success');
  expect(h.create.mock.calls[0][0].cancel_url).toContain('/member/membership?result=cancelled');
  expect(await db.purchase.findUnique({ where: { id: prior.id } })).toEqual(prior);
  expect(await db.creditAccount.count({ where: { userId } })).toBe(0);
});
it('refuses the link when the new session amount is wrong or the session host changes', async () => {
  h.retrieve.mockImplementationOnce(async (id: string) => ({
    ...sessions.get(id),
    amount_total: 17900,
  }));
  expect(await createAdminPackLinkAction(linkForm())).toHaveProperty('error');
  h.retrieve.mockImplementationOnce(async (id: string) => ({
    ...sessions.get(id),
    url: 'https://checkout.stripe.com.example.test/',
  }));
  expect(await createAdminPackLinkAction(linkForm())).toHaveProperty('error');
  expect(h.create).toHaveBeenCalledTimes(1);
});
it('rejects unauthorized link creation before starting a purchase', async () => {
  h.owner.mockRejectedValueOnce(Error('Owner required'));
  await expect(createAdminPackLinkAction(linkForm())).rejects.toThrow('Owner required');
  expect(h.create).not.toHaveBeenCalled();
});
