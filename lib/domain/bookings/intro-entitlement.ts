import { Prisma } from '@prisma/client';
import { normalizeFriendPhone } from '@/lib/payments/black-friday-new-friend';
import { hasPriorEventGuestCheckIn } from './prior-event-guest-check-in';
import { legacyTrialInactivity } from './legacy-trial-inactivity';
import { paidLegacyTrialPurchases } from './paid-legacy-trial';
import { INTRO_PRODUCT_IDS, introWindow, isTwoWeekAccount } from './two-week-intro';

type Tx = Prisma.TransactionClient;
/** A returning client may have registered a second email. Use both name and cell so a
 * household sharing one number can still book distinct people. Serialize equivalent profiles. */
export async function introClientAccounts(tx: Tx, userId: string) {
  const client = await tx.user.findUnique({ where: { id: userId }, select: { name: true, memberProfile: { select: { phone: true } } } });
  const name = client?.name?.trim().toLowerCase().replace(/\s+/g, ' ');
  const phone = normalizeFriendPhone(client?.memberProfile?.phone);
  if (!name || !phone) return [userId];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'intro-client:' + name + ':' + phone}, 0))`;
  const accounts = await tx.$queryRaw<{ id: string }[]>`SELECT u.id FROM "User" u JOIN "MemberProfile" p ON p."userId" = u.id
    WHERE lower(regexp_replace(trim(u.name), '[[:space:]]+', ' ', 'g')) = ${name}
      AND regexp_replace(p.phone, '[^0-9]', '', 'g') IN (${phone.startsWith('+1') ? phone.slice(2) : phone.slice(1)}, ${phone.slice(1)})`;
  return [...new Set([userId, ...accounts.map(row => row.id)])];
}
async function hasPaidPurchase(tx: Tx, userIds: string[], ignored: string[], plansOnly: boolean) {
  // Exempt only a denied intro with a reconciled owner-approved return of the original payment.
  const matches = await tx.$queryRaw<{ id: string }[]>`SELECT p.id FROM "Purchase" p
    JOIN "Product" product ON product.id = p."productId"
    WHERE p."userId" = ANY(${userIds}::text[]) AND p."paidAt" IS NOT NULL
    AND p.id <> ALL(${ignored}::text[])
    ${plansOnly ? Prisma.sql`AND product.kind <> 'DROP_IN' AND p."amountCents" > 0` : Prisma.empty}
    AND NOT EXISTS (
      SELECT 1 FROM "AuditLog" denied
      JOIN "PaymentRecord" payment ON payment."purchaseId" = p.id AND payment."userId" = p."userId"
        AND payment."stripePaymentIntentId" = p."stripePaymentIntentId"
      JOIN "ApprovedFinancialOperation" op ON op."paymentRecordId" = payment.id AND op.kind = 'REFUND'
        AND op.state = 'SUCCEEDED' AND op."providerId" IS NOT NULL
      JOIN "Refund" receipt ON receipt."purchaseId" = p.id AND receipt."stripeRefundId" = op."providerId"
        AND receipt."amountCents" = op."amountCents"
      WHERE denied.id = 'intro-return:' || p.id AND denied.action = 'purchase.intro-return-required'
        AND denied."entityType" = 'Purchase' AND denied."entityId" = p.id
        AND (p."productId" = ANY(${INTRO_PRODUCT_IDS}::text[]) OR
          (product.kind = 'INTRO_TRIAL' AND product."trialDays" = 7 AND product."billingInterval" = 'ONE_TIME' AND product."priceCents" = 700))
        AND p.status = 'REFUNDED' AND p."amountCents" > 0 AND p."refundedAmountCents" = p."amountCents"
        AND payment.status = 'REFUNDED' AND payment."refundedAmountCents" = p."amountCents"
        AND payment."amountCents" = p."amountCents" AND payment.currency = p.currency
        AND NOT EXISTS (SELECT 1 FROM "CreditAccount" credit WHERE credit."sourcePurchaseId" = p.id)
        AND NOT EXISTS (SELECT 1 FROM "Membership" membership WHERE membership."purchaseId" = p.id)
    ) LIMIT 1`;
  return matches.length > 0;
}

export async function hasPriorStudioAccess(tx: Tx, userIds: string[], excludePurchaseId?: string) {
  const userId = { in: userIds };
  const evidence = await Promise.all([
    hasPriorEventGuestCheckIn(tx, userIds),
    tx.sombleClientProfile.findFirst({ where: { userId, OR: [{ totalWorkouts: { gt: 0 } }, { lastWorkoutAt: { not: null } }] }, select: { id: true } }),
    tx.sombleTransaction.findFirst({ where: { userId, amountCents: { gt: 0 } }, select: { id: true } }),
    tx.commerceOrder.findFirst({ where: { userId, kind: 'EVENT', paidAt: { not: null } }, select: { id: true } }),
    tx.membership.findFirst({ where: { userId }, select: { id: true } }),
    hasPaidPurchase(tx, userIds, excludePurchaseId ? [excludePurchaseId] : [], false),
    tx.attendanceRecord.findFirst({ where: { userId, status: { in: ['ATTENDED', 'CHECKED_IN'] } }, select: { id: true } }),
    tx.booking.findFirst({ where: { userId, status: 'ATTENDED' }, select: { id: true } }),
  ]);
  return evidence.some(Boolean);
}

export async function isTwoWeekIntroEligible(tx: Tx, userIds: string[], excludePurchaseId?: string) {
  const trials = await paidLegacyTrialPurchases(tx, userIds);
  if (!trials.length) return !await hasPriorStudioAccess(tx, userIds, excludePurchaseId);

  const lastPurchase = new Date(Math.max(...trials.map(trial => trial.paidAt.getTime())));
  const { inactiveNow } = await legacyTrialInactivity(tx, userIds, lastPurchase, new Date());
  if (!inactiveNow) return false;

  const userId = { in: userIds };
  const ignored = trials.filter(trial => trial.source === 'purchase').map(trial => trial.id);
  if (excludePurchaseId) ignored.push(excludePurchaseId);
  const importedTrials = trials.filter(trial => trial.source === 'somble').map(trial => trial.id);
  const otherPlans = await Promise.all([
    hasPaidPurchase(tx, userIds, ignored, true),
    tx.sombleTransaction.findFirst({ where: {
      userId, id: { notIn: importedTrials }, amountCents: { gt: 0 },
      contentType: { in: ['Subscription', 'Classpack', 'Class pack', 'Membership'], mode: 'insensitive' },
    }, select: { id: true } }),
    // Renewals and imported membership payments do not always have a Purchase row.
    tx.paymentRecord.findFirst({ where: {
      amountCents: { gt: 0 }, status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] },
      OR: [
        { userId, kind: 'MEMBERSHIP_RENEWAL' },
        { membership: { userId, product: { kind: { notIn: ['INTRO_TRIAL', 'DROP_IN'] } } },
          kind: 'PRODUCT_PURCHASE', OR: [{ purchaseId: null }, { purchaseId: { notIn: ignored } }] },
        { membership: { userId }, kind: 'MEMBERSHIP_RENEWAL' },
      ],
    }, select: { id: true } }),
  ]);
  return !otherPlans.some(Boolean);
}

export function pendingIntro(tx: Tx, userIds: string[]) {
  const userId = { in: userIds };
  return tx.purchase.findFirst({ where: { userId, status: 'PENDING', productId: { in: INTRO_PRODUCT_IDS } } });
}

export async function activateIntroAccount(tx: Tx, account: { id: string; validUntil: Date | null } | undefined, startsAt: Date) {
  if (account && isTwoWeekAccount(account) && !account.validUntil)
    await tx.creditAccount.update({ where: { id: account.id }, data: introWindow(startsAt) });
}

export async function resetUnusedIntro(tx: Tx, snapshot: unknown, now: Date) {
  const id = (snapshot as { creditAccountId?: string } | null)?.creditAccountId;
  if (!id || !isTwoWeekAccount({ id })) return;
  const account = await tx.creditAccount.findUnique({ where: { id } });
  if (!account?.validUntil || now >= account.validFrom) return;
  const remaining = await tx.booking.findFirst({
    where: { userId: account.userId, status: { not: 'CANCELLED' }, policySnapshot: { path: ['creditAccountId'], equals: id } },
    select: { id: true },
  });
  if (!remaining) await tx.creditAccount.update({ where: { id }, data: { validFrom: account.createdAt, validUntil: null } });
}
