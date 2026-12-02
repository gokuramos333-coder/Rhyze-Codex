import type { Prisma } from '@prisma/client';

type PaidLegacyTrial = {
  source: 'purchase' | 'somble';
  id: string;
  userId: string;
  paidAt: Date;
  membershipId: string | null;
  creditAccountId: string | null;
};

/** Resolve a paid week to its original access. An imported credit has no purchase FK:
 * the importer identifies it by the plan name and the exact purchase timestamp. */
export function paidLegacyTrialPurchases(tx: Prisma.TransactionClient, userIds: string[]) {
  return tx.$queryRaw<PaidLegacyTrial[]>`
    SELECT 'purchase' AS source, p.id, p."userId", p."paidAt", m.id AS "membershipId", a.id AS "creditAccountId"
    FROM "Purchase" p JOIN "Product" plan ON plan.id = p."productId"
    LEFT JOIN "Membership" m ON m."purchaseId" = p.id AND m."userId" = p."userId"
      AND m."productId" = p."productId" AND m."stripeSubscriptionId" IS NULL
    LEFT JOIN "CreditAccount" a ON a."sourcePurchaseId" = p.id AND a."userId" = p."userId"
      AND NOT EXISTS (SELECT 1 FROM "Membership" switched WHERE switched."purchaseId" = p.id AND switched.id IS DISTINCT FROM m.id)
    WHERE p."userId" = ANY(${userIds}::text[]) AND plan.kind = 'INTRO_TRIAL'
      AND plan."trialDays" = 7 AND plan."billingInterval" = 'ONE_TIME'
      AND p.status = 'PAID' AND p."amountCents" = 700 AND p.currency = 'usd'
      AND p."refundedAmountCents" = 0 AND p."paidAt" IS NOT NULL
      AND p."policyAcceptance"->>'source' IS DISTINCT FROM 'ADMIN_ASSIGNMENT'
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" r WHERE r.id = 'intro-return:' || p.id)
      AND NOT EXISTS (SELECT 1 FROM "PaymentRecord" r WHERE r."purchaseId" = p.id
        AND (r.status <> 'SUCCEEDED' OR r."refundedAmountCents" > 0 OR r."amountCents" <> 700 OR r.currency <> 'usd'
          OR (r."userId" IS NOT NULL AND r."userId" <> p."userId")
          OR (p."stripePaymentIntentId" IS NOT NULL AND r."stripePaymentIntentId" IS NOT NULL
            AND p."stripePaymentIntentId" <> r."stripePaymentIntentId")))
      AND (p."stripePaymentIntentId" ~ '^(pi_|charge_ch_)' OR EXISTS (
        SELECT 1 FROM "PaymentRecord" receipt WHERE receipt."purchaseId" = p.id AND receipt."userId" = p."userId"
          AND receipt.status = 'SUCCEEDED' AND receipt."amountCents" = 700 AND receipt.currency = 'usd'
          AND receipt."refundedAmountCents" = 0 AND receipt."commerceOrderId" IS NULL AND receipt."bookingId" IS NULL
          AND (receipt."stripePaymentIntentId" ~ '^(pi_|charge_ch_)' OR receipt."stripeCheckoutSessionId" ~ '^cs_')))
    UNION ALL
    SELECT 'somble' AS source, s.id, s."userId", s."transferredAt" AS "paidAt", m.id AS "membershipId", a.id AS "creditAccountId"
    FROM "SombleTransaction" s
    LEFT JOIN ("Membership" m JOIN "Product" plan ON plan.id = m."productId" AND plan.kind = 'INTRO_TRIAL')
      ON m."userId" = s."userId" AND m."purchaseId" IS NULL AND m."stripeSubscriptionId" IS NULL
      AND m."currentPeriodStart" = s."transferredAt" AND plan.name = 'Intro Offer 7-Days'
    LEFT JOIN "CreditAccount" a ON a."userId" = s."userId" AND a."sourcePurchaseId" IS NULL
      AND a."validFrom" = s."transferredAt" AND a.label = 'Somble · Intro Offer 7-Days · ' ||
        to_char(s."transferredAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    WHERE s."userId" = ANY(${userIds}::text[]) AND s."amountCents" = 700
      AND trim(s."paymentId") <> '' AND trim(s."transferId") <> ''
      AND (s."contentType" = 'Intro Offer 7-Days' OR (
        s."contentType" = 'Classpack' AND m.id IS NOT NULL AND a."isUnlimited"
        AND plan."priceCents" = 700 AND plan."billingInterval" = 'ONE_TIME'
        AND (plan."trialDays" = 7 OR (plan."trialDays" IS NULL AND plan."customPlanType" = 'Legacy Somble import'))
        AND NOT EXISTS (SELECT 1 FROM "SombleTransaction" other WHERE other."userId" = s."userId"
          AND other."transferredAt" = s."transferredAt" AND other.id <> s.id)
        AND NOT EXISTS (SELECT 1 FROM "Membership" other WHERE other."userId" = m."userId"
          AND other."currentPeriodStart" = m."currentPeriodStart" AND other.id <> m.id)
        AND NOT EXISTS (SELECT 1 FROM "CreditAccount" other WHERE other."userId" = a."userId"
          AND other."validFrom" = a."validFrom" AND other.label LIKE 'Somble · %' AND other.id <> a.id)
        AND NOT EXISTS (SELECT 1 FROM "Purchase" other WHERE other."userId" = s."userId" AND other."paidAt" = s."transferredAt")
      ))
  `;
}
