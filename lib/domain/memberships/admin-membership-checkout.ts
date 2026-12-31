import { adminPackQuote, isAdminEightPack, type PackDiscountInput } from './admin-pack-quote';
import {
  parseMemberPricing,
  type MemberPricingInput,
  type MemberPricing,
} from './member-pricing';
import { buildCheckoutWalletParameters } from '@/lib/payments/checkout-config';
import type { BillingInterval, ProductKind } from '@prisma/client';
import {
  attributionMetadata,
  type SourceAttribution,
} from '@/lib/attribution/first-touch';

type CheckoutClient = {
  id: string;
  email: string;
  name: string | null;
  stripeCustomerId: string | null;
} & Partial<{ [K in keyof SourceAttribution]: SourceAttribution[K] | null }>;

type CheckoutProduct = {
  id: string;
  name: string;
  kind: ProductKind;
  isActive: boolean;
  billingInterval: BillingInterval;
  stripePriceId: string | null;
  priceCents: number;
  includedCredits?: number | null;
  isUnlimited?: boolean;
};

type CheckoutDependencies = {
  findClient(id: string): Promise<CheckoutClient | null>;
  findProduct(id: string): Promise<CheckoutProduct | null>;
  hasCurrentMembership(userId: string): Promise<boolean>;
  createPurchase(input: {
    userId: string;
    productId: string;
    amountCents: number;
    policyAcceptance?: Record<string, unknown>;
  }): Promise<{ id: string; stripeCheckoutSessionId?: string | null }>;
  createClientDiscount?(
    pricing: MemberPricing,
    product: CheckoutProduct,
    userId: string,
    purchaseId: string,
  ): Promise<string>;
  createCheckoutSession(
    input: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string | null }>;
  retrieveCheckoutSession?(
    id: string,
  ): Promise<{
    status: string | null;
    url: string | null;
    client_reference_id: string | null;
    id?: string;
    mode?: string | null;
    payment_status?: string;
    amount_total?: number | null;
    currency?: string | null;
    subscription?: unknown;
    payment_intent?: unknown;
    customer?: unknown;
    customer_email?: string | null;
    metadata?: Record<string, string> | null;
  }>;
  saveCheckoutSession(
    purchaseId: string,
    checkoutSessionId: string,
  ): Promise<void>;
  failPurchase(purchaseId: string): Promise<void>;
};

const paidMembershipKinds: ProductKind[] = [
  'MONTHLY_UNLIMITED',
  'LIMITED_MEMBERSHIP',
  'VIP',
];

export function isAdminPaidMembershipProduct(
  product: CheckoutProduct | null,
): product is CheckoutProduct {
  return Boolean(
    product?.isActive &&
    product.stripePriceId &&
    product.billingInterval !== 'ONE_TIME' &&
    paidMembershipKinds.some((kind) => kind === product.kind),
  );
}

export async function startAdminMembershipCheckout(
  input: {
    clientId: string;
    productId: string;
    origin: string;
  } & MemberPricingInput & PackDiscountInput,
  dependencies: CheckoutDependencies,
) {
  const [client, product, hasCurrentMembership] = await Promise.all([
    dependencies.findClient(input.clientId),
    dependencies.findProduct(input.productId),
    dependencies.hasCurrentMembership(input.clientId),
  ]);
  if (!client) throw new Error('Client not found.');
  const pack = isAdminEightPack(product);
  if (!product || (!pack && !isAdminPaidMembershipProduct(product))) {
    throw new Error('This plan is not available for paid membership checkout.');
  }
  if (hasCurrentMembership && !pack) {
    throw new Error('This client already has a current membership.');
  }

  if (pack && (input.monthlyPrice || input.discountDuration || input.discountMonths)) throw Error('Recurring pricing cannot be used for a class pack.');
  if (!pack && (input.packDiscountType || input.packDiscountValue)) throw Error('Pack pricing cannot be used for a membership.');
  const quote = pack ? adminPackQuote(input, product.priceCents) : null;
  const pricing = pack ? null : parseMemberPricing(input, product.priceCents);
  if (pricing && product.billingInterval !== 'MONTHLY')
    throw Error('Client pricing is only supported for monthly memberships.');
  if (pricing?.amountOff && !dependencies.createClientDiscount)
    throw Error('Client pricing is unavailable. No purchase was started.');
  const purchase = await dependencies.createPurchase({
    userId: client.id,
    productId: product.id,
    amountCents: quote?.amountCents ?? pricing?.monthlyCents ?? product.priceCents,
    policyAcceptance: {
      source: 'ADMIN_CHECKOUT',
      ...(quote ? { adminPackQuote: quote, adminPackClient: { email: client.email, stripeCustomerId: client.stripeCustomerId } } : {}),
      ...(pricing ? { memberPricing: pricing } : {}),
    },
  });
  const verifySession = (
    existing: Awaited<ReturnType<NonNullable<CheckoutDependencies['retrieveCheckoutSession']>>>,
    sessionId: string, expectedCents?: number,
  ) => {
    if (existing.client_reference_id !== purchase.id)
      throw Error('Existing checkout does not match this purchase.');
    if (expectedCents !== undefined && (existing.id !== sessionId || existing.mode !== 'payment' ||
        existing.amount_total !== expectedCents || existing.currency !== 'usd' || existing.subscription ||
        existing.payment_status !== 'unpaid' || existing.payment_intent ||
        existing.metadata?.purchaseId !== purchase.id || existing.metadata?.userId !== client.id ||
        existing.metadata?.productId !== product.id || existing.metadata?.customerEmail !== client.email ||
        (client.stripeCustomerId ? existing.customer !== client.stripeCustomerId : existing.customer != null || existing.customer_email !== client.email)))
      throw Error('The existing pack checkout needs provider identity and payment review.');
    if (expectedCents !== undefined && existing.status === 'open' && !existing.url?.startsWith('https://checkout.stripe.com/'))
      throw Error('Invalid hosted checkout URL.');
  };
  if (purchase.stripeCheckoutSessionId) {
    if (!dependencies.retrieveCheckoutSession)
      throw Error('The existing checkout must be verified before continuing.');
    const existing = await dependencies.retrieveCheckoutSession(
      purchase.stripeCheckoutSessionId,
    );
    verifySession(existing, purchase.stripeCheckoutSessionId, quote?.amountCents);
    if (existing.status === 'open' && existing.url) return existing.url;
    if (existing.status === 'expired') {
      await dependencies.failPurchase(purchase.id);
      throw Error(
        'The previous checkout expired. Review the membership and start a new checkout.',
      );
    }
    throw Error(
      'The existing checkout is processing or completed. Refresh the client before another billing action.',
    );
  }
  const origin = input.origin.replace(/\/$/, '');
  try {
    const couponId = pricing?.amountOff
      ? await dependencies.createClientDiscount!(
          pricing,
          product,
          client.id,
          purchase.id,
        )
      : null;
    const session = await dependencies.createCheckoutSession(
      {
        mode: pack ? 'payment' : 'subscription',
        ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
        ...buildCheckoutWalletParameters(),
        ...(client.stripeCustomerId
          ? { customer: client.stripeCustomerId }
          : { customer_email: client.email }),
        line_items: quote ? [{ price_data: { currency: 'usd', unit_amount: quote.amountCents, product_data: { name: product.name } }, quantity: 1 }] : [{ price: product.stripePriceId, quantity: 1 }],
        billing_address_collection: 'required',
        client_reference_id: purchase.id,
        metadata: {
          purchaseId: purchase.id,
          productId: product.id,
          userId: client.id,
          customerName: client.name || '',
          customerEmail: client.email,
          initiatedBy: 'ADMIN',
          ...attributionMetadata(client),
        },
        ...(!pack ? { subscription_data: {
          metadata: {
            purchaseId: purchase.id,
            productId: product.id,
            userId: client.id,
          },
        } } : {}),
        success_url: pack ? `${origin}/member/membership?result=success&plan=eight-class-pack&session_id={CHECKOUT_SESSION_ID}` : `${origin}/admin/members/${client.id}?membership=success`,
        cancel_url: pack ? `${origin}/member/membership?result=cancelled&plan=eight-class-pack` : `${origin}/admin/members/${client.id}?membership=cancelled`,
      },
      `admin-membership-checkout-${purchase.id}`,
    );
    if (!session.url) throw new Error('Stripe did not return a checkout URL.');
    await dependencies.saveCheckoutSession(purchase.id, session.id);
    if (quote) {
      if (!dependencies.retrieveCheckoutSession) throw Error('Provider verification required.');
      const fresh = await dependencies.retrieveCheckoutSession(session.id);
      verifySession(fresh, session.id, quote.amountCents);
      if (fresh.status !== 'open' || !fresh.url) throw Error('Pack checkout is not open.');
      return fresh.url;
    }
    return session.url;
  } catch (error) {
    // A timeout can occur after Stripe created checkout. Keep the pending request
    // so staff cannot accidentally start a second subscription while its result is unknown.
    if (!pack && (error as { type?: string }).type === 'StripeInvalidRequestError') {
      await dependencies.failPurchase(purchase.id);
      throw error;
    }
    throw new Error(
      'Checkout could not be verified. Check this client’s pending purchase in Stripe before starting another. No access was granted.',
    );
  }
}
