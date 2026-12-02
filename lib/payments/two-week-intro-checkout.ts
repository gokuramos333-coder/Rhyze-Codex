import type Stripe from 'stripe';
import { prisma } from '@/lib/db/prisma';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { isTwoWeekIntroEligible, introClientAccounts, pendingIntro } from '@/lib/domain/bookings/intro-entitlement';

type Outcome = { url: string } | { result: 'trial-ineligible' | 'intro-checkout-pending' | 'checkout-error' };
export async function startIntroCheckout(input: {
  stripe: Stripe; userId: string; productId: string; amountCents: number;
  build: (purchaseId: string) => Promise<Stripe.Checkout.SessionCreateParams>;
}): Promise<Outcome> {
  const { stripe, userId, productId, amountCents } = input;
  for (let attempt = 0; attempt < 2; attempt++) {
    const purchase = await prisma.$transaction(async tx => {
      await lockMembershipEntitlements(tx, userId);
      const accounts = await introClientAccounts(tx, userId);
      if (!await isTwoWeekIntroEligible(tx, accounts)) return null;
      const pending = await pendingIntro(tx, accounts);
      return pending ?? tx.purchase.create({ data: { userId, productId, amountCents } });
    });
    if (!purchase) return { result: 'trial-ineligible' };
    if (purchase.userId !== userId) {
      // Never expose, expire or reuse another account's open checkout.
      if (!purchase.stripeCheckoutSessionId) return { result: 'trial-ineligible' };
      const other = await stripe.checkout.sessions.retrieve(purchase.stripeCheckoutSessionId);
      if (other.status !== 'expired') return { result: 'trial-ineligible' };
      await prisma.purchase.updateMany({ where: { id: purchase.id, status: 'PENDING', stripeCheckoutSessionId: other.id }, data: { status: 'FAILED', failedAt: new Date() } });
      continue;
    }
    let session: Stripe.Checkout.Session;
    if (purchase.stripeCheckoutSessionId) {
      session = await stripe.checkout.sessions.retrieve(purchase.stripeCheckoutSessionId);
    } else {
      // Reconcile an ambiguous provider response after the idempotency retention window.
      // An explicit expiry makes it impossible for a recovered expired session to be paid later.
      const created = Math.floor(purchase.createdAt.getTime() / 1000);
      const expires = created + 2 * 3600;
      if (Date.now() / 1000 >= expires - 31 * 60) {
        let recovered: Stripe.Checkout.Session | null = null;
        for await (const candidate of stripe.checkout.sessions.list({ created: { gte: created - 60, lte: expires }, limit: 100 })) {
          if (candidate.client_reference_id === purchase.id) { recovered = candidate; break; }
        }
        if (!recovered) {
          if (Date.now() / 1000 < expires + 60) return { result: 'intro-checkout-pending' };
          await prisma.purchase.updateMany({ where: { id: purchase.id, status: 'PENDING', stripeCheckoutSessionId: null }, data: { status: 'FAILED', failedAt: new Date() } });
          continue;
        }
        session = recovered;
      } else {
        if (purchase.productId !== productId) return { result: 'intro-checkout-pending' };
        session = await stripe.checkout.sessions.create({ ...await input.build(purchase.id), expires_at: expires },
          { idempotencyKey: 'intro-checkout-' + purchase.id });
      }
      await prisma.purchase.updateMany({ where: { id: purchase.id, status: 'PENDING', stripeCheckoutSessionId: null }, data: { stripeCheckoutSessionId: session.id } });
    }
    if (session.status === 'complete') return { result: 'intro-checkout-pending' };
    if (session.status === 'open' && purchase.productId === productId && session.url) return { url: session.url };
    if (session.status === 'open' && purchase.productId !== productId) session = await stripe.checkout.sessions.expire(session.id);
    if (session.status !== 'expired') return { result: 'intro-checkout-pending' };
    await prisma.purchase.updateMany({ where: { id: purchase.id, status: 'PENDING', stripeCheckoutSessionId: session.id }, data: { status: 'FAILED', failedAt: new Date() } });
  }
  return { result: 'intro-checkout-pending' };
}
