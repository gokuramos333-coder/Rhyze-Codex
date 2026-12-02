import type { PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import { z } from 'zod';
import {
  giftContents,
  giftPackages,
} from '@/components/holiday-offers/packages';
import { normalizeFriendPhone } from '@/lib/payments/black-friday-new-friend';
import { buildCheckoutWalletParameters } from '@/lib/payments/checkout-config';
import { assertFinancialSubmission, withFinancialRelease } from '@/lib/payments/financial-release';

const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const phone = z
  .string()
  .trim()
  .max(30)
  .transform((value, context) => {
    const normalized = normalizeFriendPhone(value);
    if (normalized) return normalized;
    context.addIssue({
      code: 'custom',
      message: 'Enter a valid phone number.',
    });
    return z.NEVER;
  });
const address = z
  .string()
  .trim()
  .max(150)
  .regex(/^[^\p{Cc}\p{Cf}]*$/u)
  .optional();

export const guestGiftOrder = z
  .object({
    requestKey: z.uuid(),
    packageId: z.enum(['full-studio', 'event', 'studio-sampler']),
    buyerName: name,
    buyerEmail: z
      .email()
      .max(254)
      .transform((value) => value.toLowerCase()),
    buyerPhone: phone,
    recipientName: name,
    recipientPhone: phone,
    delivery: z.enum(['email', 'buyer', 'recipient']),
    street: address,
    city: address,
    state: address,
    zip: address,
  })
  .strict()
  .refine(
    (value) =>
      value.delivery === 'email' ||
      Boolean(value.street && value.city && value.state && value.zip),
    'Enter the complete mailing address.',
  );

export class GiftCheckoutConflict extends Error {
  constructor(
    message: string,
    readonly restartable = false,
  ) {
    super(message);
  }
}

function confirmedExpired(session: Stripe.Checkout.Session) {
  return session.status === 'expired' && session.payment_status === 'unpaid';
}

export async function createGiftCheckout(
  db: PrismaClient,
  stripe: Stripe,
  input: z.infer<typeof guestGiftOrder>,
  origin: string,
) {
  const gift = giftPackages.find((item) => item.id === input.packageId)!;
  const shipping = (value?: string) =>
    input.delivery === 'email' ? null : value || null;
  const details = {
    buyerName: input.buyerName,
    buyerEmail: input.buyerEmail,
    buyerPhone: input.buyerPhone,
    recipientName: input.recipientName,
    recipientPhone: input.recipientPhone,
    packageId: gift.id,
    delivery: input.delivery,
    street: shipping(input.street),
    city: shipping(input.city),
    state: shipping(input.state),
    zip: shipping(input.zip),
  };
  // Commit the order ID before Stripe can accept a session. A retry keeps the same idempotency key.
  const order = await withFinancialRelease(db, tx => tx.giftCertificateOrder.upsert({
    where: { requestKey: input.requestKey },
    update: {},
    create: {
      ...details,
      requestKey: input.requestKey,
      amountCents: gift.price * 100,
      months: gift.months,
      classCount: gift.classes,
      eventCount: gift.events,
    },
  }));
  if (
    Object.entries(details).some(
      ([key, value]) => order[key as keyof typeof details] !== value,
    )
  ) {
    const expired =
      order.status === 'PENDING' && order.stripeSessionId
        ? confirmedExpired(
            await stripe.checkout.sessions.retrieve(order.stripeSessionId),
          )
        : false;
    throw new GiftCheckoutConflict(
      expired
        ? 'The previous checkout expired. You can start a new checkout.'
        : 'The original checkout has different details. Check the buyer’s email or contact the studio.',
      expired,
    );
  }
  if (order.status !== 'PENDING')
    throw new GiftCheckoutConflict(
      'This order has already been processed. Check the buyer’s email.',
    );
  // Stripe retains idempotency keys for at least 24 hours. Never issue a second
  // session for an old, unbound attempt that may already have accepted a payment.
  if (
    !order.stripeSessionId &&
    Date.now() - order.createdAt.getTime() >= 23 * 60 * 60 * 1000
  ) {
    throw new GiftCheckoutConflict(
      'Please contact the studio to verify this earlier checkout before buying again.',
    );
  }
  const metadata = { giftCertificateOrderId: order.id };
  const params: Stripe.Checkout.SessionCreateParams = {
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: order.buyerEmail,
    client_reference_id: order.id,
    metadata,
    payment_intent_data: { metadata },
    ...buildCheckoutWalletParameters(),
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: order.amountCents,
          product_data: {
            name: 'Rhyze Gift Certificate · ' + gift.name,
            description: giftContents(gift),
          },
        },
      },
    ],
    success_url: origin + '/gift-certificates?purchase=success',
    cancel_url: origin + '/gift-certificates?purchase=cancelled',
  };
  const session = await withFinancialRelease(db, async (tx, deadline) => {
    const options = { timeout: 10000, maxNetworkRetries: 0 };
    if (order.stripeSessionId) return stripe.checkout.sessions.retrieve(order.stripeSessionId, {}, options);
    await assertFinancialSubmission(tx, deadline);
    const created = await stripe.checkout.sessions.create(params, { ...options, idempotencyKey: 'gift-checkout:' + order.id });
    await tx.giftCertificateOrder.updateMany({
      where: { id: order.id, stripeSessionId: null },
      data: { stripeSessionId: created.id },
    });
    return created;
  });
  if (confirmedExpired(session))
    throw new GiftCheckoutConflict(
      'The previous checkout expired. You can start a new checkout.',
      true,
    );
  if (!session.url || session.status !== 'open')
    throw new GiftCheckoutConflict(
      'This checkout has ended. Check the buyer’s email or contact the studio.',
    );
  return { url: session.url };
}
