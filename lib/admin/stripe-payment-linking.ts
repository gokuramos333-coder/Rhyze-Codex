import { flyerGrantCutoff } from '@/lib/domain/bookings/two-week-intro';
import { hasPriorStudioAccess, introClientAccounts, pendingIntro } from '@/lib/domain/bookings/intro-entitlement';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import type { Prisma, PrismaClient } from '@prisma/client';

const INTRO_TRIAL_DAYS = 7;

type Tx = Prisma.TransactionClient | PrismaClient;

function addDays(date: Date, days: number) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export async function linkStripePaymentRecordToMember(
  tx: Tx,
  input: {
    paymentRecordId: string;
    memberEmail: string;
    actorId?: string | null;
    grantIntroTrial?: boolean;
    activateAt?: Date | null;
    note?: string | null;
  },
) {
  const member = await tx.user.findFirst({
    where: { email: { equals: input.memberEmail.trim(), mode: 'insensitive' } },
    select: { id: true, name: true, email: true, stripeCustomerId: true },
  });
  if (!member) return { ok: false as const, reason: 'member-not-found' as const };

  const payment = await tx.paymentRecord.findUnique({
    where: { id: input.paymentRecordId },
  });
  if (!payment || payment.status === 'FAILED' || payment.status === 'DISPUTED') {
    return { ok: false as const, reason: 'payment-unavailable' as const };
  }
  if (payment.userId && payment.userId !== member.id) {
    return { ok: false as const, reason: 'payment-linked-other-member' as const };
  }

  let purchaseId = payment.purchaseId;
  let membershipId = payment.membershipId;
  let creditAccountId: string | null = null;

  if (input.grantIntroTrial) {
    // Granting is a one-time repair of an unmatched payment. A replay must not
    // reset an existing trial's cancellation, activation or expiry.
    if (payment.purchaseId || payment.membershipId) {
      return { ok: false as const, reason: 'intro-trial-already-granted' as const };
    }
    const existingPurchase = payment.stripePaymentIntentId
      ? await tx.purchase.findUnique({ where: { stripePaymentIntentId: payment.stripePaymentIntentId } })
      : null;
    if (existingPurchase) {
      // A stale unmatched-payment read can precede another grant/cancellation.
      // The admin caller holds this lock until its transaction completes.
      await tx.$queryRaw`SELECT id FROM "Purchase" WHERE id = ${existingPurchase.id} FOR UPDATE`;
      const fresh = await tx.purchase.findUnique({
        where: { id: existingPurchase.id }, include: { membership: true },
      });
      if (!fresh || fresh.membership || fresh.refundedAmountCents > 0 || ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(fresh.status) ||
          await tx.auditLog.findUnique({ where: { id: 'intro-return:' + existingPurchase.id }, select: { id: true } })) {
        return { ok: false as const, reason: 'intro-trial-already-granted' as const };
      }
    }
    if (payment.amountCents !== 700 || payment.currency !== 'usd' || payment.status !== 'SUCCEEDED' || payment.refundedAmountCents > 0) {
      return { ok: false as const, reason: 'intro-payment-amount' as const };
    }
    const product = await tx.product.findFirst({
      where: { kind: 'INTRO_TRIAL', priceCents: 700, isActive: true },
      orderBy: { displayOrder: 'asc' },
    });
    if (!product) return { ok: false as const, reason: 'intro-product-not-found' as const };

    const paidAt = payment.occurredAt || new Date();
    const activateAt = input.activateAt ?? null;
    const currentPeriodEnd = activateAt ? addDays(activateAt, INTRO_TRIAL_DAYS) : null;
    if (Date.now() >= +flyerGrantCutoff) return { ok: false as const, reason: 'intro-flyer-ended' as const };
    await lockMembershipEntitlements(tx, member.id);
    const accounts = await introClientAccounts(tx, member.id);
    if (await pendingIntro(tx, accounts) || await hasPriorStudioAccess(tx, accounts, existingPurchase?.id)) {
      return { ok: false as const, reason: 'intro-trial-already-granted' as const };
    }
    const purchase = existingPurchase
      ? await tx.purchase.update({
          where: { id: existingPurchase.id },
          data: {
            userId: member.id,
            productId: product.id,
            status: 'PAID',
            amountCents: payment.amountCents,
            currency: payment.currency,
            stripeCheckoutSessionId: payment.stripeCheckoutSessionId,
            paidAt,
          },
        })
      : await tx.purchase.create({
          data: {
            userId: member.id,
            productId: product.id,
            status: 'PAID',
            amountCents: payment.amountCents,
            currency: payment.currency,
            stripeCheckoutSessionId: payment.stripeCheckoutSessionId,
            stripePaymentIntentId: payment.stripePaymentIntentId,
            paidAt,
          },
        });
    purchaseId = purchase.id;

    const membership = await tx.membership.upsert({
      where: { purchaseId: purchase.id },
      update: {
        userId: member.id,
        productId: product.id,
        status: 'TRIALING',
        currentPeriodStart: activateAt ?? paidAt,
        currentPeriodEnd,
        activatedAt: activateAt,
      },
      create: {
        userId: member.id,
        productId: product.id,
        purchaseId: purchase.id,
        status: 'TRIALING',
        currentPeriodStart: activateAt ?? paidAt,
        currentPeriodEnd,
        activatedAt: activateAt,
      },
    });
    membershipId = membership.id;

    const creditAccount = await tx.creditAccount.upsert({
      where: { sourcePurchaseId: purchase.id },
      update: {
        userId: member.id,
        label: 'Intro trial — unlimited standard class credits for 7 days',
        isUnlimited: true,
        validFrom: activateAt ?? paidAt,
        validUntil: currentPeriodEnd,
      },
      create: {
        userId: member.id,
        sourcePurchaseId: purchase.id,
        label: 'Intro trial — unlimited standard class credits for 7 days',
        isUnlimited: true,
        validFrom: activateAt ?? paidAt,
        validUntil: currentPeriodEnd,
      },
    });
    creditAccountId = creditAccount.id;
  }

  await tx.paymentRecord.update({
    where: { id: payment.id },
    data: {
      userId: member.id,
      purchaseId,
      membershipId,
      customerName: member.name || payment.customerName,
      customerEmail: member.email,
      stripeCustomerId: payment.stripeCustomerId || member.stripeCustomerId,
    },
  });

  await tx.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      action: input.grantIntroTrial ? 'payment.link-intro-trial' : 'payment.link-member',
      entityType: 'PaymentRecord',
      entityId: payment.id,
      before: { userId: payment.userId, purchaseId: payment.purchaseId, membershipId: payment.membershipId },
      after: {
        userId: member.id,
        memberEmail: member.email,
        purchaseId,
        membershipId,
        creditAccountId,
        activateAt: input.activateAt?.toISOString() ?? null,
        note: input.note ?? null,
      },
    },
  });

  return { ok: true as const, memberId: member.id, purchaseId, membershipId, creditAccountId };
}
