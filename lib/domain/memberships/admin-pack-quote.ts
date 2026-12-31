import { isProductActiveInWindow } from '@/lib/catalog/product-availability';
export const ADMIN_EIGHT_PACK_ID = 'product-eight-class-pack-2026';
export type PackDiscountInput = {
  packDiscountType?: string;
  packDiscountValue?: string;
  discountReason?: string;
};
export function isAdminEightPack(
  product: {
    id: string;
    kind: string;
    billingInterval: string;
    isActive: boolean;
    priceCents: number;
    includedCredits?: number | null;
    isUnlimited?: boolean;
    alwaysAvailable?: boolean;
    availabilityStart?: Date | null;
    availabilityEnd?: Date | null;
  } | null,
) {
  return Boolean(
    product &&
    product.id === ADMIN_EIGHT_PACK_ID &&
    isProductActiveInWindow({
      ...product,
      alwaysAvailable: product.alwaysAvailable ?? false,
      availabilityStart: product.availabilityStart ?? null,
      availabilityEnd: product.availabilityEnd ?? null,
    }) &&
    product.kind === 'CLASS_PACK' &&
    product.billingInterval === 'ONE_TIME' &&
    product.priceCents === 17900 &&
    product.includedCredits === 8 &&
    product.isUnlimited === false,
  );
}
export function adminPackQuote(input: PackDiscountInput, listCents: number) {
  const type = input.packDiscountType || 'none';
  const value = input.packDiscountValue?.trim() || '';
  const reason = input.discountReason?.trim() || '';
  if (listCents !== 17900) throw Error('Pack catalog requires review.');
  if (type === 'none') {
    if (value || reason) throw Error('Choose a discount type before entering an offer.');
    return {
      version: 1,
      listCents,
      amountCents: listCents,
      discountCents: 0,
      type,
      value: '',
      reason: '',
      credits: 8,
    };
  }
  if (
    !['percent', 'amount'].includes(type) ||
    !/^\d+(\.\d{1,2})?$/.test(value) ||
    reason.length < 3 ||
    reason.length > 240
  )
    throw Error('Enter a valid discount and a reason (3–240 characters).');
  const [whole, fraction = ''] = value.split('.');
  const hundredths = Number(whole + fraction.padEnd(2, '0'));
  const discountCents = type === 'percent' ? Math.round((listCents * hundredths) / 10000) : hundredths;
  if (!Number.isSafeInteger(discountCents) || discountCents <= 0 || listCents - discountCents < 100)
    throw Error('Discount must leave at least $1 to pay.');
  return {
    version: 1,
    listCents,
    amountCents: listCents - discountCents,
    discountCents,
    type,
    value,
    reason,
    credits: 8,
  };
}
