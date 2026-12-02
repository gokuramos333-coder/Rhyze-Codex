import { isStandaloneSingleClassPurchase, singleClassCreditExpiresAt } from '@/lib/domain/bookings/booking-rules';

type CreditAccount = {
  validUntil: Date | null;
  sourcePurchase: {
    product: { kind: string };
    policyAcceptance: unknown;
    paidAt: Date | null;
    status: string;
    refundedAmountCents: number;
  } | null;
};

// Historical standalone purchases have no stored expiry. Resolve the same
// cutoff for balances and selectors without changing any account or ledger.
export function applySingleClassCreditWindows<T extends CreditAccount>(accounts: T[], now: Date): T[] {
  return accounts.flatMap(account => {
    const purchase = account.sourcePurchase;
    if (!purchase || !isStandaloneSingleClassPurchase(purchase.product.kind, purchase.policyAcceptance)) return [account];
    if (!purchase.paidAt || purchase.paidAt > now || purchase.status !== 'PAID' || purchase.refundedAmountCents !== 0) return [];
    const validUntil = singleClassCreditExpiresAt(purchase.paidAt, account.validUntil);
    return now < validUntil ? [{ ...account, validUntil }] : [];
  });
}
