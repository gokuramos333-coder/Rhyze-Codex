import type { Prisma, Product, Purchase } from '@prisma/client';
import { isProductAvailable } from '@/lib/catalog/product-availability';
import {
  INTRO_ACCOUNT_PREFIX,
  INTRO_PRODUCT_IDS,
  introWindow,
} from '@/lib/domain/bookings/two-week-intro';

const START = Date.parse('2027-01-01T05:00:00Z');
export const JANUARY_END = Date.parse('2027-02-01T05:00:00Z');
const LAST_EXPIRY = Date.parse('2027-02-14T05:00:00Z');
const VERSION = 'january-intro-2027-v1';
const introPrices = new Map([
  ['intro-three-classes', 3900],
  ['intro-unlimited-two-weeks', 6900],
]);
type Db = Prisma.TransactionClient;

export function januaryTier(product: Product) {
  return (
    product.isPublic &&
    product.billingInterval === 'MONTHLY' &&
    ['LIMITED_MEMBERSHIP', 'MONTHLY_UNLIMITED', 'VIP'].includes(product.kind) &&
    ['elevate', 'ritual', 'vip-access-pass'].includes(product.slug)
  );
}

// A charge import can record a reversal before the purchase webhook arrives.
// Inspect both possible links, including an import with no purchase ID yet.
export async function introFundingConflict(
  db: Db,
  userId: string,
  source: Pick<Purchase, 'id' | 'stripePaymentIntentId' | 'amountCents'>,
) {
  const rows = await db.paymentRecord.findMany({
    where: {
      OR: [
        { purchaseId: source.id },
        ...(source.stripePaymentIntentId
          ? [{ stripePaymentIntentId: source.stripePaymentIntentId }]
          : []),
      ],
    },
    select: {
      userId: true,
      purchaseId: true,
      amountCents: true,
      currency: true,
      status: true,
      refundedAmountCents: true,
      stripePaymentIntentId: true,
      bookingId: true,
      commerceOrderId: true,
      membershipId: true,
    },
  });
  return rows.some(
    (r) =>
      r.status !== 'SUCCEEDED' ||
      r.refundedAmountCents !== 0 ||
      r.amountCents !== source.amountCents ||
      r.currency !== 'usd' ||
      r.bookingId ||
      r.commerceOrderId ||
      r.membershipId ||
      (r.userId && r.userId !== userId) ||
      (r.purchaseId && r.purchaseId !== source.id) ||
      (source.stripePaymentIntentId &&
        r.stripePaymentIntentId &&
        r.stripePaymentIntentId !== source.stripePaymentIntentId),
  );
}

// A booked intro has a studio-local start and end. Remaining visits do not
// affect this offer, including after a client uses their third class.
export async function januaryIntro(db: Db, userId: string, now = new Date()) {
  if (+now < START || +now >= LAST_EXPIRY) return null;
  const account = await db.creditAccount.findFirst({
    where: {
      userId,
      id: { startsWith: INTRO_ACCOUNT_PREFIX },
      validFrom: { gte: new Date(START), lt: new Date(JANUARY_END), lte: now },
      validUntil: { gt: now },
      sourcePurchase: {
        userId,
        productId: { in: INTRO_PRODUCT_IDS },
        status: 'PAID',
        paidAt: { not: null },
        currency: 'usd',
        refundedAmountCents: 0,
        discountCents: 0,
      },
    },
    select: {
      id: true,
      validFrom: true,
      validUntil: true,
      sourcePurchase: {
        select: {
          id: true,
          productId: true,
          amountCents: true,
          stripePaymentIntentId: true,
        },
      },
    },
  });
  const source = account?.sourcePurchase;
  if (
    !source ||
    !account.validUntil ||
    account.id !== INTRO_ACCOUNT_PREFIX + source.id ||
    source.amountCents !== introPrices.get(source.productId) ||
    (await introFundingConflict(db, userId, source))
  )
    return null;
  const window = introWindow(account.validFrom);
  if (
    +window.validFrom !== +account.validFrom ||
    +window.validUntil !== +account.validUntil
  )
    return null;
  // Retain redemption history even on cancellation or a later refund.
  if (
    (await db.membership.findFirst({
      where: { userId, product: { billingInterval: { not: 'ONE_TIME' } } },
      select: { id: true },
    })) ||
    (await db.purchase.findFirst({
      where: {
        userId,
        product: { billingInterval: { not: 'ONE_TIME' } },
        status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      },
      select: { id: true },
    }))
  )
    return null;
  return {
    introPurchaseId: source.id,
    discountCents: source.amountCents,
    validUntil: account.validUntil,
  };
}

export const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
  });

export function januaryOffer(
  intro: Awaited<ReturnType<typeof januaryIntro>>,
  product: Product,
) {
  if (
    !intro ||
    !januaryTier(product) ||
    !product.stripePriceId ||
    product.priceCents <= intro.discountCents
  )
    return null;
  const amountCents = product.priceCents - intro.discountCents;
  const quote = {
    purpose: VERSION,
    productId: product.id,
    stripePriceId: product.stripePriceId,
    introPurchaseId: intro.introPurchaseId,
    validUntil: intro.validUntil.toISOString(),
    currency: 'usd',
    duration: 'once',
    priceCents: product.priceCents,
    discountCents: intro.discountCents,
    amountCents,
  };
  const terms =
    'I agree to a 3-month commitment to an auto-renewing membership. I pay ' +
    dollars(amountCents) +
    ' today, then ' +
    dollars(product.priceCents) +
    ' each month. My membership continues monthly after 3 months until canceled.';
  // This is a stale-form check only. Eligibility and prices are always recomputed.
  const reference = [
    VERSION,
    quote.introPurchaseId,
    product.id,
    quote.priceCents,
    quote.discountCents,
    quote.validUntil,
  ].join(':');
  return {
    quote,
    reference,
    policy: {
      version: VERSION,
      minimumMonths: 3,
      autoRenew: true,
      terms,
      ...quote,
    },
  };
}

export type JanuaryOffer = NonNullable<ReturnType<typeof januaryOffer>>;

export function isJanuaryPurchase(
  quote: unknown,
): quote is JanuaryOffer['quote'] {
  return (
    !!quote &&
    typeof quote === 'object' &&
    'purpose' in quote &&
    quote.purpose === VERSION &&
    'priceCents' in quote &&
    typeof quote.priceCents === 'number' &&
    'discountCents' in quote &&
    typeof quote.discountCents === 'number' &&
    'introPurchaseId' in quote &&
    typeof quote.introPurchaseId === 'string' &&
    'validUntil' in quote &&
    typeof quote.validUntil === 'string' &&
    'stripePriceId' in quote &&
    typeof quote.stripePriceId === 'string' &&
    'amountCents' in quote &&
    typeof quote.amountCents === 'number' &&
    'productId' in quote &&
    typeof quote.productId === 'string' &&
    'duration' in quote &&
    quote.duration === 'once' &&
    'currency' in quote &&
    quote.currency === 'usd'
  );
}

export function isJanuaryCheckout(code: string) {
  return (
    code.startsWith('accept:' + VERSION + ':') ||
    code.startsWith('standard:' + VERSION + ':')
  );
}

export async function recheckJanuaryOffer(
  db: Db,
  userId: string,
  expected: JanuaryOffer,
) {
  const product = await db.product.findUniqueOrThrow({
    where: { id: expected.quote.productId },
  });
  const current = januaryOffer(await januaryIntro(db, userId), product);
  if (
    !isProductAvailable(product) ||
    current?.reference !== expected.reference ||
    current.quote.stripePriceId !== expected.quote.stripePriceId ||
    Date.now() >= Date.parse(current.quote.validUntil)
  ) {
    throw Error('January offer changed. Review the plan again.');
  }
}
