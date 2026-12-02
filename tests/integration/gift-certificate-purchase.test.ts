import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createGiftCheckout,
  guestGiftOrder,
} from '@/lib/gift-certificates/checkout';
import { giftCertificateDownload } from '@/lib/gift-certificates/download';
import { endOfGiftWindow } from '@/lib/gift-certificates/dates';

const database = process.env.GIFT_PAYMENT_TEST_DATABASE_URL;
if (
  database &&
  (!['localhost', '127.0.0.1'].includes(new URL(database).hostname) ||
    new URL(database).pathname !== '/gift_payments_test')
) {
  throw Error('Use the isolated local gift_payments_test database.');
}

const { deliver } = vi.hoisted(() => ({
  deliver: vi.fn(async () => ({
    data: { id: 'local-' + Math.random() },
    error: null,
  })),
}));
vi.mock('resend', () => ({
  Resend: class {
    emails = { send: deliver };
  },
}));
vi.mock('@/lib/newsletters/delivery', () => ({
  runNewsletterBatch: vi.fn(async () => ({ paused: true })),
}));
vi.mock('@/lib/payments/refund-review-tasks', () => ({
  maintainFinancialReviewTasks: vi.fn(async () => ({
    processed: 0,
    moreMayRemain: false,
  })),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/payments/stripe-receipt-refresh', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/payments/stripe-receipt-refresh')
  >()),
  refreshStripeEventReceipt: vi.fn(),
}));
vi.mock('@/lib/payments/stripe', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/payments/stripe')>();
  const { default: StripeClient } = await import('stripe');
  const stripe = new StripeClient('sk_test_gift');
  stripe.accounts.retrieve = vi.fn().mockResolvedValue({ id: 'acct_local' });
  return { ...original, getStripe: () => stripe };
});

describe.skipIf(!database)('guest gift checkout and signed settlement', () => {
  const db = new PrismaClient({ datasourceUrl: database });
  let webhook: typeof import('@/app/api/stripe/webhook/route').POST;
  let dbModule: typeof import('@/lib/db/prisma');
  const receiptPrefix = 'gift-test-' + randomUUID();
  let nextId = 0;
  const provider = {
    checkout: {
      sessions: {
        create: vi.fn(async () => ({
          id: 'cs_' + receiptPrefix + ++nextId,
          status: 'open',
          url: 'https://checkout.stripe.com/pay/test',
        })),
        retrieve: vi.fn(async () => ({
          status: 'open',
          url: 'https://checkout.stripe.com/pay/test',
        })),
      },
    },
  };
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', database!);
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_local_gift');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gift');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3001');
    vi.stubEnv('NETLIFY', 'false');
    vi.stubEnv('CONTEXT', 'dev');
    dbModule = await import('@/lib/db/prisma');
    webhook = (await import('@/app/api/stripe/webhook/route')).POST;
  });
  afterAll(async () => {
    await db.$disconnect();
    await dbModule?.prisma.$disconnect();
    vi.unstubAllEnvs();
  });

  async function order(packageId = 'full-studio') {
    const input = guestGiftOrder.parse({
      requestKey: randomUUID(),
      packageId,
      buyerName: 'Taylor',
      buyerEmail: 'taylor@example.org',
      buyerPhone: '(973) 555-0101',
      recipientName: 'José Rivera',
      recipientPhone: '9735550110',
      delivery: 'recipient',
      street: '100 Example Street',
      city: 'Lafayette',
      state: 'NJ',
      zip: '07848',
    });
    const args = [
      db,
      provider as unknown as Stripe,
      input,
      'http://localhost:3001',
    ] as const;
    const result = await createGiftCheckout(...args);
    expect(await createGiftCheckout(...args)).toEqual(result);
    const row = await db.giftCertificateOrder.findUniqueOrThrow({
      where: { requestKey: input.requestKey },
    });
    const intent = 'pi_' + randomUUID();
    const session = {
      object: 'checkout.session',
      id: row.stripeSessionId,
      created: 1700000000,
      livemode: false,
      mode: 'payment',
      status: 'complete',
      payment_status: 'paid',
      amount_total: row.amountCents,
      currency: 'usd',
      payment_intent: intent,
      metadata: { giftCertificateOrderId: row.id },
      client_reference_id: row.id,
    };
    return { row, intent, session };
  }

  async function post(
    type: string,
    object: object,
    id = 'evt_' + randomUUID(),
    valid = true,
  ) {
    const payload = JSON.stringify({
      id,
      type,
      created: 1796216400,
      livemode: false,
      object: 'event',
      data: { object },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: valid ? 'whsec_local_gift' : 'wrong',
    });
    return webhook(
      new Request('http://localhost/api/stripe/webhook', {
        method: 'POST',
        body: payload,
        headers: { 'stripe-signature': signature },
      }),
    );
  }
  it('creates a single card session, settles once, and serves the original PDF repeatedly to the buyer', async () => {
    const { row, intent, session } = await order();
    expect(provider.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        client_reference_id: row.id,
        payment_method_types: ['card'],
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({
              unit_amount: 28000,
              currency: 'usd',
            }),
          }),
        ],
      }),
      { idempotencyKey: 'gift-checkout:' + row.id, timeout: 10000, maxNetworkRetries: 0 },
    );
    expect(
      (await post('checkout.session.completed', session, undefined, false))
        .status,
    ).toBe(400);
    expect(
      (
        await post('checkout.session.completed', {
          ...session,
          payment_status: 'unpaid',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('PENDING');
    expect(
      (
        await post('checkout.session.completed', {
          ...session,
          amount_total: 12000,
        })
      ).status,
    ).toBe(500);
    const id = 'evt_' + randomUUID();
    expect((await post('checkout.session.completed', session, id)).status).toBe(
      200,
    );
    expect((await post('checkout.session.completed', session, id)).status).toBe(
      200,
    );
    expect(
      (await post('checkout.session.async_payment_succeeded', session)).status,
    ).toBe(200);
    const paid = await db.giftCertificateOrder.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(paid).toMatchObject({
      status: 'PAID',
      classCount: 8,
      eventCount: 6,
      paidAt: new Date(1796216400000),
      claimBy: endOfGiftWindow(new Date(1796216400000), 12),
    });
    const messages = await db.emailMessage.findMany({
      where: { dedupeKey: 'gift-certificate:' + row.id },
      include: { attachments: true },
    });
    expect(messages).toHaveLength(1);
    const [mail] = messages;
    expect(mail).toMatchObject({
      to: 'taylor@example.org',
      toList: ['taylor@example.org'],
      cc: [],
      bcc: [],
      status: 'QUEUED',
    });
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments[0].contentType).toBe('application/pdf');
    const token = (mail.payload as { downloadUrl: string }).downloadUrl.split(
      '#',
    )[1];
    for (let i = 0; i < 2; i++) {
      const response = await giftCertificateDownload(db, { token });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        Buffer.from(mail.attachments[0].content),
      );
    }
    expect(
      (await giftCertificateDownload(db, { token: randomUUID() })).status,
    ).toBe(404);
    expect(
      await db.paymentRecord.count({
        where: { stripePaymentIntentId: intent, userId: null },
      }),
    ).toBe(1);
    expect(
      (
        await post('charge.refunded', {
          object: 'charge',
          id: 'ch_' + randomUUID(),
          livemode: false,
          payment_intent: intent,
          amount: 28000,
          currency: 'usd',
          amount_refunded: 1000,
          refunded: false,
        })
      ).status,
    ).toBe(200);
    expect((await giftCertificateDownload(db, { token })).status).toBe(404);
    expect(
      (await db.emailMessage.findUniqueOrThrow({ where: { id: mail.id } }))
        .status,
    ).toBe('CANCELLED');
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('HOLD');
  });

  it('honors earlier dispute evidence before issuing or emailing a certificate', async () => {
    const { row, intent, session } = await order('event');
    expect(
      (
        await post('charge.dispute.created', {
          object: 'dispute',
          id: 'dp_' + randomUUID(),
          payment_intent: intent,
          currency: 'usd',
          amount: 15000,
          livemode: false,
        })
      ).status,
    ).toBe(200);
    expect((await post('checkout.session.completed', session)).status).toBe(
      200,
    );
    expect(
      await db.giftCertificateOrder.findUniqueOrThrow({
        where: { id: row.id },
      }),
    ).toMatchObject({ status: 'HOLD', redeemCodeHash: null });
    expect(
      await db.emailMessage.count({
        where: { dedupeKey: 'gift-certificate:' + row.id },
      }),
    ).toBe(0);
    expect(
      await db.paymentRecord.findUniqueOrThrow({
        where: { stripePaymentIntentId: intent },
      }),
    ).toMatchObject({ status: 'DISPUTED' });
  });
  it('restores the original gift and credits when a pending refund fails, and ignores older replays', async () => {
    const { row, intent, session } = await order('studio-sampler');
    expect((await post('checkout.session.completed', session)).status).toBe(
      200,
    );
    const paid = await db.giftCertificateOrder.findUniqueOrThrow({
      where: { id: row.id },
    });
    const recipient = await db.user.create({
      data: { email: randomUUID() + '@example.org' },
    });
    const claimedAt = new Date();
    const validUntil = new Date(
      endOfGiftWindow(claimedAt, row.months).getTime() + 1,
    );
    await db.giftCertificateOrder.update({
      where: { id: row.id },
      data: { claimedAt, claimedById: recipient.id },
    });
    const account = await db.creditAccount.create({
      data: {
        id: 'gift-credit:CLASS:sold:' + row.id,
        userId: recipient.id,
        label: 'Purchased gift',
        validUntil,
      },
    });
    const refund = {
      object: 'refund',
      id: 're_' + randomUUID(),
      payment_intent: intent,
      amount: row.amountCents,
      currency: 'usd',
      livemode: false,
    };
    expect(
      (await post('refund.created', { ...refund, status: 'pending' })).status,
    ).toBe(200);
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('HOLD');
    expect(
      +(await db.creditAccount.findUniqueOrThrow({ where: { id: account.id } }))
        .validUntil!,
    ).toBeLessThanOrEqual(Date.now());
    expect(
      (await post('refund.failed', { ...refund, status: 'failed' })).status,
    ).toBe(200);
    expect(
      (await post('refund.created', { ...refund, status: 'pending' })).status,
    ).toBe(200);
    const restored = await db.giftCertificateOrder.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(restored).toMatchObject({
      status: 'PAID',
      redeemCodeHash: paid.redeemCodeHash,
      downloadTokenHash: paid.downloadTokenHash,
      claimedAt,
    });
    expect(
      (await db.creditAccount.findUniqueOrThrow({ where: { id: account.id } }))
        .validUntil,
    ).toEqual(validUntil);
    expect(
      await db.emailMessage.findMany({
        where: { dedupeKey: 'gift-certificate:' + row.id },
      }),
    ).toMatchObject([{ status: 'QUEUED' }]);
  });

  it('issues once when an earlier dispute is won and its opening event arrives again', async () => {
    const { row, intent, session } = await order('event');
    const dispute = {
      object: 'dispute',
      id: 'dp_' + randomUUID(),
      payment_intent: intent,
      amount: row.amountCents,
      currency: 'usd',
      livemode: false,
    };
    expect(
      (
        await post('charge.dispute.created', {
          ...dispute,
          status: 'under_review',
        })
      ).status,
    ).toBe(200);
    expect((await post('checkout.session.completed', session)).status).toBe(
      200,
    );
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('HOLD');
    expect(
      (await post('charge.dispute.closed', { ...dispute, status: 'won' }))
        .status,
    ).toBe(200);
    expect(
      (
        await post('charge.dispute.created', {
          ...dispute,
          status: 'under_review',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('PAID');
    expect(
      (
        await db.paymentRecord.findUniqueOrThrow({
          where: { stripePaymentIntentId: intent },
        })
      ).status,
    ).toBe('SUCCEEDED');
    expect(
      await db.emailMessage.count({
        where: { dedupeKey: 'gift-certificate:' + row.id },
      }),
    ).toBe(1);
  });
  it('serializes concurrent payment and refund deliveries and never leaves a redeemable gift', async () => {
    const { row, intent, session } = await order();
    const refund = {
      object: 'charge',
      id: 'ch_' + randomUUID(),
      payment_intent: intent,
      livemode: false,
      currency: 'usd',
      amount: row.amountCents,
      amount_refunded: row.amountCents,
      refunded: true,
    };
    const results = await Promise.all([
      post('checkout.session.completed', session),
      post('charge.refunded', refund),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(
      (
        await db.giftCertificateOrder.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).status,
    ).toBe('HOLD');
    expect(
      await db.emailMessage.count({
        where: { dedupeKey: 'gift-certificate:' + row.id, status: 'QUEUED' },
      }),
    ).toBe(0);
    expect(
      await db.paymentRecord.findUniqueOrThrow({
        where: { stripePaymentIntentId: intent },
      }),
    ).toMatchObject({
      status: 'REFUNDED',
      refundedAmountCents: row.amountCents,
    });
  });

  it('delivers the PDF via the approved receipt and recovers a temporary send error idempotently', async () => {
    const started = new Date();
    vi.stubEnv('EMAIL_DELIVERY_ENABLED', 'true');
    vi.stubEnv('EMAIL_DELIVERY_RESUME_AT', started.toISOString());
    vi.stubEnv('EMAIL_FROM', 'studio@example.org');
    vi.stubEnv('RESEND_API_KEY', 're_local_unused');
    vi.stubEnv('JOB_SECRET', 'local-job');
    await db.emailTemplateReview.deleteMany({
      where: { template: 'GIFT_CERTIFICATE_PURCHASED' },
    });
    await db.emailTemplateReview.upsert({
      where: { template: 'PAYMENT_RECEIPT' },
      update: { revision: '2026-07-27-v3' },
      create: {
        template: 'PAYMENT_RECEIPT',
        revision: '2026-07-27-v3',
        approvedById: 'local-tester',
        approvedByEmail: 'studio@example.org',
      },
    });
    const { row, session } = await order();
    expect((await post('checkout.session.completed', session)).status).toBe(
      200,
    );
    const job = (await import('@/app/api/jobs/email/route')).POST;
    const request = () =>
      new Request('http://localhost/api/jobs/email', {
        method: 'POST',
        headers: { authorization: 'Bearer local-job' },
      });
    deliver.mockRejectedValueOnce(
      new Error('Mock provider temporarily unavailable'),
    );
    expect((await job(request())).status).toBe(200);
    const queued = await db.emailMessage.findUniqueOrThrow({
      where: { dedupeKey: 'gift-certificate:' + row.id },
    });
    expect(queued).toMatchObject({
      template: 'PAYMENT_RECEIPT',
      to: 'taylor@example.org',
      status: 'FAILED',
    });
    await db.emailMessage.update({
      where: { id: queued.id },
      data: { updatedAt: new Date(Date.now() - 11 * 60 * 1000) },
    });
    expect((await job(request())).status).toBe(200);
    expect(deliver).toHaveBeenCalledTimes(2);
    for (const call of deliver.mock.calls)
      expect(call).toMatchObject([
        {
          to: ['taylor@example.org'],
          attachments: [
            {
              filename: 'Rhyze-Gift-Certificate.pdf',
              contentType: 'application/pdf',
            },
          ],
        },
        { idempotencyKey: 'gift-delivery/' + queued.id },
      ]);
    expect(
      (await db.emailMessage.findUniqueOrThrow({ where: { id: queued.id } }))
        .status,
    ).toBe('SENT');
  });
  it('opens public guest checkout through the site and restarts only provider-confirmed unpaid expirations', async () => {
    vi.stubEnv('EMAIL_DELIVERY_ENABLED', 'true');
    vi.stubEnv('EMAIL_DELIVERY_RESUME_AT', '');
    vi.stubEnv('EMAIL_FROM', 'studio@example.org');
    vi.stubEnv('RESEND_API_KEY', 're_local_unused');
    await db.emailTemplateReview.upsert({
      where: { template: 'PAYMENT_RECEIPT' },
      update: { revision: '2026-07-27-v3' },
      create: {
        template: 'PAYMENT_RECEIPT',
        revision: '2026-07-27-v3',
        approvedById: 'local-tester',
        approvedByEmail: 'studio@example.org',
      },
    });
    const stripe = (await import('@/lib/payments/stripe')).getStripe();
    const open = {
      id: 'cs_' + randomUUID(),
      status: 'open',
      payment_status: 'unpaid',
      url: 'https://checkout.stripe.com/pay/test',
    } as Stripe.Checkout.Session;
    const create = vi
      .spyOn(stripe.checkout.sessions, 'create')
      .mockResolvedValue(open as Stripe.Response<Stripe.Checkout.Session>);
    const retrieve = vi.spyOn(stripe.checkout.sessions, 'retrieve');
    const route = (await import('@/app/api/gift-certificates/checkout/route'))
      .POST;
    const input = {
      requestKey: randomUUID(),
      packageId: 'event',
      buyerName: 'Taylor',
      buyerEmail: 'taylor@example.org',
      buyerPhone: '(973) 555-0101',
      recipientName: 'Jordan',
      recipientPhone: '9735550110',
      delivery: 'email',
    };
    const call = (value: object, origin = 'http://localhost:3001') =>
      route(
        new Request('http://localhost:3001/api/gift-certificates/checkout', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(value),
        }),
      );
    expect((await call(input, 'http://other.example')).status).toBe(403);
    expect((await call({ ...input, amount: 1 })).status).toBe(400);
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'c'.repeat(24));
    vi.stubEnv('RHYZE_FINANCIAL_SOURCE_SHA', 'b'.repeat(40));
    expect((await call(input)).status).toBe(503);
    expect(create).not.toHaveBeenCalled();
    expect(await db.giftCertificateOrder.count({ where: { requestKey: input.requestKey } })).toBe(0);
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'a'.repeat(24));
    await db.$executeRaw`UPDATE "FinancialRelease" SET "enabledDeployId" = NULL, "sourceSha" = NULL,
      "evidenceHash" = NULL, "activatedAt" = NULL WHERE id = 'rhyze'`;
    try {
      expect((await call(input)).status).toBe(503);
      expect(create).not.toHaveBeenCalled();
      expect(await db.giftCertificateOrder.count({ where: { requestKey: input.requestKey } })).toBe(0);
    } finally {
      await db.$executeRaw`UPDATE "FinancialRelease" SET "enabledDeployId" = repeat('a', 24), "sourceSha" = repeat('b', 40),
        "evidenceHash" = repeat('e', 64), "activatedAt" = now() WHERE id = 'rhyze'`;
    }
    expect((await call(input)).status).toBe(200);
    expect(create).toHaveBeenCalledOnce();
    retrieve.mockResolvedValue({
      ...open,
      status: 'complete',
      payment_status: 'paid',
      url: null,
    } as Stripe.Response<Stripe.Checkout.Session>);
    const paid = await call(input);
    expect(paid.status).toBe(409);
    expect(await paid.json()).toMatchObject({ restartable: false });
    retrieve.mockResolvedValue({
      ...open,
      status: 'expired',
      url: null,
    } as Stripe.Response<Stripe.Checkout.Session>);
    const expired = await call(input);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ restartable: true });
    vi.stubEnv('EMAIL_DELIVERY_RESUME_AT', '2099-01-01T00:00:00.000Z');
    expect((await call({ ...input, requestKey: randomUUID() })).status).toBe(
      503,
    );
    expect(create).toHaveBeenCalledOnce();
  });
  it('serializes a member claim against a concurrent adjustment', async () => {
    const { row, intent, session } = await order();
    const issued = vi.spyOn(
      await import('@/lib/gift-certificates/secrets'),
      'issueGiftCredentials',
    );
    expect((await post('checkout.session.completed', session)).status).toBe(
      200,
    );
    const code = issued.mock.results[0].value.code;
    const member = await db.user.create({
      data: {
        email: randomUUID() + '@example.org',
        memberProfile: { create: { phone: row.recipientPhone } },
      },
    });
    const input = { actorId: member.id, memberId: member.id, code };
    const { previewGiftClaim, confirmGiftClaim } =
      await import('@/lib/gift-certificates/redemption');
    const preview = await db.$transaction((tx) => previewGiftClaim(tx, input));
    const [claim, refund] = await Promise.allSettled([
      db.$transaction((tx) =>
        confirmGiftClaim(tx, input, preview.confirmation),
      ),
      post('charge.refunded', {
        object: 'charge',
        id: 'ch_' + randomUUID(),
        payment_intent: intent,
        livemode: false,
        currency: 'usd',
        amount: row.amountCents,
        amount_refunded: row.amountCents,
        refunded: true,
      }),
    ]);
    expect(refund).toMatchObject({
      status: 'fulfilled',
      value: { status: 200 },
    });
    const final = await db.giftCertificateOrder.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(final.status).toBe('HOLD');
    if (claim.status === 'fulfilled') expect(final.claimedById).toBe(member.id);
    else expect(final.claimedAt).toBeNull();
    expect(
      await db.creditAccount.count({
        where: { userId: member.id, validUntil: { gt: new Date() } },
      }),
    ).toBe(0);
  });
});
