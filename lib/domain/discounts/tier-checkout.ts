import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import {
  assertFinancialSubmission,
  withFinancialRelease,
} from '@/lib/payments/financial-release';
import { introFundingConflict, isJanuaryPurchase } from './january-intro';

export const providerLimits = { timeout: 10000, maxNetworkRetries: 0 };
export const inProgress = 'A discounted checkout is already in progress.';

export function protectedTierWrite<T>(work: () => Promise<T>) {
  return withFinancialRelease(prisma, async (tx, deadline) => {
    await assertFinancialSubmission(tx, deadline);
    return work();
  });
}

type Session = {
  id: string;
  status?: string | null;
  client_reference_id?: string | null;
};
type SessionReader = (id: string) => Promise<Session>;

// Under the same User lock as fresh reservations, account for sessions issued
// by the previous site. Elapsed local time is not proof of provider expiry.
export async function checkPreviousTier(
  tx: Prisma.TransactionClient,
  userId: string,
  retrieve: SessionReader,
) {
  if (
    await tx.membership.findFirst({
      where: {
        userId,
        product: { billingInterval: { not: 'ONE_TIME' } },
        status: { in: ['ACTIVE', 'TRIALING', 'PAUSED', 'PAST_DUE'] },
      },
      select: { id: true },
    })
  )
    throw Error('Existing membership needs review.');
  const previous = await tx.purchase.findMany({
    where: {
      userId,
      product: { billingInterval: { not: 'ONE_TIME' } },
      status: 'PENDING',
    },
    select: { id: true, stripeCheckoutSessionId: true },
    take: 4,
  });
  for (const row of previous) {
    if (!row.stripeCheckoutSessionId) throw Error(inProgress);
    const session = await retrieve(row.stripeCheckoutSessionId);
    if (
      session.id !== row.stripeCheckoutSessionId ||
      session.status !== 'expired' ||
      session.client_reference_id !== row.id
    )
      throw Error(inProgress);
    const cleared = await tx.purchase.updateMany({
      where: {
        id: row.id,
        status: 'PENDING',
        stripeCheckoutSessionId: session.id,
      },
      data: { status: 'FAILED', failedAt: new Date() },
    });
    if (!cleared.count) throw Error(inProgress);
  }
  if (
    previous.length === 4 &&
    (await tx.purchase.count({
      where: {
        userId,
        status: 'PENDING',
        product: { billingInterval: { not: 'ONE_TIME' } },
      },
    }))
  )
    throw Error(inProgress);
}

// Absence of the durable request payload proves the Checkout call has not
// started. Never release a request whose provider outcome is uncertain.
export async function releaseUnissuedTier(userId: string, purchaseId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    const removed =
      await tx.$executeRaw`DELETE FROM "DiscountCheckoutAdmission" WHERE "userId"=${userId}
      AND "purchaseId"=${purchaseId} AND "params" IS NULL AND "sessionId" IS NULL`;
    if (removed) {
      const failed = await tx.purchase.updateMany({
        where: {
          id: purchaseId,
          userId,
          status: 'PENDING',
          stripeCheckoutSessionId: null,
        },
        data: { status: 'FAILED', failedAt: new Date() },
      });
      if (!failed.count) throw Error('Checkout requires reconciliation.');
    }
  });
}

export async function invalidIntroSource(
  tx: Prisma.TransactionClient,
  userId: string,
  quote: unknown,
  at: Date,
) {
  if (!isJanuaryPurchase(quote)) return false;
  const source = await tx.purchase.findUnique({
    where: { id: quote.introPurchaseId },
    include: { creditAccount: true },
  });
  const account = source?.creditAccount;
  return (
    !source ||
    source.userId !== userId ||
    source.status !== 'PAID' ||
    source.refundedAmountCents !== 0 ||
    source.amountCents !== quote.discountCents ||
    source.currency !== 'usd' ||
    !account ||
    account.userId !== userId ||
    account.id !== 'two-week-intro:' + source.id ||
    account.validUntil?.toISOString() !== quote.validUntil ||
    at < account.validFrom ||
    at >= account.validUntil ||
    (await introFundingConflict(tx, userId, source))
  );
}
