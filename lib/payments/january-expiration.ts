import { prisma } from '@/lib/db/prisma';
import { isJanuaryPurchase } from '@/lib/domain/discounts/january-intro';
import {
  invalidIntroSource,
  protectedTierWrite,
  providerLimits,
} from '@/lib/domain/discounts/tier-checkout';
import { getStripe } from '@/lib/payments/stripe';

// The minimum Stripe session lifetime can exceed the remaining intro window.
// This cleanup complements the coupon cutoff and the paid-at settlement check.
export async function expireJanuaryCheckouts(paymentIntentId?: string) {
  const now = new Date();
  if (
    now < new Date('2027-01-01T05:00Z') ||
    now >= new Date('2027-02-15T05:00Z')
  )
    return 0;
  const intro = paymentIntentId
    ? await prisma.purchase.findUnique({
        where: { stripePaymentIntentId: paymentIntentId },
        select: { id: true, userId: true },
      })
    : null;
  if (paymentIntentId && !intro) return 0;
  const deadline = Date.now() + 14_000;
  const limits = { ...providerLimits, timeout: 2500 };
  const page = (cursor?: string) =>
    prisma.purchase.findMany({
      take: 12,
      orderBy: { id: 'asc' },
      where: {
        ...(cursor ? { id: { gt: cursor } } : {}),
        status: 'PENDING',
        stripeCheckoutSessionId: { not: null },
        discountCents: { in: [3900, 6900] },
        ...(intro ? { userId: intro.userId } : {}),
        discountQuote: { path: ['purpose'], equals: 'january-intro-2027-v1' },
      },
      select: {
        id: true,
        userId: true,
        discountQuote: true,
        stripeCheckoutSessionId: true,
      },
    });
  async function expireOne(purchase: Awaited<ReturnType<typeof page>>[number]) {
    const quote = purchase.discountQuote;
    const id = purchase.stripeCheckoutSessionId;
    if (
      !id ||
      !isJanuaryPurchase(quote) ||
      (intro && quote.introPurchaseId !== intro.id) ||
      !(await invalidIntroSource(prisma, purchase.userId, quote, now))
    )
      return 0;
    const stripe = getStripe();
    let session = await stripe.checkout.sessions.retrieve(id, {}, limits);
    if (
      session.id !== id ||
      session.client_reference_id !== purchase.id ||
      session.metadata?.purchaseId !== purchase.id ||
      session.metadata.introPurchaseId !== quote.introPurchaseId
    )
      throw Error('Intro checkout identity mismatch');
    if (session.status === 'open')
      session = await protectedTierWrite(() =>
        stripe.checkout.sessions.expire(
          id,
          {},
          {
            ...limits,
            idempotencyKey: 'intro-expire-' + id,
          },
        ),
      );
    if (session.id !== id || session.status !== 'expired') return 0; // Settling payments require invoice verification.
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${purchase.userId} FOR UPDATE`;
      const count = await tx.purchase.updateMany({
        where: {
          id: purchase.id,
          status: 'PENDING',
          stripeCheckoutSessionId: id,
        },
        data: { status: 'FAILED', failedAt: new Date() },
      });
      if (count.count)
        await tx.$executeRaw`DELETE FROM "DiscountCheckoutAdmission" WHERE "purchaseId"=${purchase.id} AND "sessionId"=${id}`;
      return count.count;
    });
  }
  let cursor: string | undefined;
  let closed = 0;
  let failures = 0;
  // Paginate on an immutable ID. Successful expirations leave the pending set.
  // Keep ambiguous payments intact so a retry can verify the same identity.
  for (;;) {
    const pending = await page(cursor);
    for (let i = 0; i < pending.length; i += 3) {
      if (Date.now() >= deadline)
        throw Error('January checkout cleanup incomplete. Retry required.');
      const batch = pending.slice(i, i + 3);
      const results = await Promise.allSettled(batch.map(expireOne));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') closed += result.value;
        else {
          failures++;
          console.error('January checkout expiry requires review', {
            purchaseId: batch[index].id,
          });
        }
      });
    }
    if (pending.length < 12) break;
    cursor = pending[pending.length - 1].id;
  }
  if (failures)
    throw Error('January checkout expiration failures: ' + failures);
  return closed;
}
