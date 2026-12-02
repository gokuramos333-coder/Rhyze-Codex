import type { Prisma, PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import { assertFinancialSubmission, withFinancialRelease } from '@/lib/payments/financial-release';
import { financialLedgerLock } from '@/lib/payments/refund-review';
import { queueEmail } from '@/lib/notifications/email-queue';
import { assertStripeObjectMode } from '@/lib/payments/stripe-mode';

const requested = 'purchase.intro-return-required';
export async function recordIntroPaymentReturn(tx: Prisma.TransactionClient, purchaseId: string, reason: string) {
  await tx.auditLog.upsert({
    where: { id: 'intro-return:' + purchaseId }, update: {},
    create: { id: 'intro-return:' + purchaseId, entityType: 'Purchase', entityId: purchaseId, action: requested, after: { reason } },
  });
}

/** Signed settlement records the obligation. The scheduled Stripe sync processes it only
 * from the enabled financial deployment, even after the original webhook's retry window. */
export async function reconcileIntroPaymentReturns(db: PrismaClient, stripe: Stripe) {
  const due = await db.$queryRaw<{ id: string }[]>`
    SELECT a."entityId" AS id FROM "AuditLog" a
    WHERE a.action = ${requested} AND NOT EXISTS (
      SELECT 1 FROM "AuditLog" done WHERE done.id = 'intro-return-receipt:' || a."entityId")
    ORDER BY a."createdAt" LIMIT 20`;
  let completed = 0;
  let deferred = 0;
  for (const { id } of due) {
    try {
      const settled = await withFinancialRelease(db, async (tx, deadline) => {
        const purchase = await tx.purchase.findUniqueOrThrow({ where: { id }, include: { product: true, user: true } });
        const intent = purchase.stripePaymentIntentId;
        if (!intent || !purchase.paidAt) throw Error('Missing paid intro receipt.');
        const payment = await tx.paymentRecord.findUniqueOrThrow({ where: { stripePaymentIntentId: intent } });
        if (payment.purchaseId !== id || payment.amountCents !== purchase.amountCents || payment.currency !== purchase.currency) throw Error('Intro receipt requires review.');
        await financialLedgerLock(tx, payment.id);
        if (await tx.auditLog.findUnique({ where: { id: 'intro-return-receipt:' + id } })) return false;
        const pi = await stripe.paymentIntents.retrieve(intent, { expand: ['latest_charge'] }, { timeout: 5000, maxNetworkRetries: 0 });
        assertStripeObjectMode(pi);
        const charge = pi.latest_charge;
        if (!charge || typeof charge === 'string' || charge.disputed || !charge.paid || !charge.captured ||
            charge.amount_captured !== purchase.amountCents || charge.currency !== purchase.currency ||
            pi.status !== 'succeeded' || pi.metadata.purchaseId !== id) throw Error('Unverified intro charge.');
        const previous = await stripe.refunds.list({ charge: charge.id, limit: 100 }, { timeout: 5000, maxNetworkRetries: 0 });
        let refund = previous.data.find(r => r.metadata?.introReturnPurchaseId === id);
        if (!refund) {
          // Any unrelated adjustment requires reconciliation, never a second full refund.
          if (charge.amount_refunded || previous.data.length || previous.has_more) throw Error('Prior intro adjustment requires review.');
          await assertFinancialSubmission(tx, deadline);
          refund = await stripe.refunds.create({ charge: charge.id, amount: purchase.amountCents, metadata: { introReturnPurchaseId: id } },
            { idempotencyKey: 'intro-ineligible-' + id, maxNetworkRetries: 0, timeout: 6000 });
        }
        if (!refund.id || refund.amount !== purchase.amountCents || refund.currency !== purchase.currency ||
            refund.status !== 'succeeded' || refund.charge !== charge.id) return false;
        await tx.auditLog.create({ data: { id: 'intro-return-receipt:' + id, action: 'purchase.intro-return-issued',
          entityType: 'Purchase', entityId: id, after: { refundId: refund.id, amountCents: refund.amount } } });
        await queueEmail(tx, { userId: purchase.userId, to: purchase.user.email, subject: 'Your intro payment is being returned',
          template: 'PAYMENT_REFUND_CONFIRMATION', dedupeKey: 'intro-refund:' + id,
          payload: { name: purchase.user.name ?? 'Rhyzer', itemName: purchase.product.name, amount: refund.amount, billingUrl: '/member/billing' } });
        return true;
      });
      if (settled) completed++; else deferred++;
    } catch { deferred++; }
  }
  return { completed, deferred };
}
