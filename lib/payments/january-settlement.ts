import type { Prisma, Purchase } from '@prisma/client';
import type Stripe from 'stripe';
import { isJanuaryPurchase } from '@/lib/domain/discounts/january-intro';
import { invalidIntroSource } from '@/lib/domain/discounts/tier-checkout';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { getStripe } from './stripe';

const identity = (value: unknown) =>
  typeof value === 'string'
    ? value
    : value &&
        typeof value === 'object' &&
        'id' in value &&
        typeof value.id === 'string'
      ? value.id
      : null;

function reconcile(reason: string): never {
  // The webhook retains the signed event and error, does not acknowledge the
  // payment as processed and retries. Never grant access or overwrite a quote.
  throw Error('January membership payment needs reconciliation: ' + reason);
}

type InvoiceAction = {
  customerId: string | null;
  subscriptionId: string | null;
  purchaseId: string | null;
  paymentIntentId: string | null;
  billingReason: string;
  invoiceId: string;
  occurredAt: Date;
};

// Checkout and invoice webhooks can arrive in either order. Only the paid
// invoice plus the corresponding completed Stripe session can grant access.
export async function verifyJanuaryInvoice(
  tx: Prisma.TransactionClient,
  original: Purchase,
  invoice: Stripe.Invoice,
  action: InvoiceAction,
  linked: {
    id: string;
    productId: string;
    userId: string;
    stripeSubscriptionId: string | null;
  } | null,
) {
  const quote = original.discountQuote;
  if (!isJanuaryPurchase(quote)) return null;
  if (
    !action.customerId ||
    !action.subscriptionId ||
    (action.purchaseId && action.purchaseId !== original.id)
  )
    reconcile('invoice ownership');
  const expectedCustomer = await tx.user.findUniqueOrThrow({
    where: { id: original.userId },
    select: { stripeCustomerId: true },
  });
  if (
    expectedCustomer.stripeCustomerId &&
    action.customerId !== expectedCustomer.stripeCustomerId
  )
    reconcile('customer changed');
  const discounts = invoice.total_discount_amounts ?? [];
  if (linked) {
    if (
      linked.userId !== original.userId ||
      linked.stripeSubscriptionId !== action.subscriptionId
    )
      reconcile('subscription changed');
    if (action.billingReason === 'subscription_create') {
      const first = await tx.paymentRecord.findUnique({
        where: { stripeInvoiceId: invoice.id },
      });
      if (
        first?.membershipId !== linked.id ||
        first.purchaseId !== original.id ||
        first.amountCents !== quote.amountCents
      )
        reconcile('unexpected initial invoice');
    } else if (
      linked.productId === original.productId &&
      action.billingReason === 'subscription_cycle' &&
      discounts.some((d) => d.amount === quote.discountCents)
    ) {
      reconcile('possible repeated intro discount');
    }
    return null;
  }
  const line = invoice.lines.data[0];
  const paid = invoice.status_transitions?.paid_at;
  const meta =
    invoice.parent?.subscription_details?.metadata ?? invoice.metadata;
  if (
    !action.paymentIntentId ||
    action.billingReason !== 'subscription_create' ||
    action.purchaseId !== original.id ||
    meta?.userId !== original.userId ||
    meta.productId !== original.productId ||
    invoice.status !== 'paid' ||
    !paid ||
    !original.policyAcceptedAt ||
    paid < Math.floor(+original.policyAcceptedAt / 1000) ||
    paid >= Date.parse(quote.validUntil) / 1000 ||
    invoice.lines.has_more ||
    invoice.lines.data.length !== 1 ||
    !line ||
    line.quantity !== 1 ||
    line.period.start >= line.period.end ||
    identity(line.pricing?.price_details?.price) !== quote.stripePriceId ||
    invoice.currency !== 'usd' ||
    invoice.subtotal !== quote.priceCents ||
    invoice.total !== quote.amountCents ||
    invoice.amount_paid !== quote.amountCents ||
    invoice.amount_due !== quote.amountCents ||
    discounts.length !== 1 ||
    discounts[0].amount !== quote.discountCents ||
    quote.priceCents - quote.discountCents !== quote.amountCents ||
    original.amountCents !== quote.amountCents ||
    quote.productId !== original.productId ||
    original.discountCents !== quote.discountCents ||
    !isJanuaryPurchase(original.policyAcceptance) ||
    original.policyAcceptance.introPurchaseId !== quote.introPurchaseId ||
    original.policyAcceptance.priceCents !== quote.priceCents ||
    original.policyAcceptance.amountCents !== quote.amountCents ||
    original.policyAcceptance.productId !== quote.productId ||
    original.policyAcceptance.stripePriceId !== quote.stripePriceId ||
    original.policyAcceptance.validUntil !== quote.validUntil ||
    original.policyAcceptance.discountCents !== quote.discountCents ||
    !('minimumMonths' in original.policyAcceptance) ||
    original.policyAcceptance.minimumMonths !== 3 ||
    !('autoRenew' in original.policyAcceptance) ||
    original.policyAcceptance.autoRenew !== true
  )
    reconcile('initial invoice differs from accepted terms');
  if (!original.stripeCheckoutSessionId) reconcile('checkout identity pending');
  const session = await getStripe().checkout.sessions.retrieve(
    original.stripeCheckoutSessionId,
    {},
    { timeout: 2000, maxNetworkRetries: 0 },
  );
  if (
    session.id !== original.stripeCheckoutSessionId ||
    session.livemode !== invoice.livemode ||
    session.mode !== 'subscription' ||
    session.status !== 'complete' ||
    session.payment_status !== 'paid' ||
    session.client_reference_id !== original.id ||
    session.metadata?.purchaseId !== original.id ||
    session.metadata.introPurchaseId !== quote.introPurchaseId ||
    session.metadata.userId !== original.userId ||
    session.metadata.productId !== original.productId ||
    session.currency !== 'usd' ||
    identity(session.subscription) !== action.subscriptionId ||
    identity(session.customer) !== action.customerId ||
    (session.invoice && identity(session.invoice) !== invoice.id) ||
    session.amount_subtotal !== quote.priceCents ||
    session.amount_total !== quote.amountCents ||
    session.total_details?.amount_discount !== quote.discountCents
  )
    reconcile('checkout receipt mismatch');
  await lockMembershipEntitlements(tx, original.userId);
  await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id IN (${original.id},${quote.introPurchaseId}) ORDER BY id FOR UPDATE`;
  const fresh = await tx.purchase.findUniqueOrThrow({
    where: { id: original.id },
  });
  await tx.$queryRaw`SELECT id FROM "PaymentRecord" WHERE "purchaseId"=${quote.introPurchaseId}
    OR "stripePaymentIntentId"=(SELECT "stripePaymentIntentId" FROM "Purchase" WHERE id=${quote.introPurchaseId})
    ORDER BY id FOR UPDATE`;
  const [admission] = await tx.$queryRaw<
    { params: Stripe.Checkout.SessionCreateParams }[]
  >`SELECT params FROM "DiscountCheckoutAdmission"
    WHERE "purchaseId"=${original.id} AND "userId"=${original.userId} AND "sessionId"=${session.id}`;
  const coupon = admission?.params?.discounts?.[0]?.coupon;
  if (
    !coupon ||
    session.discounts?.length !== 1 ||
    identity(session.discounts[0].coupon) !== coupon ||
    (admission.params.customer &&
      admission.params.customer !== action.customerId) ||
    fresh.status !== 'PENDING' ||
    fresh.stripeCheckoutSessionId !== session.id ||
    (await invalidIntroSource(tx, original.userId, quote, action.occurredAt)) ||
    (await tx.membership.findFirst({
      where: {
        userId: original.userId,
        product: { billingInterval: { not: 'ONE_TIME' } },
      },
      select: { id: true },
    }))
  )
    reconcile('intro funding or reservation changed');
  return session;
}

// A delayed invoice can follow the hourly charge import. Reuse its receipt
// only when the verified invoice and the imported charge identify one payment.
export async function matchJanuaryReceipt(
  tx: Prisma.TransactionClient,
  purchase: Purchase,
  membershipId: string,
  action: InvoiceAction & { amountCents: number; currency: string },
) {
  const intent = action.paymentIntentId;
  if (!intent) {
    if (action.billingReason === 'subscription_create')
      reconcile('missing payment identity');
    return;
  }
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "PaymentRecord"
    WHERE "stripePaymentIntentId"=${intent} OR "stripeInvoiceId"=${action.invoiceId}
    ORDER BY id FOR UPDATE`;
  if (!rows.length) return;
  if (rows.length !== 1) reconcile('conflicting payment identities');
  const row = await tx.paymentRecord.findUniqueOrThrow({
    where: { id: rows[0].id },
  });
  if (
    row.amountCents !== action.amountCents ||
    row.currency !== action.currency ||
    row.refundedAmountCents ||
    !action.customerId ||
    row.stripeCustomerId !== action.customerId ||
    (row.userId && row.userId !== purchase.userId) ||
    row.bookingId ||
    row.commerceOrderId ||
    (row.stripeCheckoutSessionId &&
      row.stripeCheckoutSessionId !== purchase.stripeCheckoutSessionId)
  )
    reconcile('conflicting charge');
  const sameInvoice =
    row.stripeInvoiceId === action.invoiceId &&
    row.membershipId === membershipId &&
    row.stripeSubscriptionId === action.subscriptionId &&
    row.userId === purchase.userId &&
    row.kind === 'MEMBERSHIP_RENEWAL';
  // A failure notice records the invoice before its purchase is linked.
  // Stripe may retry it with another intent. Sync may already have marked
  // the same intent successful. Never move a paid intent to a different charge.
  if (
    sameInvoice &&
    action.billingReason === 'subscription_cycle' &&
    (!row.purchaseId || row.purchaseId === purchase.id) &&
    (row.status === 'FAILED' ||
      (row.status === 'SUCCEEDED' && row.stripePaymentIntentId === intent))
  ) {
    if (!row.purchaseId || row.stripePaymentIntentId !== intent) {
      await tx.paymentRecord.update({
        where: { id: row.id },
        data: {
          purchaseId: purchase.id,
          stripePaymentIntentId: intent,
        },
      });
    }
    return;
  }
  if (row.stripePaymentIntentId !== intent || row.status !== 'SUCCEEDED')
    reconcile('conflicting payment state');
  if (sameInvoice && row.purchaseId === purchase.id) return;
  if (
    row.stripeInvoiceId ||
    row.purchaseId ||
    row.membershipId ||
    row.stripeSubscriptionId ||
    row.kind !== 'PRODUCT_PURCHASE' ||
    !row.stripeEventId.startsWith('stripe-sync-charge-')
  )
    reconcile('receipt already allocated');
  await tx.paymentRecord.update({
    where: { id: row.id },
    data: {
      kind: 'MEMBERSHIP_RENEWAL',
      userId: purchase.userId,
      purchaseId: purchase.id,
      membershipId,
      stripeInvoiceId: action.invoiceId,
      stripeSubscriptionId: action.subscriptionId,
    },
  });
}
