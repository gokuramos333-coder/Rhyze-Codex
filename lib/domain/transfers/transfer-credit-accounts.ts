import { INTRO_ACCOUNT_PREFIX } from '@/lib/domain/bookings/two-week-intro';
import type { Prisma } from '@prisma/client';
import { OWNER_UNLIMITED_PREFIX } from '@/lib/domain/credits/owner-unlimited-access';
import { GIFT_CREDIT_PREFIX } from '@/lib/domain/credits/gift-credit';
export const transferCreditAccountsInclude = {
  where: {
    OR: [
      { id: { startsWith: INTRO_ACCOUNT_PREFIX } },
      { sourcePurchase: { product: { kind: 'DROP_IN' } } },
      { sourcePurchaseId: null, label: { contains: 'VIP complimentary event credit', mode: 'insensitive' } },
      { sourcePurchaseId: null, label: { startsWith: 'Somble · Intro Offer 7-Days · ' } },
      { sourcePurchaseId: null, id: { startsWith: OWNER_UNLIMITED_PREFIX }, isUnlimited: true },
      { sourcePurchaseId: null, id: { startsWith: GIFT_CREDIT_PREFIX }, isUnlimited: false },
    ],
  },
  select: {
    id: true,
    sourcePurchase: { select: { status: true, refundedAmountCents: true, paidAt: true, policyAcceptance: true, product: { select: { kind: true } } } },
    label: true,
    validFrom: true,
    validUntil: true,
    sourcePurchaseId: true,
    isUnlimited: true,
  },
} satisfies Prisma.User$creditAccountsArgs;
