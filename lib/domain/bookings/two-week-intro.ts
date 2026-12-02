import { zonedLocalDateTimeToDate } from '@/lib/domain/schedule/recurrence-service';

export const INTRO_PRODUCT_IDS = ['intro-three-classes', 'intro-unlimited-two-weeks'];
export const INTRO_ACCOUNT_PREFIX = 'two-week-intro:';
const studioZone = 'America/New_York';
const studioDate = new Intl.DateTimeFormat('en-CA', { timeZone: studioZone, year: 'numeric', month: '2-digit', day: '2-digit' });

export function isNewIntro(productId: string) {
  return INTRO_PRODUCT_IDS.includes(productId);
}

export function isSevenDayFlyer(product: { kind: string; trialDays: number | null; priceCents: number; billingInterval: string }) {
  return product.kind === 'INTRO_TRIAL' && product.trialDays === 7 &&
    product.priceCents === 700 && product.billingInterval === 'ONE_TIME';
}

export function isTwoWeekAccount(account: { id?: string } | null | undefined) {
  return account?.id?.startsWith(INTRO_ACCOUNT_PREFIX) === true;
}

export const flyerGrantCutoff = new Date('2027-01-01T05:00:00Z');

export function introWindow(occurrence: Date) {
  const parts = studioDate.formatToParts(occurrence);
  const part = (key: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === key)?.value);
  const midnight = (days: number) => {
    const key = new Date(Date.UTC(part('year'), part('month') - 1, part('day') + days)).toISOString().slice(0, 10);
    return zonedLocalDateTimeToDate(key + 'T00:00', studioZone);
  };
  return { validFrom: midnight(0), validUntil: midnight(14) };
}

type IntroAccount = { id?: string; validFrom?: Date; validUntil?: Date | null; sourcePurchase?: { status?: string; refundedAmountCents?: number } | null };

export function introAccountAllows(account: IntroAccount, occurrence: Date, isEvent: boolean) {
  if (!isTwoWeekAccount(account)) return true;
  if (isEvent || account.sourcePurchase?.status !== 'PAID' || account.sourcePurchase.refundedAmountCents !== 0) return false;
  return !account.validUntil || Boolean(account.validFrom && occurrence >= account.validFrom && occurrence < account.validUntil);
}

// A class scheduled in the future can start a window before its first day arrives.
export const bookableCreditStart = (now: Date) => ({
  OR: [{ validFrom: { lte: now } }, { id: { startsWith: INTRO_ACCOUNT_PREFIX } }],
});
