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
  expire: vi.fn(),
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
    checkout: {
      sessions: { create: f.create, retrieve: f.retrieve, expire: f.expire },
    },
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
  vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'a'.repeat(24));
  vi.stubEnv('RHYZE_FINANCIAL_SOURCE_SHA', 'b'.repeat(40));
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
          includedCredits: slug === 'elevate' ? 5 : slug === 'ritual' ? 9 : null,
          isUnlimited: slug === 'vip-access-pass',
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
afterAll(() => {
  vi.unstubAllEnvs();
  return db.$disconnect();
});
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
  f.expire.mockImplementation(async (id) => ({ id, status: 'expired' }));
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
      expect.objectContaining({
        idempotencyKey: 'january-intro-' + purchase.id,
        maxNetworkRetries: 0,
      }),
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
  f.retrieve.mockImplementationOnce(async (id) => ({ id, status: 'expired' }));
  expect(await submit(forms[blocked])).toContain('https://example.invalid/');
  expect(
    await db.purchase.count({ where: { userId, status: 'PENDING' } }),
  ).toBe(1);
});

function initialEvidence(purchase: {
  id: string;
  stripeCheckoutSessionId: string | null;
  amountCents: number;
  discountCents: number;
}) {
  const start = +now / 1000;
  const amount = purchase.amountCents;
  const metadata = f.create.mock.calls[0][0].metadata;
  const session = {
    id: purchase.stripeCheckoutSessionId,
    client_reference_id: purchase.id,
    status: 'complete',
    livemode: false,
    mode: 'subscription',
    payment_status: 'paid',
    amount_total: amount,
    amount_subtotal: 9200,
    total_details: { amount_discount: purchase.discountCents },
    discounts: [{ coupon: 'coupon_test' }],
    customer: 'cus_' + userId,
    subscription: 'sub_' + purchase.id,
    invoice: 'in_' + purchase.id,
    currency: 'usd',
    metadata,
  };
  f.retrieve.mockImplementation(async () => session);
  const invoice = {
    id: session.invoice,
    payments: {
      data: [
        {
          payment: {
            type: 'payment_intent',
            payment_intent: 'pi_' + purchase.id,
          },
        },
      ],
    },
    livemode: false,
    status: 'paid',
    amount_paid: amount,
    amount_due: amount,
    total: amount,
    subtotal: 9200,
    total_discount_amounts: [{ amount: purchase.discountCents }],
    customer: session.customer,
    subscription: session.subscription,
    currency: 'usd',
    billing_reason: 'subscription_create',
    metadata,
    status_transitions: { paid_at: start },
    lines: {
      data: [
        {
          period: { start, end: Date.UTC(2027, 2, 3, 12) / 1000 },
          quantity: 1,
          pricing: { price_details: { price: tiers[0].stripePriceId } },
        },
      ],
    },
  };
  const receive = (type: string, object: unknown) =>
    db.$transaction((tx) =>
      processStripeEvent(tx, {
        id: 'evt_' + randomUUID(),
        type,
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        data: { object },
      } as unknown as Stripe.Event),
    );
  return { session, invoice, receive };
}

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
  const { session, invoice, receive } = initialEvidence(purchase);
  await receive('checkout.session.completed', session);
  expect(await db.membership.count({ where: { userId } })).toBe(0);
  await receive('invoice.paid', invoice);
  await receive('checkout.session.async_payment_succeeded', session);
  await receive('invoice.paid', invoice);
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
    if (!month) continue;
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
          customer: session.customer,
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

function regular() {
  const form = new FormData();
  form.set('productId', tiers[0].id);
  return form;
}

it('retains older full-price sessions until provider-confirmed expiry', async () => {
  const source = await activate();
  const older = await db.purchase.create({
    data: {
      userId,
      productId: tiers[1].id,
      amountCents: 16800,
      stripeCheckoutSessionId: 'cs_old_' + userId,
    },
  });
  const form = await formFor();
  expect(await submit(form)).toContain('january-pending');
  expect(f.create).not.toHaveBeenCalled();
  f.retrieve.mockResolvedValueOnce({
    id: older.stripeCheckoutSessionId,
    status: 'expired',
    client_reference_id: older.id,
  });
  expect(await submit(form)).toContain('example.invalid');
  expect(
    (await db.purchase.findUniqueOrThrow({ where: { id: source.id } })).status,
  ).toBe('PAID');
});

it('serializes standard before activation and discount after activation', async () => {
  await activate();
  vi.setSystemTime(new Date('2027-01-30T18:00:00Z'));
  expect(await submit(regular())).toContain('example.invalid');
  vi.setSystemTime(now);
  expect(await submit(await formFor())).toContain('january-pending');
  expect(f.create).toHaveBeenCalledTimes(1);
});

it.each(['refunded', 'expired'])(
  'requires verified Stripe expiry before replacing a %s offer',
  async (state) => {
    const source = await activate();
    await submit(await formFor());
    if (state === 'expired') vi.setSystemTime(new Date('2027-02-14T05:01:00Z'));
    else
      await db.purchase.update({
        where: { id: source.id },
        data: { status: 'REFUNDED', refundedAmountCents: 3900 },
      });
    f.expire.mockRejectedValueOnce(Error('indeterminate'));
    expect(await submit(regular())).toContain('checkout-error');
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(await submit(regular())).toContain('example.invalid');
    expect(f.expire).toHaveBeenCalledTimes(2);
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(
      await db.purchase.count({ where: { userId, status: 'PENDING' } }),
    ).toBe(1);
  },
);

it('releases provably unissued reservations after a failed coupon request', async () => {
  await activate();
  f.coupon.mockRejectedValueOnce(Error('coupon failed'));
  expect(await submit(await formFor())).toContain('checkout-error');
  expect(
    await db.purchase.count({ where: { userId, status: 'PENDING' } }),
  ).toBe(0);
  expect(await submit(await formFor(tiers[1]))).toContain('example.invalid');
});

it('refuses both coupon and plain checkout writes when the release is closed', async () => {
  await activate();
  vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'd'.repeat(24));
  try {
    expect(await submit(await formFor())).toContain('checkout-error');
    const plain = await formFor();
    plain.set('januaryChoice', 'standard');
    expect(await submit(plain)).toContain('checkout-error');
    expect(f.coupon).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(
      await db.purchase.count({ where: { userId, status: 'PENDING' } }),
    ).toBe(0);
  } finally {
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'a'.repeat(24));
  }
  const changed = await formFor(tiers[1]);
  expect(await submit(changed)).toContain('example.invalid');
  vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'd'.repeat(24));
  try {
    expect(await submit(changed)).toContain('checkout-error');
    expect(f.retrieve).not.toHaveBeenCalled();
  } finally {
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'a'.repeat(24));
  }
});

it('accepts invoice first, including timely settlement delivered after the intro ends', async () => {
  await activate();
  await submit(await formFor());
  const purchase = await db.purchase.findFirstOrThrow({
    where: { userId, productId: tiers[0].id },
  });
  const { session, invoice, receive } = initialEvidence(purchase);
  vi.setSystemTime(new Date('2027-02-15T05:00:00Z'));
  await receive('invoice.paid', invoice);
  await receive('checkout.session.completed', session);
  expect(await db.membership.count({ where: { userId } })).toBe(1);
  expect(await db.paymentRecord.count({ where: { userId } })).toBe(1);
  await expect(
    receive('invoice.paid', {
      ...invoice,
      id: 'in_next',
      billing_reason: 'subscription_cycle',
    }),
  ).rejects.toThrow('repeated intro');
});

it.each([
  'late',
  'source refunded',
  'total',
  'missing discount',
  'customer',
  'session',
  'tier',
  'subscription',
  'currency',
  'coupon',
])('holds an inconsistent %s for review with no entitlement', async (issue) => {
  const source = await activate();
  await submit(await formFor());
  const purchase = await db.purchase.findFirstOrThrow({
    where: { userId, productId: tiers[0].id },
  });
  const { session, invoice, receive } = initialEvidence(purchase);
  if (issue === 'late')
    invoice.status_transitions.paid_at =
      Date.parse('2027-02-14T05:00:00Z') / 1000;
  if (issue === 'source refunded')
    await db.purchase.update({
      where: { id: source.id },
      data: { status: 'REFUNDED', refundedAmountCents: 3900 },
    });
  if (issue === 'total') invoice.amount_paid = 9200;
  if (issue === 'missing discount') invoice.total_discount_amounts = [];
  if (issue === 'customer') session.customer = 'other';
  if (issue === 'session') session.id = 'other';
  if (issue === 'tier')
    invoice.lines.data[0].pricing.price_details.price = 'other';
  if (issue === 'subscription') session.subscription = 'other';
  if (issue === 'currency') invoice.currency = 'eur';
  if (issue === 'coupon') session.discounts[0].coupon = 'other';
  await receive('checkout.session.completed', session);
  await expect(receive('invoice.paid', invoice)).rejects.toThrow(
    'reconciliation',
  );
  expect(await db.membership.count({ where: { userId } })).toBe(0);
  expect(
    await db.purchase.findUnique({ where: { id: purchase.id } }),
  ).toMatchObject({ amountCents: 5300, status: 'PENDING' });
  expect(f.mail).not.toHaveBeenCalled();
});

it.each(['refund', 'cutoff'])(
  'closes an open session on %s without another visit and is idempotent',
  async (reason) => {
    const { expireJanuaryCheckouts } =
      await import('@/lib/payments/january-expiration');
    const source = await activate();
    await submit(await formFor());
    const purchase = await db.purchase.findFirstOrThrow({
      where: { userId, productId: tiers[0].id },
    });
    const id = purchase.stripeCheckoutSessionId!;
    const intent = 'pi_' + source.id;
    await db.purchase.update({
      where: { id: source.id },
      data: { stripePaymentIntentId: intent },
    });
    f.retrieve.mockImplementation(async (key) => {
      const p = await db.purchase.findUniqueOrThrow({
        where: { stripeCheckoutSessionId: key },
      });
      return {
        id: key,
        client_reference_id: p.id,
        metadata: {
          purchaseId: p.id,
          introPurchaseId: (p.discountQuote as { introPurchaseId: string })
            .introPurchaseId,
        },
        status: 'open',
      };
    });
    expect(await expireJanuaryCheckouts(intent)).toBe(0);
    if (reason === 'refund')
      await db.purchase.update({
        where: { id: source.id },
        data: { status: 'REFUNDED', refundedAmountCents: 3900 },
      });
    else vi.setSystemTime(new Date('2027-02-14T05:00:00Z'));
    await expireJanuaryCheckouts(reason === 'refund' ? intent : undefined);
    expect(f.expire.mock.calls.filter(([key]) => key === id)).toHaveLength(1);
    expect(await expireJanuaryCheckouts(intent)).toBe(0);
    expect(
      (await db.purchase.findUniqueOrThrow({ where: { id: purchase.id } }))
        .status,
    ).toBe('FAILED');
  },
);

it.each(['match', 'disputed', 'other customer', 'amount', 'different intent'])(
  'handles a charge import before initial invoice - %s',
  async (issue) => {
    await activate();
    await submit(await formFor());
    const purchase = await db.purchase.findFirstOrThrow({
      where: { userId, productId: tiers[0].id },
    });
    const { session, invoice, receive } = initialEvidence(purchase);
    const row = await db.paymentRecord.create({
      data: {
        kind: 'PRODUCT_PURCHASE',
        status: issue === 'disputed' ? 'DISPUTED' : 'SUCCEEDED',
        stripeEventId: 'stripe-sync-charge-' + randomUUID(),
        stripePaymentIntentId: 'pi_' + purchase.id,
        stripeCustomerId:
          issue === 'other customer' ? 'other' : session.customer,
        amountCents: issue === 'amount' ? 9200 : purchase.amountCents,
      },
    });
    if (issue === 'different intent') invoice.payments.data = [];
    if (issue !== 'match') {
      await expect(receive('invoice.paid', invoice)).rejects.toThrow(
        'reconciliation',
      );
      expect(await db.membership.count({ where: { userId } })).toBe(0);
      expect(
        await db.paymentRecord.findUnique({ where: { id: row.id } }),
      ).toEqual(row);
      return;
    }
    await receive('invoice.paid', invoice);
    await receive('invoice.paid', invoice);
    expect(
      await db.paymentRecord.findMany({ where: { userId } }),
    ).toMatchObject([
      {
        id: row.id,
        stripeInvoiceId: invoice.id,
        kind: 'MEMBERSHIP_RENEWAL',
        purchaseId: purchase.id,
        stripeEventId: row.stripeEventId,
        stripePaymentIntentId: row.stripePaymentIntentId,
      },
    ]);
    expect(await db.membership.count({ where: { userId } })).toBe(1);
  },
);

it.each(['DISPUTED', 'REFUNDED'] as const)(
  'denies intro credit when sync knows of %s before the webhook',
  async (status) => {
    const source = await activate();
    const intent = 'pi_' + source.id;
    await db.purchase.update({
      where: { id: source.id },
      data: { stripePaymentIntentId: intent },
    });
    await submit(await formFor());
    const purchase = await db.purchase.findFirstOrThrow({
      where: { userId, productId: tiers[0].id },
    });
    const { invoice, receive } = initialEvidence(purchase);
    await db.paymentRecord.create({
      data: {
        kind: 'PRODUCT_PURCHASE',
        status,
        stripeEventId: 'stripe-sync-charge-' + randomUUID(),
        stripePaymentIntentId: intent,
        amountCents: 3900,
      },
    });
    expect(await januaryIntro(db, userId)).toBeNull();
    await expect(receive('invoice.paid', invoice)).rejects.toThrow(
      'reconciliation',
    );
    expect(await db.membership.count({ where: { userId } })).toBe(0);
  },
);

it('continues cleanup after a failed lookup and retries the ambiguous link', async () => {
  const { expireJanuaryCheckouts } =
    await import('@/lib/payments/january-expiration');
  await activate();
  await submit(await formFor());
  const other = await db.purchase.findFirstOrThrow({
    where: { userId, productId: tiers[0].id },
  });
  const second = await db.purchase.create({
    data: {
      userId,
      productId: other.productId,
      discountCents: 3900,
      amountCents: 5300,
      discountQuote: other.discountQuote as object,
      stripeCheckoutSessionId: 'cs_' + randomUUID(),
    },
  });
  vi.setSystemTime(new Date('2027-02-14T05:00:00Z'));
  f.retrieve.mockImplementation(async (key) => {
    const p = await db.purchase.findUniqueOrThrow({
      where: { stripeCheckoutSessionId: key },
    });
    return {
      id: key,
      client_reference_id: p.id,
      metadata: {
        purchaseId: p.id,
        introPurchaseId: (p.discountQuote as { introPurchaseId: string })
          .introPurchaseId,
      },
      status: 'open',
    };
  });
  f.retrieve.mockRejectedValueOnce(Error('provider timeout'));
  await expect(expireJanuaryCheckouts()).rejects.toThrow(
    'expiration failures: 1',
  );
  expect(
    await db.purchase.count({
      where: { id: { in: [other.id, second.id] }, status: 'FAILED' },
    }),
  ).toBeGreaterThan(0);
  expect(await expireJanuaryCheckouts()).toBe(1);
});

it.each(['same intent', 'new intent', 'sync before paid', 'conflicting owner'])(
  'retains the verified payment on renewal retry - %s',
  async (scenario) => {
    await activate();
    await submit(await formFor());
    const purchase = await db.purchase.findFirstOrThrow({
      where: { userId, productId: tiers[0].id },
    });
    const { invoice, receive } = initialEvidence(purchase);
    await receive('invoice.paid', invoice);
    const start = Date.UTC(2027, 2, 3, 12) / 1000,
      end = Date.UTC(2027, 3, 3, 12) / 1000;
    vi.setSystemTime((start + 5) * 1000);
    const intent = 'pi_retry_' + purchase.id;
    const payment = (id: string) => ({
      data: [{ payment: { type: 'payment_intent', payment_intent: id } }],
    });
    const renewal = {
      ...invoice,
      id: 'in_retry_' + purchase.id,
      amount_due: 9200,
      amount_paid: 0,
      total: 9200,
      total_discount_amounts: [],
      status: 'open',
      payments: payment(intent),
      billing_reason: 'subscription_cycle',
      status_transitions: { paid_at: null },
      lines: { data: [{ period: { start, end } }] },
    };
    await receive('invoice.payment_failed', renewal);
    const where = { stripeInvoiceId: renewal.id };
    const failed = await db.paymentRecord.findUniqueOrThrow({ where });
    expect(failed.status).toBe('FAILED');
    if (scenario === 'sync before paid')
      await db.paymentRecord.update({ where, data: { status: 'SUCCEEDED' } });
    if (scenario === 'conflicting owner')
      await db.paymentRecord.update({
        where,
        data: { stripeCustomerId: 'other' },
      });
    vi.setSystemTime((start + 10) * 1000);
    const finalIntent = scenario === 'new intent' ? intent + '_new' : intent;
    const paid = {
      ...renewal,
      amount_paid: 9200,
      status: 'paid',
      status_transitions: { paid_at: start + 10 },
      payments: payment(finalIntent),
    };
    if (scenario === 'conflicting owner') {
      await expect(receive('invoice.paid', paid)).rejects.toThrow(
        'reconciliation',
      );
      expect((await db.paymentRecord.findUniqueOrThrow({ where })).status).toBe(
        'FAILED',
      );
      return;
    }
    await receive('invoice.paid', paid);
    await receive('invoice.paid', paid);
    expect(await db.paymentRecord.findUniqueOrThrow({ where })).toMatchObject({
      id: failed.id,
      purchaseId: purchase.id,
      status: 'SUCCEEDED',
      stripePaymentIntentId: finalIntent,
    });
    expect(
      await db.creditLedgerEntry.count({
        where: { sourceStripeInvoiceId: renewal.id, type: 'GRANT' },
      }),
    ).toBe(1);
    expect(await db.paymentRecord.count({ where: { userId } })).toBe(2);
    expect(await db.membership.findFirst({ where: { userId } })).toMatchObject({
      status: 'ACTIVE',
      currentPeriodEnd: new Date(end * 1000),
    });
  },
);
