import type { Prisma } from '@prisma/client';
import { requestFinancialReview } from './refund-review';

type IntroWithoutAccess = {
  id: string;
  userId: string;
  stripePaymentIntentId: string | null;
  amountCents: number;
  currency: string;
};

export async function recordIntroWithoutAccess(
  tx: Prisma.TransactionClient,
  purchase: IntroWithoutAccess,
  reason: 'flyer_sales_closed' | 'intro_ineligible',
) {
  const hasCharge = purchase.amountCents > 0;
  await tx.auditLog.upsert({
    where: { id: 'intro-return:' + purchase.id }, update: {},
    create: { id: 'intro-return:' + purchase.id, entityType: 'Purchase', entityId: purchase.id,
      action: hasCharge ? 'purchase.intro-return-required' : 'purchase.intro-no-charge',
      after: { reason, amountCents: purchase.amountCents, currency: purchase.currency, paymentIntentId: purchase.stripePaymentIntentId } },
  });
  if (hasCharge) {
    if (!purchase.stripePaymentIntentId) throw Error('Exact intro payment receipt required for owner review.');
    await requestFinancialReview(tx, {
      paymentIntentId: purchase.stripePaymentIntentId,
      reason: 'No intro access was granted. Review the full refund of this original payment.',
    });
  }
  const dedupeKey = 'intro-no-access:' + purchase.id;
  await tx.inAppNotification.upsert({
    where: { dedupeKey }, update: {},
    create: { dedupeKey, userId: purchase.userId, link: '/member/billing', title: 'Your intro offer could not be activated',
      body: hasCharge
        ? 'Your payment was received, and no intro classes were added. The studio owners will review your payment for a full refund. Please do not pay again.'
        : 'No payment was collected and no intro classes were added. Contact the studio if you need help with your eligibility.' },
  });
}
