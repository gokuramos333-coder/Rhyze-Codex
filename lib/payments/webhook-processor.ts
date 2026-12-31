import { matchJanuaryReceipt, verifyJanuaryInvoice } from './january-settlement';
import { fulfillGiftCheckout } from '@/lib/gift-certificates/fulfillment';
import { dollars, isJanuaryPurchase } from '@/lib/domain/discounts/january-intro';
import { INTRO_ACCOUNT_PREFIX, isNewIntro, isSevenDayFlyer } from '@/lib/domain/bookings/two-week-intro';
import { isTwoWeekIntroEligible, introClientAccounts } from '@/lib/domain/bookings/intro-entitlement';
import { recordIntroWithoutAccess } from '@/lib/payments/intro-payment-return';
import { bindEventPayment, retainedEventAdjustment, type EventCaptureProof } from './event-capture-evidence';
import { lockCheckoutEvidence } from './black-friday-checkout';
import { specialEventIdentity } from './black-friday-new-friend';
import { preserveApprovedRecurringService } from '@/lib/payments/refund-recurring-callback';
import { financialLock, financialLedgerLock } from '@/lib/payments/refund-review';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { processBlackFridayEvent } from './black-friday-webhook';
import { completeWaitlistBooking } from '@/lib/domain/bookings/waitlist';
import { grantVipEventCredit } from '@/lib/domain/credits/grant-vip-event-credit';
import { vipMonthlyBenefitWindowForDate } from '@/lib/domain/credits/vip-monthly-benefits';
import { queuePaymentFailureEmail } from '@/lib/notifications/payment-failure';
import { fulfillClassTicket } from '@/lib/payments/class-ticket-fulfillment';
import { classTicketBinding, classTicketCreditTerms, classTicketFulfillment } from '@/lib/payments/class-ticket';
import type Stripe from 'stripe';
import type { MembershipStatus, Prisma } from '@prisma/client';
import { queueEmail } from '@/lib/notifications/email-queue';
import { commissionCentsForProduct } from '@/lib/domain/referrals/referral-service';
import { renewalCreditReset } from '@/lib/domain/credits/membership-renewal';
import { processSombleRecoveryEvent } from '@/lib/payments/somble-recovery-webhook';
import { processMembershipPlanChangeEvent } from '@/lib/payments/membership-plan-change-webhook';
import { assertStripeObjectMode } from '@/lib/payments/stripe-mode';

type StripeObject = Record<string, any>;

export function creditGrantForPayment(
  product: { billingInterval: string; includedCredits: number | null },
  payment: 'CHECKOUT' | 'INVOICE',
) {
  if (!product.includedCredits) return null;
  if (payment === 'CHECKOUT')
    return product.billingInterval === 'ONE_TIME'
      ? product.includedCredits
      : null;
  return product.billingInterval === 'ONE_TIME'
    ? null
    : product.includedCredits;
}

function idOf(value: unknown) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value)
    return String(value.id);
  return null;
}

function invoiceSubscriptionId(invoice: StripeObject) {
  return (
    idOf(invoice.subscription) ||
    idOf(invoice.parent?.subscription_details?.subscription)
  );
}

function invoicePurchaseId(invoice: StripeObject) {
  return (
    invoice.parent?.subscription_details?.metadata?.purchaseId ||
    invoice.metadata?.purchaseId ||
    null
  );
}

function invoicePaymentIntentId(invoice: StripeObject) {
  const payment = invoice.payments?.data?.find(
    (entry: StripeObject) => entry.payment?.type === 'payment_intent',
  );
  return idOf(payment?.payment?.payment_intent) || idOf(invoice.payment_intent);
}

function invoicePeriodEnd(invoice: StripeObject, fallback: number) {
  return eventDate(invoice.lines?.data?.[0]?.period?.end, fallback);
}

function eventDate(seconds: unknown, fallback: number) {
  return new Date((typeof seconds === 'number' ? seconds : fallback) * 1000);
}

export function stripeMembershipStatus(status: string): MembershipStatus {
  if (status === 'trialing') return 'TRIALING';
  if (status === 'active') return 'ACTIVE';
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete')
    return 'PAST_DUE';
  if (status === 'paused') return 'PAUSED';
  if (status === 'incomplete_expired') return 'EXPIRED';
  return 'CANCELLED';
}

export function deriveStripeEventAction(event: Stripe.Event) {
  const object = event.data.object as unknown as StripeObject;
  if (
    event.type === 'checkout.session.completed' &&
    object.payment_status &&
    object.payment_status !== 'paid' &&
    object.payment_status !== 'no_payment_required'
  ) {
    return { type: 'IGNORE' as const };
  }
  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.async_payment_succeeded'
  ) {
    return {
      type: 'CHECKOUT_PAID' as const,
      sessionId: String(object.id),
      purchaseId: object.metadata?.purchaseId || null,
      commerceOrderId: object.metadata?.commerceOrderId || null,
      customerId: idOf(object.customer),
      paymentIntentId: idOf(object.payment_intent),
      subscriptionId: idOf(object.subscription),
      amountCents: Number.isSafeInteger(object.amount_total) && object.amount_total >= 0 ? Number(object.amount_total) : null,
      currency: typeof object.currency === 'string' && /^[a-z]{3}$/i.test(object.currency) ? object.currency.toLowerCase() : null,
      customerName:
        object.customer_details?.name || object.metadata?.customerName || null,
      customerEmail:
        object.customer_details?.email ||
        object.customer_email ||
        object.metadata?.customerEmail ||
        null,
      occurredAt: eventDate(event.created, event.created),
    };
  }
  if (event.type === 'checkout.session.async_payment_failed') {
    return {
      type: 'CHECKOUT_FAILED' as const,
      purchaseId: object.metadata?.purchaseId || null,
      commerceOrderId: object.metadata?.commerceOrderId || null,
      occurredAt: eventDate(object.created, event.created),
    };
  }
  if (event.type === 'invoice.paid') {
    return {
      type: 'INVOICE_PAID' as const,
      invoiceId: String(object.id),
      subscriptionId: invoiceSubscriptionId(object),
      purchaseId: invoicePurchaseId(object),
      customerId: idOf(object.customer),
      paymentIntentId: invoicePaymentIntentId(object),
      amountCents: Number(object.amount_paid || 0),
      currency: String(object.currency || 'usd'),
      billingReason: String(object.billing_reason || ''),
      occurredAt: eventDate(object.status_transitions?.paid_at, event.created),
      currentPeriodEnd: invoicePeriodEnd(object, event.created),
    };
  }
  if (event.type === 'invoice.payment_failed') {
    return {
      type: 'INVOICE_FAILED' as const,
      invoiceId: String(object.id),
      subscriptionId: invoiceSubscriptionId(object),
      purchaseId: invoicePurchaseId(object),
      customerId: idOf(object.customer),
      paymentIntentId: invoicePaymentIntentId(object),
      amountCents: Number(object.amount_due || 0),
      currency: String(object.currency || 'usd'),
      occurredAt: eventDate(object.created, event.created),
      currentPeriodEnd: invoicePeriodEnd(object, event.created),
    };
  }
  if (
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    return {
      type: 'SUBSCRIPTION_CHANGED' as const,
      subscriptionId: String(object.id),
      customerId: idOf(object.customer),
      status: stripeMembershipStatus(String(object.status)),
      currentPeriodStart: eventDate(object.current_period_start, event.created),
      currentPeriodEnd: eventDate(object.current_period_end, event.created),
      cancelAtPeriodEnd: Boolean(object.cancel_at_period_end),
    };
  }
  if (event.type === 'charge.refunded') {
    return {
      type: 'PAYMENT_REFUNDED' as const,
      paymentIntentId: idOf(object.payment_intent),
      amountCents: Number(object.amount_refunded || 0),
      fullyRefunded: Boolean(object.refunded),
    };
  }
  if (event.type === 'charge.dispute.created') {
    return {
      type: 'PAYMENT_DISPUTED' as const,
      paymentIntentId: idOf(object.payment_intent),
      amountCents: Number(object.amount || 0),
    };
  }
  return { type: 'IGNORE' as const };
}

function checkoutFinancialData(action: { amountCents: number | null; currency: string | null; occurredAt: Date }) {
  if (action.amountCents === null || !action.currency || !Number.isFinite(action.occurredAt.getTime())) {
    throw new Error('Checkout financial data is missing or invalid. Retrieve the provider receipt before fulfillment.');
  }
  return { amountCents: action.amountCents, currency: action.currency };
}

async function notifyPaymentFailure(
  tx: Prisma.TransactionClient,
  user: { id: string; email: string; name: string | null },
  amountCents: number,
) {
  await tx.inAppNotification.create({
    data: {
      userId: user.id,
      title: 'Payment needs attention',
      body: `Stripe could not collect $${(amountCents / 100).toFixed(2)}. Update your payment method to keep your membership active.`,
      link: '/member/billing',
    },
  });
}

/** Purchase-backed recurring access. Purchase locking also covers invoice-before-checkout and sync races.
 * Keep ordering markers beside policy acceptance without replacing accepted terms.
 * Webhook serializable retries handle snapshot conflicts; default-isolation sync
 * checkout UPDATEs lock this same purchase row before touching membership state.
 */
async function nativeMembershipEntitlementDecision(
  tx: Prisma.TransactionClient,
  event: Stripe.Event,
  action: Extract<
    ReturnType<typeof deriveStripeEventAction>,
    { type: 'INVOICE_PAID' | 'INVOICE_FAILED' | 'SUBSCRIPTION_CHANGED' }
  >,
  membership: { id: string; userId: string; purchaseId: string | null },
) {
  if (!membership.purchaseId)
    return { apply: false, settled: false, periodStart: null };
  await lockMembershipEntitlements(tx, membership.userId);
  await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${membership.purchaseId} FOR UPDATE`;
  const purchase = await tx.purchase.findUnique({
    where: { id: membership.purchaseId },
    include: { creditAccount: true },
  });
  const fresh = await tx.membership.findUnique({
    where: { id: membership.id },
  });
  if (!purchase || !fresh)
    return { apply: false, settled: false, periodStart: null };
  const acceptance =
    purchase.policyAcceptance &&
    typeof purchase.policyAcceptance === 'object' &&
    !Array.isArray(purchase.policyAcceptance)
      ? purchase.policyAcceptance
      : {};
  const rawState = acceptance.nativeVipEntitlement;
  const state =
    rawState && typeof rawState === 'object' && !Array.isArray(rawState)
      ? rawState
      : {};
  const paidEnd = Math.max(
    Number(state.paidEnd || 0),
    (purchase.creditAccount?.validUntil?.getTime() ?? 0) / 1000,
  );
  const paidAt = Math.max(
    Number(state.paidAt || 0),
    // Checkout completion is later than invoice settlement and is not an
    // entitlement watermark. Only an existing paid window may use this fallback.
    paidEnd > 0 ? (purchase.paidAt?.getTime() ?? 0) / 1000 : 0,
  );
  const lifecycleAt = Number(state.lifecycleAt || 0);
  const restrictiveAt = Number(state.restrictiveAt || 0);
  const restrictiveEnd = Number(state.restrictiveEnd || 0);
  const explicitlyRestricted = ['CANCELLED', 'PAUSED', 'EXPIRED'].includes(
    fresh.status,
  );
  const object = event.data.object as unknown as StripeObject;
  const save = (next: Record<string, number | string>) =>
    tx.purchase.update({
      where: { id: purchase.id },
      data: {
        policyAcceptance: {
          ...acceptance,
          nativeVipEntitlement: { ...state, ...next },
        },
      },
    });
  if (action.type === 'INVOICE_PAID') {
    const recorded = await tx.paymentRecord.findUnique({
      where: { stripeInvoiceId: action.invoiceId },
    });
    const settled = Boolean(
      recorded &&
      ['REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED'].includes(
        recorded.status,
      ),
    );
    if (settled) return { apply: false, settled: true, periodStart: null };
    const recurring = object.lines?.data?.filter(
      (item: StripeObject) =>
        item.type === 'subscription' ||
        item.parent?.type === 'subscription_item_details',
    );
    const line =
      object.lines?.data?.length === 1
        ? object.lines.data[0]
        : recurring?.length === 1
          ? recurring[0]
          : null;
    const start = Number(line?.period?.start);
    const end = Number(line?.period?.end);
    const invoicePaidAt = Number(object.status_transitions?.paid_at);
    // No fallback to subscription dates or event delivery time as payment proof.
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      !Number.isFinite(invoicePaidAt) ||
      object.status !== 'paid' ||
      !(
        object.amount_paid > 0 ||
        (object.amount_paid === 0 && object.amount_due === 0)
      )
    ) {
      return { apply: false, settled: false, periodStart: null };
    }
    // Accounting and fulfillment are separate. A receipt alone must not suppress
    // the paid access update; duplicates are complete only when access covers
    // this invoice. Reversed funding remains blocked above.
    if (recorded?.status === 'SUCCEEDED' && purchase.creditAccount?.isUnlimited &&
        purchase.creditAccount.validUntil && purchase.creditAccount.validUntil.getTime() >= end * 1000 &&
        fresh.currentPeriodEnd && fresh.currentPeriodEnd.getTime() >= end * 1000) {
      return { apply: false, settled: true, periodStart: null };
    }
    // Paid proof can clear dunning, including a failure/settlement in the same
    // Stripe timestamp second. It never overrides an explicit lifecycle block.
    // An approved local resume changes fresh.status to ACTIVE; obsolete block
    // dates must then not poison a genuinely paid renewal. Stripe ACTIVE alone
    // never performs that resume or extends the account's paid window.
    const dunningAllowsPayment =
      fresh.status !== 'PAST_DUE' ||
      (invoicePaidAt >= restrictiveAt &&
        (!restrictiveEnd || end >= restrictiveEnd));
    const apply =
      !explicitlyRestricted &&
      end > paidEnd &&
      invoicePaidAt >= paidAt &&
      dunningAllowsPayment;
    if (apply) {
      await save({
        paidEnd: end,
        paidAt: invoicePaidAt,
        invoiceId: action.invoiceId,
      });
      await tx.purchase.update({
        where: { id: purchase.id },
        data: {
          status: 'PAID',
          paidAt: purchase.paidAt ?? new Date(invoicePaidAt * 1000),
        },
      });
    }
    return {
      apply,
      settled: false,
      periodStart: new Date(start * 1000),
      periodEnd: new Date(end * 1000),
    };
  }
  if (action.type === 'INVOICE_FAILED') {
    const recorded = await tx.paymentRecord.findUnique({
      where: { stripeInvoiceId: action.invoiceId },
    });
    const settled = Boolean(
      recorded &&
      ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED'].includes(
        recorded.status,
      ),
    );
    const apply =
      !explicitlyRestricted &&
      !settled &&
      event.created > Math.max(paidAt, lifecycleAt) &&
      event.created >= paidEnd &&
      action.currentPeriodEnd.getTime() / 1000 > paidEnd;
    if (apply) {
      await tx.membership.update({
        where: { id: fresh.id },
        data: { status: 'PAST_DUE' },
      });
      await save({
        lifecycleAt: event.created,
        restrictiveAt: event.created,
        restrictiveEnd: action.currentPeriodEnd.getTime() / 1000,
      });
    }
    return { apply, settled, periodStart: null };
  }
  const end = action.currentPeriodEnd.getTime() / 1000;
  if (event.created < Math.max(paidAt, lifecycleAt) || end < paidEnd)
    return { apply: false, settled: false, periodStart: null };
  const restrictive = !['ACTIVE', 'TRIALING'].includes(action.status);
  // Dunning cannot revoke time already paid; cancellation/pause remain explicit restrictions.
  const applyRestriction =
    restrictive &&
    (action.status !== 'PAST_DUE' ||
      (!explicitlyRestricted &&
        event.created > paidAt &&
        event.created >= paidEnd));
  await tx.membership.update({
    where: { id: fresh.id },
    data: {
      cancelAtPeriodEnd: action.cancelAtPeriodEnd,
      ...(applyRestriction ? { status: action.status } : {}),
    },
  });
  await save({
    lifecycleAt: event.created,
    ...(applyRestriction
      ? { restrictiveAt: event.created, restrictiveEnd: end }
      : {}),
  });
  return { apply: false, settled: false, periodStart: null };
}

async function fulfillProductPurchase(
  tx: Prisma.TransactionClient,
  event: Stripe.Event,
  action: Extract<
    ReturnType<typeof deriveStripeEventAction>,
    { type: 'CHECKOUT_PAID' }
  >,
  matchedInvoice = false,
) {
  if (!action.purchaseId) return;
  let prior = await tx.purchase.findUnique({
    where: { id: action.purchaseId },
    include: { product: true, membership: true },
  });
  // A January checkout alone is insufficient evidence of the first payment.
  if (isJanuaryPurchase(prior?.discountQuote) && !matchedInvoice) return;
  const introPurchase = prior && (isNewIntro(prior.productId) || isSevenDayFlyer(prior.product));
  // Owner approval acquires financial ownership before the entitlement and receipt rows.
  if (introPurchase && action.paymentIntentId) await financialLock(tx, null, action.paymentIntentId);
  if (prior && isNewIntro(prior.productId)) await lockMembershipEntitlements(tx, prior.userId);
  // Pack settlement and reversal share Purchase -> PaymentRecord lock order.
  // Reread after waiting: a distinct/delayed success is not authority to undo
  // a refund or dispute, nor to rewrite the receipt or grant credits again.
  if (prior && ((prior.product.kind === 'CLASS_PACK' && prior.product.billingInterval === 'ONE_TIME') || introPurchase)) {
    await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${action.purchaseId} FOR UPDATE`;
    prior = await tx.purchase.findUnique({
      where: { id: action.purchaseId },
      include: { product: true, membership: true },
    });
    const payments = await tx.$queryRaw<Array<{ status: string; refundedAmountCents: number }>>`
      SELECT status, "refundedAmountCents" FROM "PaymentRecord"
      WHERE "purchaseId" = ${action.purchaseId}
         OR "stripePaymentIntentId" = ${action.paymentIntentId}
         OR "stripeCheckoutSessionId" = ${action.sessionId}
      ORDER BY id FOR UPDATE`;
    if (prior && (
      prior.refundedAmountCents > 0 ||
      ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(prior.status) ||
      (prior.paidAt && prior.status === 'FAILED') ||
      payments.some(payment => payment.refundedAmountCents > 0 ||
        ['REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED'].includes(payment.status))
    )) return;
  }
  const session = event.data.object as Stripe.Checkout.Session;
  const packPolicy = prior?.policyAcceptance as { source?: string; adminPackQuote?: { credits?: number; amountCents?: number }; adminPackClient?: { email?: string; stripeCustomerId?: string | null } } | null;
  const adminPack = packPolicy?.source === 'ADMIN_CHECKOUT' && !!packPolicy.adminPackQuote;
  let retainedPackPayment: string | undefined;
  if (prior && adminPack && packPolicy.adminPackQuote) {
    if (prior.productId !== 'product-eight-class-pack-2026' || prior.product.kind !== 'CLASS_PACK' || prior.product.billingInterval !== 'ONE_TIME' ||
        packPolicy.adminPackQuote.credits !== 8 || packPolicy.adminPackQuote.amountCents !== prior.amountCents ||
        session.mode !== 'payment' || session.payment_status !== 'paid' || !action.paymentIntentId || action.subscriptionId ||
        action.amountCents !== prior.amountCents || action.currency !== prior.currency || prior.currency !== 'usd' ||
        session.id !== prior.stripeCheckoutSessionId || session.client_reference_id !== prior.id ||
        session.metadata?.purchaseId !== prior.id || session.metadata?.userId !== prior.userId || session.metadata?.productId !== prior.productId ||
        !packPolicy.adminPackClient?.email || session.metadata?.customerEmail !== packPolicy.adminPackClient.email ||
        (packPolicy.adminPackClient.stripeCustomerId && action.customerId !== packPolicy.adminPackClient.stripeCustomerId) ||
        (prior.stripePaymentIntentId && prior.stripePaymentIntentId !== action.paymentIntentId))
      throw Error('Admin pack payment does not match the saved one-time quote and client.');
    const records = await tx.$queryRaw<import('@prisma/client').PaymentRecord[]>`
      SELECT * FROM "PaymentRecord"
      WHERE "purchaseId" = ${prior.id} OR "stripeEventId" = ${event.id}
         OR "stripePaymentIntentId" = ${action.paymentIntentId}
         OR "stripeCheckoutSessionId" = ${action.sessionId}
      ORDER BY id FOR UPDATE`;
    const [record] = records;
    if (records.length > 1 || (record && (
      (record.purchaseId && record.purchaseId !== prior.id) ||
      (record.userId && record.userId !== prior.userId) ||
      (record.stripeCustomerId && record.stripeCustomerId !== action.customerId) ||
      (record.stripePaymentIntentId && record.stripePaymentIntentId !== action.paymentIntentId) ||
      (record.stripeCheckoutSessionId && record.stripeCheckoutSessionId !== action.sessionId) ||
      (!record.stripeCheckoutSessionId && !record.stripePaymentIntentId) ||
      record.kind !== 'PRODUCT_PURCHASE' || record.status !== 'SUCCEEDED' ||
      record.amountCents !== prior.amountCents || record.currency !== prior.currency ||
      record.refundedAmountCents || record.membershipId || record.stripeInvoiceId ||
      record.stripeSubscriptionId || record.bookingId || record.commerceOrderId
    ))) throw Error('Conflicting retained payment for this pack. Review required.');
    retainedPackPayment = record?.id;
    if (prior.paidAt) return;
  }
  const noCharge = action.amountCents === 0 && !action.paymentIntentId && session.payment_status === 'no_payment_required';
  const legacySaleClosed = prior && isSevenDayFlyer(prior.product) && !prior.paidAt && !prior.product.isPublic &&
    prior.product.availabilityEnd && action.occurredAt >= prior.product.availabilityEnd;
  let returnIntroPayment = Boolean(legacySaleClosed);
  if (prior && (isNewIntro(prior.productId) || legacySaleClosed)) {
    if (action.amountCents !== prior.amountCents || action.currency !== prior.currency ||
        (action.amountCents === 0 ? !noCharge : !action.paymentIntentId) || action.subscriptionId ||
        (prior.stripePaymentIntentId && prior.stripePaymentIntentId !== action.paymentIntentId) ||
        (prior.stripeCheckoutSessionId && prior.stripeCheckoutSessionId !== action.sessionId) ||
        (session.client_reference_id && session.client_reference_id !== prior.id) ||
        (session.metadata?.userId && session.metadata.userId !== prior.userId) ||
        (session.metadata?.productId && session.metadata.productId !== prior.productId))
      throw Error('Intro checkout requires a matching one-time purchase and payment.');
    if (prior.paidAt) return;
    if (prior.status === 'FAILED' && await tx.auditLog.findUnique({ where: { id: 'intro-return:' + prior.id }, select: { id: true } })) return;
    if (!legacySaleClosed)
      returnIntroPayment = noCharge || !await isTwoWeekIntroEligible(tx, await introClientAccounts(tx, prior.userId), prior.id);
  }
  const classTicket = classTicketBinding(prior?.policyAcceptance);
  if (classTicket && (action.amountCents !== classTicket.amountCents || action.currency !== 'usd')) {
    throw new Error('Class ticket payment amount or currency does not match its occurrence binding.');
  }
  // A replay cannot revive an occurrence ticket already refunded by the studio.
  if (classTicket && prior && (prior.refundedAmountCents > 0 || prior.status === 'REFUNDED' || prior.status === 'PARTIALLY_REFUNDED' || (prior.paidAt && prior.status === 'FAILED'))) return;
  if (classTicket && prior?.paidAt && classTicketFulfillment(prior.policyAcceptance)) return;
  // A paid receipt replay must never overwrite an admin-switched entitlement.
  if (prior?.paidAt && prior.membership?.planChangeState) return;
  if (prior && (prior.product.kind === 'INTRO_TRIAL' || prior.product.kind === 'VIP' || prior.product.billingInterval !== 'ONE_TIME')) {
    await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${action.purchaseId} FOR UPDATE`;
    prior = await tx.purchase.findUnique({
      where: { id: action.purchaseId },
      include: { product: true, membership: true },
    });
  }
  if (prior && returnIntroPayment) {
    const matches = await tx.paymentRecord.findMany({ where: { OR: [
      { purchaseId: prior.id },
      ...(action.paymentIntentId ? [{ stripePaymentIntentId: action.paymentIntentId }] : []),
      ...(action.sessionId ? [{ stripeCheckoutSessionId: action.sessionId }] : []),
    ] } });
    if (matches.length > 1 || matches.some(payment =>
      (payment.userId && payment.userId !== prior!.userId) || (payment.purchaseId && payment.purchaseId !== prior!.id) ||
      (payment.stripePaymentIntentId && payment.stripePaymentIntentId !== action.paymentIntentId) ||
      (payment.stripeCheckoutSessionId && payment.stripeCheckoutSessionId !== action.sessionId) ||
      (payment.stripeCustomerId && action.customerId && payment.stripeCustomerId !== action.customerId) ||
      payment.membershipId || payment.bookingId || payment.commerceOrderId || payment.stripeInvoiceId ||
      payment.stripeSubscriptionId || payment.kind !== 'PRODUCT_PURCHASE' || payment.status !== 'SUCCEEDED' ||
      payment.amountCents !== action.amountCents || payment.currency !== action.currency))
      throw Error('Unfulfilled intro has a conflicting original payment; investigate its ownership.');
    if (prior.membership || await tx.creditAccount.findUnique({ where: { sourcePurchaseId: prior.id }, select: { id: true } }))
      throw Error('Existing intro access requires manual reconciliation.');
    if (noCharge) {
      await recordIntroWithoutAccess(tx, prior, legacySaleClosed ? 'flyer_sales_closed' : 'intro_ineligible');
      await tx.purchase.update({ where: { id: prior.id }, data: { status: 'FAILED', failedAt: action.occurredAt } });
      return;
    }
  }
  // Cancellation takes this same purchase row lock before writing its receipt.
  // Read after the lock: a delayed/replayed checkout cannot restore trial access
  // or rewrite settled/refunded financial records after local cancellation.
  if (prior?.product.kind === 'INTRO_TRIAL') {
    if ((prior.paidAt || prior.status === 'FAILED') && !prior.membership && await tx.auditLog.findFirst({
      where: { id: 'intro-return:' + prior.id }, select: { id: true },
    })) return;
    const cancelled = prior.membership && await tx.auditLog.findFirst({
      where: { action: 'membership.intro_trial_cancelled', entityType: 'Membership', entityId: prior.membership.id },
      select: { id: true },
    });
    if (cancelled ||
        (prior.membership && !['ACTIVE', 'TRIALING'].includes(prior.membership.status)) ||
        prior.refundedAmountCents > 0 || ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(prior.status)) return;
  }
  // A second delivery may arrive after the inactivity cutoff. Keep the original
  // settlement timestamp used to determine whether this paid week was forfeited.
  const settledLegacyWeek = prior?.product.kind === 'INTRO_TRIAL' && prior.product.trialDays === 7 &&
    prior.product.billingInterval === 'ONE_TIME' && prior.amountCents === 700 && prior.currency === 'usd' ? prior.paidAt : null;
  const settledNative =
    prior && (prior.product.kind === 'VIP' || prior.product.billingInterval !== 'ONE_TIME') && prior.paidAt ? prior : null;
  const financials = settledNative
    ? { amountCents: settledNative.amountCents, currency: settledNative.currency }
    : checkoutFinancialData(action);
  const purchase = await tx.purchase.update({
    where: { id: action.purchaseId },
    data: {
      status: settledNative?.status ?? 'PAID',
      ...financials,
      paidAt: settledNative?.paidAt ?? settledLegacyWeek ?? action.occurredAt,
      stripeCheckoutSessionId: action.sessionId,
      stripePaymentIntentId: settledNative
        ? settledNative.stripePaymentIntentId
        : action.paymentIntentId,
    },
    include: { product: true, user: true },
  });
  if (action.customerId && !adminPack) {
    await tx.user.update({
      where: { id: purchase.userId },
      data: { stripeCustomerId: action.customerId },
    });
  }
  let membershipId: string | null = null;
  if (
    !returnIntroPayment && (purchase.product.kind === 'INTRO_TRIAL' ||
    purchase.product.billingInterval !== 'ONE_TIME')
  ) {
    const membership = await tx.membership.upsert({
      where: { purchaseId: purchase.id },
      update: {
        ...(purchase.product.kind === 'VIP' || purchase.product.billingInterval !== 'ONE_TIME'
          ? {}
          : {
              status:
                purchase.product.kind === 'INTRO_TRIAL'
                  ? ('TRIALING' as const)
                  : ('ACTIVE' as const),
            }),
        stripeSubscriptionId: action.subscriptionId,
      },
      create: {
        purchaseId: purchase.id,
        productId: purchase.productId,
        userId: purchase.userId,
        status: purchase.product.kind === 'INTRO_TRIAL' ? 'TRIALING' : 'ACTIVE',
        stripeSubscriptionId: action.subscriptionId,
        currentPeriodStart: action.occurredAt,
        currentPeriodEnd: null,
        activatedAt: null,
      },
    });
    membershipId = membership.id;
  }
  if (!returnIntroPayment && purchase.product.kind === 'INTRO_TRIAL') {
    await tx.creditAccount.upsert({
      where: { sourcePurchaseId: purchase.id },
      update: {
        label: 'Intro trial — unlimited standard class credits for 7 days',
        isUnlimited: true,
      },
      create: {
        userId: purchase.userId,
        sourcePurchaseId: purchase.id,
        label: 'Intro trial — unlimited standard class credits for 7 days',
        isUnlimited: true,
        validFrom: action.occurredAt,
        validUntil: null,
      },
    });
  }
  const checkoutCredits = adminPack ? 8 : creditGrantForPayment(purchase.product, 'CHECKOUT');
  if (
    !returnIntroPayment && purchase.product.kind !== 'INTRO_TRIAL' &&
    purchase.product.billingInterval === 'ONE_TIME' &&
    (checkoutCredits || purchase.product.isUnlimited)
  ) {
    await tx.creditAccount.upsert({
      where: { sourcePurchaseId: purchase.id },
      update: {},
      create: {
        userId: purchase.userId,
        sourcePurchaseId: purchase.id,
        ...(isNewIntro(purchase.productId) ? { id: INTRO_ACCOUNT_PREFIX + purchase.id } : {}),
        label: purchase.product.name,
        ...classTicketCreditTerms(purchase.policyAcceptance),
        isUnlimited: adminPack ? false : purchase.product.isUnlimited,
        entries: checkoutCredits
          ? {
              create: {
                type: 'GRANT',
                quantity: checkoutCredits,
                reason: 'Purchase',
              },
            }
          : undefined,
      },
    });
  }
  const ticketFulfillment = classTicket ? await fulfillClassTicket(tx, purchase.id, purchase.userId) : null;
  const purchasedItemName = classTicket ? `${classTicket.name}${ticketFulfillment?.status === 'REVIEW' ? ' — booking needs studio review' : ' — class booked'}` : purchase.product.name;
  if (!action.subscriptionId) {
    let existingPaymentRecordLinked = false;
    // Never reassign another payment if a competing insert arrives after the lock.
    if (adminPack && retainedPackPayment) {
      await tx.paymentRecord.update({
        where: { id: retainedPackPayment },
        data: { userId: purchase.userId, purchaseId: purchase.id,
          stripePaymentIntentId: action.paymentIntentId, stripeCheckoutSessionId: action.sessionId,
          stripeCustomerId: action.customerId },
      });
      existingPaymentRecordLinked = true;
    }
    if (!adminPack && (action.paymentIntentId || action.sessionId)) {
      const linked = await tx.paymentRecord.updateMany({
        where: {
          OR: [
            ...(action.paymentIntentId
              ? [{ stripePaymentIntentId: action.paymentIntentId }]
              : []),
            ...(action.sessionId
              ? [{ stripeCheckoutSessionId: action.sessionId }]
              : []),
          ],
        },
        data: {
          userId: purchase.userId,
          purchaseId: purchase.id,
          membershipId,
          kind: 'PRODUCT_PURCHASE',
          status: 'SUCCEEDED',
          ...financials,
          customerName: purchase.user.name,
          customerEmail: purchase.user.email,
          stripeCustomerId: returnIntroPayment ? action.customerId ?? undefined : action.customerId,
          ...(returnIntroPayment ? { stripePaymentIntentId: action.paymentIntentId } : {}),
          stripeCheckoutSessionId: action.sessionId,
          occurredAt: action.occurredAt,
        },
      });
      existingPaymentRecordLinked = linked.count > 0;
    }
    if (!existingPaymentRecordLinked) {
      const paymentRecordData = {
        userId: purchase.userId,
        purchaseId: purchase.id,
        membershipId,
        kind: 'PRODUCT_PURCHASE' as const,
        status: 'SUCCEEDED' as const,
        ...financials,
        customerName: purchase.user.name,
        customerEmail: purchase.user.email,
        stripeEventId: event.id,
        stripeCustomerId: action.customerId,
        stripeCheckoutSessionId: action.sessionId,
        stripePaymentIntentId: action.paymentIntentId,
        occurredAt: action.occurredAt,
      };
      const existingPaymentRecord = adminPack ? null : await tx.paymentRecord.findFirst({
        where: {
          OR: [
            { stripeEventId: event.id },
            ...(action.sessionId
              ? [{ stripeCheckoutSessionId: action.sessionId }]
              : []),
            ...(action.paymentIntentId
              ? [{ stripePaymentIntentId: action.paymentIntentId }]
              : []),
          ],
        },
        select: { id: true },
      });
      if (existingPaymentRecord) {
        await tx.paymentRecord.update({
          where: { id: existingPaymentRecord.id },
          data: paymentRecordData,
        });
      } else {
        await tx.paymentRecord.create({ data: paymentRecordData });
      }
    }
  }
  if (returnIntroPayment) {
    await recordIntroWithoutAccess(tx, purchase, legacySaleClosed ? 'flyer_sales_closed' : 'intro_ineligible');
    return;
  }
  const january = isJanuaryPurchase(purchase.discountQuote) ? purchase.discountQuote : null;
  if (purchase.discountCents > 0 && !purchase.discountCampaignId && !january) {
    const attribution = await tx.referralAttribution.findUnique({
      where: { referredUserId: purchase.userId },
      include: { referralCode: true },
    });
    const redeemed = await tx.discountRedemption.findUnique({
      where: { purchaseId: purchase.id },
    });
    const commission = commissionCentsForProduct(purchase.product.kind);
    if (attribution && !redeemed && commission > 0) {
      await tx.discountRedemption.create({
        data: {
          userId: purchase.userId,
          purchaseId: purchase.id,
          referralCodeId: attribution.referralCodeId,
          discountCents: purchase.discountCents,
        },
      });
      await tx.referralCommission.create({
        data: {
          instructorId: attribution.referralCode.instructorId,
          referredUserId: purchase.userId,
          purchaseId: purchase.id,
          amountCents: commission,
        },
      });
    }
  }
  const membershipPurchase =
    purchase.product.kind === 'INTRO_TRIAL' ||
    purchase.product.billingInterval !== 'ONE_TIME';
  await queueEmail(tx, {
    userId: purchase.userId,
    to: purchase.user.email,
    subject: membershipPurchase
      ? `Welcome to ${purchase.product.name}`
      : 'Your Rhyze purchase is confirmed',
    template: membershipPurchase
      ? 'MEMBERSHIP_PURCHASE_CONFIRMATION'
      : 'PURCHASE_CONFIRMATION',
    payload: {
      name: purchase.user.name || 'Rhyzer',
      planName: purchase.product.name,
      productKind: purchase.product.kind,
      itemName: purchasedItemName,
      amount: purchase.amountCents,
      billingSchedule:
        purchase.product.billingInterval === 'ONE_TIME'
          ? 'One-time purchase'
          : january ? dollars(january.discountCents) + ' intro credit applied. Renews at ' + dollars(january.priceCents) + '/month with a 3-month minimum, then monthly until canceled.' : 'Recurring membership',
      billingUrl: '/member/billing',
      receiptUrl: classTicket ? `/member/class-checkout?occurrence=${encodeURIComponent(classTicket.occurrenceId)}` : '/member/billing',
    },
    dedupeKey: `purchase-confirmation:${purchase.id}`,
  });
  await queueEmail(tx, {
    userId: purchase.userId,
    to: purchase.user.email,
    subject: 'Your Rhyze payment receipt',
    template: 'PAYMENT_RECEIPT',
    payload: {
      name: purchase.user.name || 'Rhyzer',
      productKind: purchase.product.kind,
      itemName: purchasedItemName,
      amount: purchase.amountCents,
      paidAt: action.occurredAt.toLocaleDateString('en-US'),
      paymentMethod: 'Your Stripe payment method',
      receiptUrl: classTicket ? `/member/class-checkout?occurrence=${encodeURIComponent(classTicket.occurrenceId)}` : '/member/billing',
    },
    dedupeKey: `payment-receipt:purchase:${purchase.id}`,
  });
  await queueEmail(tx, {
    to: 'melissa@rhyzefit.com',
    cc: ['vanessa@rhyzefit.com'],
    subject: `New Rhyze purchase: ${purchase.user.name || purchase.user.email}`,
    template: 'NEW_PURCHASE_ADMIN',
    payload: {
      memberName: purchase.user.name || 'Member',
      memberEmail: purchase.user.email,
      itemName: january ? purchasedItemName + ' with a ' + dollars(january.discountCents) + ' intro credit and a 3-month commitment' : purchasedItemName,
      amount: purchase.amountCents,
      adminUrl: '/admin/payments',
    },
    dedupeKey: `new-purchase-admin:${purchase.id}`,
  });
}

async function fulfillCommerceOrder(
  tx: Prisma.TransactionClient,
  event: Stripe.Event,
  action: Extract<
    ReturnType<typeof deriveStripeEventAction>,
    { type: 'CHECKOUT_PAID' }
  >,
  proof?: EventCaptureProof,
) {
  if (!action.commerceOrderId) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${action.commerceOrderId}))`;
  const existingOrder = await tx.commerceOrder.findUnique({
    where: { id: action.commerceOrderId },
    include: {
      occurrence: { include: { template: true } },
      items: true,
      user: true,
    },
  });
  if (!existingOrder) return;
  const legacySpecial=existingOrder.kind==='EVENT' && specialEventIdentity(existingOrder.occurrenceId ?? undefined);
  let fulfillmentReview=false;
  let legacyPayment=null;
  if(legacySpecial){
    const session=event.data.object as Stripe.Checkout.Session;
    assertStripeObjectMode(session);
    if(session.mode!=='payment' || session.status!=='complete' || session.payment_status!=='paid' || session.metadata?.blackFridayTicket || session.metadata?.purchaseId || session.metadata?.membershipId || !action.paymentIntentId ||
      session.client_reference_id!==existingOrder.id || session.metadata?.userId!==existingOrder.userId ||
      session.metadata?.purchaseType!=='EVENT' || session.metadata?.occurrenceId!==existingOrder.occurrenceId ||
      action.amountCents!==existingOrder.amountCents || action.currency!==existingOrder.currency ||
      (existingOrder.stripeCheckoutSessionId && existingOrder.stripeCheckoutSessionId!==action.sessionId) ||
      (existingOrder.stripePaymentIntentId && existingOrder.stripePaymentIntentId!==action.paymentIntentId)) throw Error('Legacy event receipt ownership requires review.');
    await financialLock(tx,null,action.paymentIntentId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${legacySpecial.occurrenceId}))`;
    await tx.$queryRaw`SELECT id FROM "ClassOccurrence" WHERE id=${legacySpecial.occurrenceId} FOR UPDATE`;
    await lockCheckoutEvidence(tx,existingOrder.id,session);
    if(existingOrder.paidAt && ['PAID','FULFILLMENT_REVIEW'].includes(existingOrder.status)) return;
  }
  if (
    ['PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'].includes(
      existingOrder.status,
    )
  )
    return;
  const inFlightRefund = await tx.commerceRefund.findFirst({
    where: {
      commerceOrderId: existingOrder.id,
      status: { in: ['PENDING', 'SUCCEEDED'] },
    },
    select: { id: true },
  });
  if (inFlightRefund) return;
  if (legacySpecial && action.paymentIntentId) {
    const binding=await bindEventPayment(tx,existingOrder,event.data.object as Stripe.Checkout.Session,proof);
    legacyPayment=binding.payment;
    fulfillmentReview=Boolean(binding.adjustment) || await retainedEventAdjustment(tx,action.paymentIntentId);
  }
  const financials = checkoutFinancialData(action);
  if (
    existingOrder.kind === 'EVENT' &&
    existingOrder.userId &&
    existingOrder.occurrenceId
  ) {
    const existingBooking = await tx.booking.findUnique({
      where: {
        occurrenceId_userId: {
          occurrenceId: existingOrder.occurrenceId,
          userId: existingOrder.userId,
        },
      },
      select: { id: true },
    });
    if (existingBooking) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existingBooking.id}))`;
    }
  }
  const order = await tx.commerceOrder.update({
    where: { id: action.commerceOrderId },
    data: {
      status: 'PAID',
      ...financials,
      paidAt: legacyPayment?.occurredAt ?? action.occurredAt,
      ...(legacyPayment ? {refundedAmountCents:legacyPayment.refundedAmountCents} : {}),
      stripeCheckoutSessionId: action.sessionId,
      stripePaymentIntentId: action.paymentIntentId,
      customerName: action.customerName || undefined,
      customerEmail: action.customerEmail || undefined,
    },
    include: {
      occurrence: { include: { template: true } },
      items: true,
      user: true,
    },
  });
  if (order.userId && action.customerId) {
    await tx.user.update({
      where: { id: order.userId },
      data: { stripeCustomerId: action.customerId },
    });
  }
  if (
    order.kind === 'EVENT' &&
    order.userId &&
    order.occurrenceId &&
    order.occurrence
  ) {
    const booked = await tx.booking.count({
      where: { occurrenceId: order.occurrenceId, status: legacySpecial ? {in:['CONFIRMED','ATTENDED']} : 'CONFIRMED' },
    });
    const collision=legacySpecial && (await tx.$queryRaw<{id:string}[]>`
      SELECT id FROM "Booking" WHERE "occurrenceId"=${order.occurrenceId} AND "userId"=${order.userId} AND status IN ('CONFIRMED','ATTENDED')
      UNION ALL SELECT ${order.id} WHERE bf_active_ticket_person(${order.occurrenceId},${order.userId}) LIMIT 1`).length>0;
    if (
      fulfillmentReview || collision || (legacySpecial && order.occurrence.status!=='SCHEDULED') || order.occurrence.archivedAt ||
      booked + order.occurrence.historicalSignupCount + (order.occurrence.pendingTicketSeats ?? 0) >=
      order.occurrence.capacity
    ) {
      fulfillmentReview=true;
      await tx.commerceOrder.update({
        where: { id: order.id },
        data: { status: 'FULFILLMENT_REVIEW' },
      });
    } else {
      await tx.booking.upsert({
        where: {
          occurrenceId_userId: {
            occurrenceId: order.occurrenceId,
            userId: order.userId,
          },
        },
        update: {
          status: 'CONFIRMED',
          cancelledAt: null,
          source: 'STRIPE_EVENT',
        },
        create: {
          occurrenceId: order.occurrenceId,
          userId: order.userId,
          source: 'STRIPE_EVENT',
        },
      });
      await completeWaitlistBooking(tx, order.occurrenceId, order.userId);
    }
  }
  const paymentRecordData = {
    userId: order.userId,
    commerceOrderId: order.id,
    kind: order.kind,
    status: 'SUCCEEDED' as const,
    ...financials,
    customerName: order.user?.name || order.customerName || action.customerName,
    customerEmail:
      order.user?.email || order.customerEmail || action.customerEmail,
    stripeEventId: event.id,
    stripeCustomerId: action.customerId,
    stripeCheckoutSessionId: action.sessionId,
    stripePaymentIntentId: action.paymentIntentId,
    occurredAt: action.occurredAt,
  };
  const existingPaymentRecord = legacySpecial ? legacyPayment : await tx.paymentRecord.findFirst({
    where: {
      OR: [
        { stripeEventId: event.id },
        ...(action.sessionId
          ? [{ stripeCheckoutSessionId: action.sessionId }]
          : []),
        ...(action.paymentIntentId
          ? [{ stripePaymentIntentId: action.paymentIntentId }]
          : []),
      ],
    },
    select: { id: true, commerceOrderId:true, userId:true, stripePaymentIntentId:true, stripeCheckoutSessionId:true, amountCents:true, currency:true, status:true },
  });
  if (existingPaymentRecord) {
    if (!legacySpecial) await tx.paymentRecord.update({
      where: { id: existingPaymentRecord.id },
      data: paymentRecordData,
    });
  } else {
    await tx.paymentRecord.create({ data: paymentRecordData });
  }
  const itemName =
    order.kind === 'EVENT'
      ? order.occurrence?.template.name || 'Rhyze special event'
      : order.items.map((item) => item.name).join(', ') ||
        'Rhyze shop purchase';
  const recipient = order.user?.email || order.customerEmail;
  if (recipient) {
    // A late receipt still belongs in the ledger, but a removed date is not a booking.
    if (!fulfillmentReview && !order.occurrence?.archivedAt) await queueEmail(tx, {
      userId: order.userId || undefined,
      to: recipient,
      subject:
        order.kind === 'EVENT'
          ? `You’re booked for ${itemName}`
          : 'Your Rhyze purchase is confirmed',
      template:
        order.kind === 'EVENT'
          ? 'EVENT_PURCHASE_CONFIRMATION'
          : 'PURCHASE_CONFIRMATION',
      payload: {
        name: order.user?.name || 'Rhyzer',
        occurrenceId: order.occurrenceId,
        eventName: itemName,
        itemName,
        eventDate: order.occurrence?.startAt.toLocaleDateString('en-US', {
          timeZone: 'America/New_York',
          weekday: 'long',
          month: 'long',
          day: 'numeric',
        }),
        eventTime: order.occurrence?.startAt.toLocaleTimeString('en-US', {
          timeZone: 'America/New_York',
          hour: 'numeric',
          minute: '2-digit',
        }),
        amount: order.amountCents,
        bookingsUrl: '/member/bookings',
        receiptUrl: '/member/billing',
      },
      dedupeKey: `commerce-confirmation:${order.id}`,
    });
    await queueEmail(tx, {
      userId: order.userId || undefined,
      to: recipient,
      subject: 'Your Rhyze payment receipt',
      template: 'PAYMENT_RECEIPT',
      payload: {
        name: order.user?.name || 'Rhyzer',
        itemName,
        amount: order.amountCents,
        paidAt: action.occurredAt.toLocaleDateString('en-US'),
        paymentMethod: 'Your Stripe payment method',
        receiptUrl: '/member/billing',
      },
      dedupeKey: `payment-receipt:commerce:${order.id}`,
    });
    await queueEmail(tx, {
      to: 'melissa@rhyzefit.com',
      cc: ['vanessa@rhyzefit.com'],
      subject: `New Rhyze purchase: ${order.user?.name || recipient}`,
      template: 'NEW_PURCHASE_ADMIN',
      payload: {
        memberName: order.user?.name || 'Guest',
        memberEmail: recipient,
        itemName,
        amount: order.amountCents,
        adminUrl: '/admin/payments',
      },
      dedupeKey: `new-purchase-admin:commerce:${order.id}`,
    });
  }
}

export async function processStripeEvent(
  tx: Prisma.TransactionClient,
  event: Stripe.Event,
  proof?: EventCaptureProof,
) {
  assertStripeObjectMode(event);
  if (await fulfillGiftCheckout(tx, event)) return;
  if (await processBlackFridayEvent(tx, event, proof)) return;
  if (['charge.refunded','charge.dispute.created'].includes(event.type)) {
    const financialAction = deriveStripeEventAction(event);
    if ((financialAction.type === 'PAYMENT_REFUNDED' || financialAction.type === 'PAYMENT_DISPUTED') && financialAction.paymentIntentId) {
      const payment = await tx.paymentRecord.findUnique({ where: { stripePaymentIntentId: financialAction.paymentIntentId } });
      if (payment && !payment.commerceOrderId) await financialLedgerLock(tx,payment.id);
    }
  }
  const preserveRecurringService = await preserveApprovedRecurringService(tx, event);
  if (!preserveRecurringService && await processMembershipPlanChangeEvent(tx, event)) return;
  if (!preserveRecurringService && await processSombleRecoveryEvent(tx, event)) return;

  const action = deriveStripeEventAction(event);
  if (action.type === 'IGNORE') return;
  if (action.type === 'CHECKOUT_PAID') {
    await fulfillProductPurchase(tx, event, action);
    await fulfillCommerceOrder(tx, event, action, proof);
    return;
  }
  if (action.type === 'CHECKOUT_FAILED') {
    if (action.purchaseId)
      await tx.purchase.updateMany({
        where: { id: action.purchaseId, status: 'PENDING' },
        data: { status: 'FAILED', failedAt: action.occurredAt },
      });
    if (action.commerceOrderId)
      await tx.commerceOrder.updateMany({
        where: { id: action.commerceOrderId, status: 'PENDING' },
        data: { status: 'PAYMENT_FAILED', failedAt: action.occurredAt },
      });
    return;
  }
  if (action.type === 'INVOICE_PAID' && action.subscriptionId) {
    let membership = await tx.membership.findUnique({
      where: { stripeSubscriptionId: action.subscriptionId },
      include: { user: true, purchase: true, product: true },
    });
    const unlinked = !membership && action.purchaseId ? await tx.purchase.findUnique({
      where: { id: action.purchaseId }, include: { product: true },
    }) : null;
    const januaryPurchase = membership?.purchase ?? unlinked;
    if (januaryPurchase && isJanuaryPurchase(januaryPurchase.discountQuote)) {
      const purchase = januaryPurchase;
      const session = await verifyJanuaryInvoice(tx, purchase, event.data.object as Stripe.Invoice, action, membership);
      if (session) {
        await fulfillProductPurchase(tx,event,{
          type:'CHECKOUT_PAID',purchaseId:purchase.id,commerceOrderId:null,
          sessionId:session.id,subscriptionId:action.subscriptionId,customerId:action.customerId,
          customerName:null,customerEmail:null,paymentIntentId:null,amountCents:session.amount_total,
          currency:session.currency,occurredAt:action.occurredAt,
        },true);
        membership = await tx.membership.findUniqueOrThrow({where:{stripeSubscriptionId:action.subscriptionId},
          include:{user:true,purchase:true,product:true}});
      }
    }
    if (!membership && action.purchaseId) {
      const purchase = unlinked;
      if (purchase && purchase.product.billingInterval !== 'ONE_TIME') {
        if (purchase.product.kind === 'VIP') {
          await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${purchase.id} FOR UPDATE`;
        }
        await tx.purchase.update({
          where: { id: purchase.id },
          data: {
            status: 'PAID',
            paidAt:
              purchase.product.kind === 'VIP'
                ? (purchase.paidAt ?? action.occurredAt)
                : action.occurredAt,
          },
        });
        await tx.membership.upsert({
          where: { purchaseId: purchase.id },
          update: {
            stripeSubscriptionId: action.subscriptionId,
            ...(purchase.product.kind === 'VIP'
              ? {}
              : {
                  status: 'ACTIVE' as const,
                  currentPeriodEnd: action.currentPeriodEnd,
                }),
          },
          create: {
            userId: purchase.userId,
            productId: purchase.productId,
            purchaseId: purchase.id,
            stripeSubscriptionId: action.subscriptionId,
            status: 'ACTIVE',
            currentPeriodStart: action.occurredAt,
            currentPeriodEnd: action.currentPeriodEnd,
            activatedAt: action.occurredAt,
          },
        });
        membership = await tx.membership.findUnique({
          where: { stripeSubscriptionId: action.subscriptionId },
          include: { user: true, purchase: true, product: true },
        });
      }
    }
    if (!membership) return;
    const nativeVip = membership.product.kind === 'VIP';
    const entitlement = await nativeMembershipEntitlementDecision(tx, event, action, membership);
    if (entitlement.settled) return;
    const paidPeriodEnd = entitlement?.periodEnd ?? action.currentPeriodEnd;
    if (
      entitlement?.apply &&
      membership.purchaseId &&
      action.paymentIntentId
    ) {
      await tx.purchase.update({
        where: { id: membership.purchaseId },
        data: { stripePaymentIntentId: action.paymentIntentId },
      });
    }
    if (entitlement.apply)
      await tx.membership.update({
        where: { id: membership.id },
        data: {
          status: 'ACTIVE',
          currentPeriodStart: entitlement?.periodStart ?? action.occurredAt,
          currentPeriodEnd: paidPeriodEnd,
        },
      });
    const invoiceCredits = creditGrantForPayment(membership.product, 'INVOICE');
    if (
      entitlement?.apply &&
      membership.purchaseId &&
      (invoiceCredits || membership.product.isUnlimited)
    ) {
      const account = await tx.creditAccount.upsert({
        where: { sourcePurchaseId: membership.purchaseId },
        update: {
          isUnlimited: membership.product.isUnlimited,
          validUntil: paidPeriodEnd,
          ...(entitlement?.periodStart
            ? { validFrom: entitlement.periodStart }
            : {}),
        },
        create: {
          userId: membership.userId,
          sourcePurchaseId: membership.purchaseId,
          label: membership.product.name,
          isUnlimited: membership.product.isUnlimited,
          ...(entitlement?.periodStart
            ? { validFrom: entitlement.periodStart }
            : {}),
          validUntil: paidPeriodEnd,
        },
        include: { entries: true },
      });
      if (invoiceCredits) {
        const invoiceAlreadyGranted = account.entries.some(
          (entry) => entry.sourceStripeInvoiceId === action.invoiceId,
        );
        if (!invoiceAlreadyGranted) {
          const reset = renewalCreditReset({
            entries: account.entries,
            includedCredits: invoiceCredits,
          });
          if (reset.expirationQuantity !== 0) {
            await tx.creditLedgerEntry.upsert({
              where: {
                sourceReturnKey: `membership-renewal-expiry:${action.invoiceId}`,
              },
              update: {},
              create: {
                creditAccountId: account.id,
                sourceReturnKey: `membership-renewal-expiry:${action.invoiceId}`,
                type: 'EXPIRE',
                quantity: reset.expirationQuantity,
                reason: 'Unused credits expired at membership renewal',
              },
            });
          }
        }
        await tx.creditLedgerEntry.upsert({
          where: { sourceStripeInvoiceId: action.invoiceId },
          update: {},
          create: {
            creditAccountId: account.id,
            sourceStripeInvoiceId: action.invoiceId,
            type: 'GRANT',
            quantity: invoiceCredits,
            reason: 'Membership renewal',
          },
        });
      }
    }
    if (nativeVip && entitlement?.apply) {
      await grantVipEventCredit(tx, membership.userId, vipMonthlyBenefitWindowForDate(entitlement.periodStart ?? action.occurredAt));
    }
    if (januaryPurchase && isJanuaryPurchase(januaryPurchase.discountQuote)) {
      await matchJanuaryReceipt(tx, januaryPurchase, membership.id, action);
    }
    await tx.paymentRecord.upsert({
      where: { stripeInvoiceId: action.invoiceId },
      update: {
        status: 'SUCCEEDED',
        amountCents: action.amountCents,
        stripePaymentIntentId: action.paymentIntentId,
        customerName: membership.user.name,
        customerEmail: membership.user.email,
      },
      create: {
        userId: membership.userId,
        purchaseId: membership.purchaseId,
        membershipId: membership.id,
        kind: 'MEMBERSHIP_RENEWAL',
        status: 'SUCCEEDED',
        amountCents: action.amountCents,
        currency: action.currency,
        customerName: membership.user.name,
        customerEmail: membership.user.email,
        stripeEventId: event.id,
        stripeCustomerId: action.customerId,
        stripePaymentIntentId: action.paymentIntentId,
        stripeInvoiceId: action.invoiceId,
        stripeSubscriptionId: action.subscriptionId,
        occurredAt: action.occurredAt,
      },
    });
    if (action.billingReason !== 'subscription_create') {
      await queueEmail(tx, {
        userId: membership.userId,
        to: membership.user.email,
        subject: `${membership.product.name} renewed`,
        template: 'MEMBERSHIP_RENEWED',
        payload: {
          name: membership.user.name || 'Rhyzer',
          planName: membership.product.name,
          amount: action.amountCents,
          nextBillingDate: action.currentPeriodEnd.toLocaleDateString('en-US'),
          billingUrl: '/member/billing',
        },
        dedupeKey: `membership-renewed:${action.invoiceId}`,
      });
    }
    return;
  }
  if (action.type === 'INVOICE_FAILED' && action.subscriptionId) {
    const membership = await tx.membership.findUnique({
      where: { stripeSubscriptionId: action.subscriptionId },
      include: { user: true, product: true },
    });
    if (!membership) return;
    const guardedMembership = Boolean(membership.purchaseId) || membership.product?.kind === 'VIP';
    const entitlement = guardedMembership
      ? await nativeMembershipEntitlementDecision(tx, event, action, membership)
      : null;
    if (entitlement?.settled) return;
    if (!guardedMembership) {
      const existing = await tx.paymentRecord.findUnique({
        where: { stripeInvoiceId: action.invoiceId },
      });
      if (
        (event.data.object as Stripe.Invoice).status === 'paid' ||
        (existing && ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'DISPUTED'].includes(existing.status))
      ) return;
    }
    // Notification eligibility depends on invoice settlement, not whether this
    // event is newer than a subscription lifecycle update affecting access.
    await queuePaymentFailureEmail(tx, membership.user, event.data.object as Stripe.Invoice);
    if (!guardedMembership)
      await tx.membership.update({
        where: { id: membership.id },
        data: { status: 'PAST_DUE' },
      });
    await tx.paymentRecord.upsert({
      where: { stripeInvoiceId: action.invoiceId },
      update: {
        status: 'FAILED',
        amountCents: action.amountCents,
        stripePaymentIntentId: action.paymentIntentId,
        customerName: membership.user.name,
        customerEmail: membership.user.email,
      },
      create: {
        userId: membership.userId,
        membershipId: membership.id,
        kind: 'MEMBERSHIP_RENEWAL',
        status: 'FAILED',
        amountCents: action.amountCents,
        currency: action.currency,
        customerName: membership.user.name,
        customerEmail: membership.user.email,
        stripeEventId: event.id,
        stripeCustomerId: action.customerId,
        stripePaymentIntentId: action.paymentIntentId,
        stripeInvoiceId: action.invoiceId,
        stripeSubscriptionId: action.subscriptionId,
        occurredAt: action.occurredAt,
      },
    });
    if (!guardedMembership || entitlement?.apply)
      await notifyPaymentFailure(tx, membership.user, action.amountCents);
    return;
  }
  if (action.type === 'SUBSCRIPTION_CHANGED') {
    const membership = await tx.membership.findUnique({
      where: { stripeSubscriptionId: action.subscriptionId },
      include: { product: true },
    });
    if (membership && (membership.purchaseId || membership.product.kind === 'VIP')) {
      await nativeMembershipEntitlementDecision(tx, event, action, membership);
      return;
    }
    await tx.membership.updateMany({
      where: { stripeSubscriptionId: action.subscriptionId },
      data: {
        status: action.status,
        currentPeriodStart: action.currentPeriodStart,
        currentPeriodEnd: action.currentPeriodEnd,
        cancelAtPeriodEnd: action.cancelAtPeriodEnd,
      },
    });
    return;
  }
  if (
    (action.type === 'PAYMENT_REFUNDED' ||
      action.type === 'PAYMENT_DISPUTED') &&
    action.paymentIntentId
  ) {
    let record = await tx.paymentRecord.findUnique({
      where: { stripePaymentIntentId: action.paymentIntentId },
    });
    if (!record) return;
    if (action.type === 'PAYMENT_REFUNDED' && record.commerceOrderId) return;
    await financialLock(tx, record.bookingId, action.paymentIntentId);
    record = await tx.paymentRecord.findUniqueOrThrow({where:{id:record.id}});
    if (action.type === 'PAYMENT_REFUNDED' && (record.refundedAmountCents > action.amountCents || record.status === 'DISPUTED')) return;
    // Checkout and native invoice consumers lock Purchase first. Never hold
    // its payment row while waiting for that purchase (the reverse deadlocks).
    if (record.purchaseId) {
      await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${record.purchaseId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PaymentRecord" WHERE id = ${record.id} FOR UPDATE`;
      record = await tx.paymentRecord.findUniqueOrThrow({ where: { id: record.id } });
    }
    const status =
      action.type === 'PAYMENT_DISPUTED'
        ? 'DISPUTED'
        : action.fullyRefunded
          ? 'REFUNDED'
          : 'PARTIALLY_REFUNDED';
    await tx.paymentRecord.update({
      where: { id: record.id },
      data: {
        status,
        refundedAmountCents:
          action.type === 'PAYMENT_REFUNDED'
            ? action.amountCents
            : record.refundedAmountCents,
      },
    });
    // A renewal's purchaseId points to the original service anchor, not this invoice.
    const originalPurchase = record.purchaseId ? await tx.purchase.findUnique({ where: { id: record.purchaseId } }) : null;
    if (record.purchaseId && originalPurchase?.stripePaymentIntentId === action.paymentIntentId && !preserveRecurringService)
      await tx.purchase.update({
        where: { id: record.purchaseId },
        data:
          action.type === 'PAYMENT_DISPUTED'
            ? { status: 'FAILED' }
            : {
                status: action.fullyRefunded
                  ? 'REFUNDED'
                  : 'PARTIALLY_REFUNDED',
                refundedAmountCents: action.amountCents,
              },
      });
    if (record.commerceOrderId)
      await tx.commerceOrder.update({
        where: { id: record.commerceOrderId },
        data:
          action.type === 'PAYMENT_DISPUTED'
            ? { status: 'DISPUTED' }
            : {
                status: action.fullyRefunded
                  ? 'REFUNDED'
                  : 'PARTIALLY_REFUNDED',
                refundedAmountCents: action.amountCents,
              },
      });
  }
}
