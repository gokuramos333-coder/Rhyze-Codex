import {
  beforeAll,
  afterAll,
  afterEach,
  beforeEach,
  it,
  expect,
  vi,
} from 'vitest';
import { PrismaClient, type Product } from '@prisma/client';
import type Stripe from 'stripe';
import { randomUUID } from 'node:crypto';
import {
  discountDatabaseDeclaration,
  assertDiscountDatabaseIdentity,
} from '@/scripts/release/disposable-discount-database';
import {
  januaryIntro,
  januaryOffer,
} from '@/lib/domain/discounts/january-intro';
import { introWindow } from '@/lib/domain/bookings/two-week-intro';
import { startCheckoutAction } from '@/app/(portal)/member/membership/actions';
import { processStripeEvent } from '@/lib/payments/webhook-processor';

const f = vi.hoisted(() => ({
  auth: vi.fn(),
  coupon: vi.fn(),
  create: vi.fn(),
  retrieve: vi.fn(),
  price: vi.fn(),
  mail: vi.fn(),
}));
vi.mock('@/lib/auth/session', () => ({ requireArea: f.auth }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Error('redirect ' + url);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/notifications/email-queue', () => ({ queueEmail: f.mail }));
vi.mock('@/lib/payments/stripe', () => ({
  stripeIsConfigured: () => true,
  getStripe: () => ({
    prices: { retrieve: f.price },
    coupons: { create: f.coupon },
    checkout: { sessions: { create: f.create, retrieve: f.retrieve } },
  }),
}));
vi.mock('@/lib/db/prisma', () => ({
  get prisma() {
    return clockedDb;
  },
}));

const declaration = discountDatabaseDeclaration(process.env);
const db = new PrismaClient({ datasourceUrl: declaration.url });
// Postgres clock_timestamp() runs on the real clock. Translate only admission
// timestamps to the test clock so the 23-hour provider retry limit still runs.
const clockedDb = db.$extends({
  query: {
    async $queryRaw({ args, query }) {
      const rows = await query(args);
      if (Array.isArray(rows))
        for (const row of rows) {
          if (
            row?.createdAt instanceof Date &&
            'params' in row &&
            'sessionId' in row &&
            'code' in row
          )
            row.createdAt = new Date(
              +row.createdAt + Date.now() - vi.getRealSystemTime(),
            );
        }
      return rows;
    },
  },
});

const tiers: Product[] = [];
const three = 'intro-three-classes';
const unlimited = 'intro-unlimited-two-weeks';
const first = new Date('2027-01-31T22:30:00Z');
const now = new Date('2027-02-03T12:00:00Z');
let userId: string;
beforeAll(async () => {
  await assertDiscountDatabaseIdentity(db, declaration);
  for (const [slug, priceCents] of [
    ['elevate', 9200],
    ['ritual', 16800],
    ['vip-access-pass', 22200],
  ] as const) {
    tiers.push(
      await db.product.create({
        data: {
          slug,
          priceCents,
          name: slug,
          description: 'Fixture',
          eligibleCategoryIds: [],
          billingInterval: 'MONTHLY',
          kind: slug === 'vip-access-pass' ? 'VIP' : 'LIMITED_MEMBERSHIP',
          stripePriceId: 'price_' + randomUUID(),
        },
      }),
    );
  }
  await db.waiverVersion.create({
    data: {
      title: 'Fixture',
      body: 'Fixture',
      version: -parseInt(randomUUID().slice(0, 7), 16),
      effectiveAt: new Date(),
      isActive: true,
      requiresSign: true,
    },
  });
});
afterAll(() => db.$disconnect());
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.clearAllMocks();
  const user = await db.user.create({
    data: { email: randomUUID() + '@example.invalid', status: 'ACTIVE' },
  });
  userId = user.id;
  const waiver = await db.waiverVersion.findFirstOrThrow({
    where: { isActive: true, requiresSign: true },
    orderBy: { effectiveAt: 'desc' },
  });
  await db.waiverAcceptance.create({
    data: { userId, waiverVersionId: waiver.id, signedDate: new Date() },
  });
  f.auth.mockResolvedValue(user);
  f.price.mockImplementation(async (id) => ({
    active: true,
    currency: 'usd',
    unit_amount: tiers.find((t) => t.stripePriceId === id)?.priceCents,
    recurring: { interval: 'month', interval_count: 1 },
  }));
  f.coupon.mockResolvedValue({ id: 'coupon_test' });
  f.create.mockImplementation(async (params) => ({
    id: 'cs_' + params.metadata.purchaseId,
    url: 'https://example.invalid/' + params.metadata.purchaseId,
  }));
  f.retrieve.mockImplementation(async (id) => ({
    id,
    url: 'https://example.invalid/' + id.slice(3),
    status: 'open',
  }));
});
afterEach(() => vi.useRealTimers());

async function activate(productId = three, starts = first) {
  const source = await db.purchase.create({
    data: {
      userId,
      productId,
      status: 'PAID',
      paidAt: new Date('2026-12-20T12:00:00Z'),
      amountCents: productId === three ? 3900 : 6900,
    },
  });
  await db.creditAccount.create({
    data: {
      id: 'two-week-intro:' + source.id,
      userId,
      sourcePurchaseId: source.id,
      label: 'Test',
      ...introWindow(starts),
    },
  });
  return source;
}
async function formFor(plan = tiers[0]) {
  const offer = januaryOffer(await januaryIntro(db, userId), plan);
  const form = new FormData();
  form.set('productId', plan.id);
  form.set('januaryOffer', offer!.reference);
  form.set('januaryChoice', 'accept');
  return form;
}
const submit = (form: FormData) =>
  startCheckoutAction(form).then(
    () => 'unexpected return',
    (e) => String(e),
  );

it.each([
  [three, 0, 5300],
  [three, 1, 12900],
  [three, 2, 18300],
  [unlimited, 0, 2300],
  [unlimited, 1, 9900],
  [unlimited, 2, 15300],
] as const)(
  'credits %s once on tier %i for %i cents with recorded consent',
  async (sku, index, total) => {
    const source = await activate(sku);
    const plan = tiers[index];
    const form = await formFor(plan);
    const url = await submit(form);
    expect(url).toContain('https://example.invalid/');
    expect(await submit(form)).toBe(url);
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.coupon).toHaveBeenCalledTimes(1);
    const purchase = await db.purchase.findFirstOrThrow({
      where: { userId, productId: plan.id },
    });
    expect(purchase).toMatchObject({
      amountCents: total,
      discountCents: source.amountCents,
      policyAcceptedAt: now,
      policyAcceptance: {
        introPurchaseId: source.id,
        autoRenew: true,
        minimumMonths: 3,
        priceCents: plan.priceCents,
      },
    });
    expect(f.coupon).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_off: source.amountCents,
        duration: 'once',
        currency: 'usd',
        max_redemptions: 1,
        redeem_by: Date.parse('2027-02-14T05:00:00Z') / 1000,
      }),
      { idempotencyKey: 'january-intro-' + purchase.id },
    );
    expect(f.create.mock.calls[0][0]).toMatchObject({
      mode: 'subscription',
      discounts: [{ coupon: 'coupon_test' }],
      line_items: [{ price: plan.stripePriceId, quantity: 1 }],
      custom_text: {
        submit: { message: expect.stringContaining('3-month commitment') },
      },
    });
    expect(await db.membership.count({ where: { userId } })).toBe(0);
  },
);

it('validates the January Eastern boundary, start, and exclusive end regardless of purchase date', async () => {
  const source = await activate();
  const where = { sourcePurchaseId: source.id };
  const check = (iso: string) => januaryIntro(db, userId, new Date(iso));
  expect(await check('2027-01-31T04:59:59Z')).toBeNull();
  expect(await check('2027-01-31T05:00:00Z')).toBeTruthy();
  expect(await check('2027-02-14T04:59:59Z')).toBeTruthy();
  expect(await check('2027-02-14T05:00:00Z')).toBeNull();
  await db.creditAccount.update({
    where,
    data: introWindow(new Date('2027-01-01T04:59:59Z')),
  });
  expect(await check('2027-01-02T12:00:00Z')).toBeNull();
  await db.creditAccount.update({
    where,
    data: introWindow(new Date('2027-01-01T05:00:00Z')),
  });
  expect(await check('2027-01-01T05:00:00Z')).toBeTruthy();
  await db.creditAccount.update({
    where,
    data: introWindow(new Date('2027-02-01T05:00:00Z')),
  });
  expect(await januaryIntro(db, userId)).toBeNull();
  await db.creditAccount.update({ where, data: { validUntil: null } });
  expect(await januaryIntro(db, userId)).toBeNull();
});

it('rejects missing consent, changed tiers, stacking, stale and refunded forms without full-price fallback', async () => {
  const source = await activate();
  for (const [key, value] of [
    ['januaryChoice', ''],
    ['productId', tiers[1].id],
    ['referralCode', 'WELCOME'],
    ['januaryOffer', 'tampered'],
  ]) {
    const form = await formFor();
    form.set(key, value);
    expect(await submit(form)).toContain('january-review');
  }
  const bare = new FormData();
  bare.set('productId', tiers[0].id);
  expect(await submit(bare)).toContain('january-review');
  const form = await formFor();
  await db.purchase.update({
    where: { id: source.id },
    data: { refundedAmountCents: 500, status: 'PARTIALLY_REFUNDED' },
  });
  expect(await submit(form)).toContain('january-review');
  expect(f.create).not.toHaveBeenCalled();
  expect(f.coupon).not.toHaveBeenCalled();
});

it('allows an explicit standard purchase with no promotion or commitment', async () => {
  await activate();
  const form = await formFor();
  form.set('januaryChoice', 'standard');
  expect(await submit(form)).toContain('https://example.invalid/');
  expect(f.coupon).not.toHaveBeenCalled();
  expect(
    await db.purchase.findFirst({ where: { userId, productId: tiers[0].id } }),
  ).toMatchObject({
    amountCents: 9200,
    discountCents: 0,
    policyAcceptedAt: null,
    policyAcceptance: null,
  });
});

it('checks the provider price and rechecks eligibility after coupon creation', async () => {
  const source = await activate();
  const form = await formFor();
  f.price.mockResolvedValueOnce({
    active: true,
    currency: 'usd',
    unit_amount: 9400,
    recurring: { interval: 'month', interval_count: 1 },
  });
  expect(await submit(form)).toContain('checkout-error');
  expect(f.coupon).not.toHaveBeenCalled();
  f.coupon.mockImplementationOnce(async () => {
    await db.purchase.update({
      where: { id: source.id },
      data: { status: 'REFUNDED', refundedAmountCents: 3900 },
    });
    return { id: 'coupon_test' };
  });
  expect(await submit(form)).toContain('checkout-error');
  expect(f.create).not.toHaveBeenCalled();
});

it('serializes simultaneous choices, returns the original checkout, and accepts a change only after verified expiry', async () => {
  await activate();
  const forms = await Promise.all([formFor(tiers[0]), formFor(tiers[1])]);
  const results = await Promise.all(forms.map(submit));
  const blocked = results.findIndex((x) => x.includes('january-pending'));
  expect(blocked).toBeGreaterThanOrEqual(0);
  expect(results[1 - blocked]).toContain('https://example.invalid/');
  expect(f.create).toHaveBeenCalledTimes(1);
  f.retrieve.mockResolvedValueOnce({ status: 'expired' });
  expect(await submit(forms[blocked])).toContain('https://example.invalid/');
  expect(
    await db.purchase.count({ where: { userId, status: 'PENDING' } }),
  ).toBe(1);
});

it('settles one membership, retains consent, and never pays a referral for an intro credit', async () => {
  await activate(unlimited);
  const instructor = await db.user.create({
    data: { email: randomUUID() + '@example.invalid' },
  });
  const referral = await db.referralCode.create({
    data: {
      instructorId: instructor.id,
      code: 'JAN' + randomUUID().slice(0, 7).toUpperCase(),
    },
  });
  await db.referralAttribution.create({
    data: { referralCodeId: referral.id, referredUserId: userId },
  });
  const form = await formFor();
  expect(await submit(form)).toContain('https://example.invalid/');
  const purchase = await db.purchase.findFirstOrThrow({
    where: { userId, productId: tiers[0].id },
  });
  for (const type of [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
  ]) {
    const event = {
      id: 'evt_' + randomUUID(),
      type,
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: purchase.stripeCheckoutSessionId,
          mode: 'subscription',
          payment_status: 'paid',
          amount_total: 2300,
          subscription: 'sub_' + purchase.id,
          currency: 'usd',
          metadata: { purchaseId: purchase.id },
        },
      },
    } as unknown as Stripe.Event;
    await db.$transaction((tx) => processStripeEvent(tx, event));
  }
  expect(await db.membership.count({ where: { userId } })).toBe(1);
  expect(
    await db.referralCommission.count({ where: { purchaseId: purchase.id } }),
  ).toBe(0);
  expect(
    f.mail.mock.calls.find(
      ([, m]) => m.template === 'MEMBERSHIP_PURCHASE_CONFIRMATION',
    )?.[1].payload.billingSchedule,
  ).toContain('$92/month');
  expect(
    f.mail.mock.calls.find(([, m]) => m.template === 'NEW_PURCHASE_ADMIN')?.[1]
      .payload.itemName,
  ).toContain('$69 intro credit');
  for (const [month, amount] of [2300, 9200, 9200].entries()) {
    const start = Date.UTC(2027, month + 1, 3, 12) / 1000;
    const end = Date.UTC(2027, month + 2, 3, 12) / 1000;
    const event = {
      id: 'evt_' + randomUUID(),
      type: 'invoice.paid',
      livemode: false,
      created: start,
      data: {
        object: {
          id: 'in_' + randomUUID(),
          status: 'paid',
          amount_paid: amount,
          currency: 'usd',
          subscription: 'sub_' + purchase.id,
          status_transitions: { paid_at: start },
          lines: { data: [{ period: { start, end } }] },
          billing_reason: month ? 'subscription_cycle' : 'subscription_create',
          metadata: { purchaseId: purchase.id },
        },
      },
    } as unknown as Stripe.Event;
    await db.$transaction((tx) => processStripeEvent(tx, event));
  }
  const payments = await db.paymentRecord.findMany({
    where: { userId },
    orderBy: { occurredAt: 'asc' },
  });
  expect(payments.map((p) => p.amountCents)).toEqual([2300, 9200, 9200]);
  expect(
    (await db.purchase.findUniqueOrThrow({ where: { id: purchase.id } }))
      .policyAcceptance,
  ).toMatchObject({ minimumMonths: 3, autoRenew: true });
  expect(await submit(form)).toContain('january-review');
  expect(f.create).toHaveBeenCalledTimes(1);
});

it('keeps old trials, packs, private plans and other users outside the offer', async () => {
  const source = await activate();
  const intro = await januaryIntro(db, userId);
  expect(intro).not.toBeNull();
  expect(await januaryIntro(db, randomUUID())).toBeNull();
  for (const override of [
    { slug: 'founder' },
    { isPublic: false },
    { billingInterval: 'ONE_TIME' as const },
    { kind: 'CLASS_PACK' as const },
  ]) {
    expect(januaryOffer(intro, { ...tiers[0], ...override })).toBeNull();
  }
  await db.purchase.update({
    where: { id: source.id },
    data: { amountCents: 700 },
  });
  expect(await januaryIntro(db, userId)).toBeNull();
});

it('does not extend the coupon or reopen a stale form at the Eastern midnight cutoff', async () => {
  await activate();
  const form = await formFor();
  vi.setSystemTime(new Date('2027-02-14T04:55:00Z'));
  expect(await submit(form)).toContain('https://example.invalid/');
  expect(f.coupon.mock.calls[0][0].redeem_by).toBe(
    Date.parse('2027-02-14T05:00:00Z') / 1000,
  );
  vi.setSystemTime(new Date('2027-02-14T05:00:00Z'));
  expect(await submit(form)).toContain('january-review');
  expect(f.create).toHaveBeenCalledTimes(1);
});
