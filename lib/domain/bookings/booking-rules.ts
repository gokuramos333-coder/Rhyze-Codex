import { endOfGiftWindow } from '@/lib/gift-certificates/dates';
import { isVipMonthlyEventCredit, vipMonthlyCreditCovers } from '@/lib/domain/credits/vip-event-policy';
import { isPublicEvent } from '@/lib/catalog/member-class-event';
import { classTicketCanBook, classTicketCanTransfer } from '@/lib/payments/class-ticket';
import type { BookingAccessType } from '@/lib/domain/bookings/cancellation-policy';

export type AttendanceValue =
  | 'CHECKED_IN'
  | 'ATTENDED'
  | 'NO_SHOW'
  | 'LATE_CANCELLED';

export const ATTENDED_RECORD_STATUSES: AttendanceValue[] = [
  'CHECKED_IN',
  'ATTENDED',
];

export function attendanceStatusCountsAsAttended(status: AttendanceValue | string) {
  return ATTENDED_RECORD_STATUSES.includes(status as AttendanceValue);
}

export const WAITLIST_CAPACITY = 5;
export const COMPLIMENTARY_STANDARD_50MIN_PLAN = 'COMPLIMENTARY_STANDARD_50MIN';
export const COMPLIMENTARY_STANDARD_PLAN = 'COMPLIMENTARY_STANDARD';
export const EVENT_CREDIT_LABEL_PREFIX = 'Event credit';

export function waitlistAvailability(waitingCount: number) {
  const remaining = Math.max(0, WAITLIST_CAPACITY - waitingCount);
  return { canJoin: remaining > 0, remaining };
}

export function selectNextWaitlistEntry<
  T extends { status: string; joinedAt: Date },
>(entries: T[]): T | undefined {
  return entries
    .filter((entry) => entry.status === 'WAITING')
    .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime())[0];
}

export function bookingStatusForAttendance(status: AttendanceValue) {
  if (status === 'ATTENDED') return 'ATTENDED' as const;
  if (status === 'NO_SHOW') return 'NO_SHOW' as const;
  if (status === 'LATE_CANCELLED') return 'LATE_CANCELLED' as const;
  return 'CONFIRMED' as const;
}

export function cancellationOutcome(
  startAt: Date,
  cancelledAt: Date,
  cutoffMinutes: number,
) {
  const cutoffAt = startAt.getTime() - cutoffMinutes * 60_000;
  const late = cancelledAt.getTime() >= cutoffAt;
  return {
    status: late ? ('LATE_CANCELLED' as const) : ('CANCELLED' as const),
    restoreCredit: !late,
  };
}

export const INSTRUCTOR_AUGUST_STANDARD_ACCESS_START = new Date('2026-08-01T04:00:00.000Z');
export const INSTRUCTOR_AUGUST_STANDARD_ACCESS_END = new Date('2026-09-01T04:00:00.000Z');

export function creditAccountCanBook(input: { membershipStatus: string | null }) {
  return input.membershipStatus === null || ['ACTIVE', 'TRIALING'].includes(input.membershipStatus);
}

export function complimentaryStandardAccessCanBook(input: {
  customPlanType: string | null | undefined;
  isEvent: boolean;
  durationMinutes: number;
}) {
  if (input.customPlanType === COMPLIMENTARY_STANDARD_PLAN) return !input.isEvent;
  return (
    input.customPlanType !== COMPLIMENTARY_STANDARD_50MIN_PLAN ||
    (!input.isEvent && input.durationMinutes === 50)
  );
}

type EventCreditBooking = {
  isUnlimited?: boolean;
  slug?: string;
  label: string;
  sourceProductKind: string | null | undefined;
  isEvent: boolean;
  className?: string | null;
  instructorName?: string | null;
  occurrenceStartsAt?: Date;
  now?: Date;
  validFrom?: Date;
  validUntil?: Date | null;
};

export function eventCreditCanBook(input: EventCreditBooking) {
  if (input.sourceProductKind || !input.label.startsWith(EVENT_CREDIT_LABEL_PREFIX)) return false;
  if (isVipMonthlyEventCredit(input.label)) return isPublicEvent(input) && vipMonthlyCreditCovers(input);
  return true;
}

export function creditKindAllowsOccurrence(input: EventCreditBooking) {
  if (input.isEvent || isVipMonthlyEventCredit(input.label)) return eventCreditCanBook(input);
  return true;
}

export function noShowFeeDecision(input: {
  activeMemberships: Array<{
    product: { kind: string; trialDays: number | null; priceCents: number };
  }>;
  previousNoShowCount: number;
  bookingSource?: string;
  accessType?: BookingAccessType;
}) {
  if (
    input.bookingSource === 'OWNER_COMPLIMENTARY' ||
    input.accessType === 'COMPLIMENTARY'
  ) {
    return { amountCents: 0, courtesyApplied: true, reason: 'COMPLIMENTARY' as const };
  }
  const hasIntroTrial = input.accessType
    ? input.accessType === 'INTRO_TRIAL'
    : input.activeMemberships.some(
        (membership) =>
          membership.product.kind === 'INTRO_TRIAL' ||
          (membership.product.trialDays === 7 && membership.product.priceCents === 700),
      );
  if (hasIntroTrial) {
    return { amountCents: 1_000, courtesyApplied: false, reason: 'INTRO_TRIAL' as const };
  }

  return { amountCents: 0, courtesyApplied: false, reason: 'NON_TRIAL' as const };
}

export function isStandaloneSingleClassPurchase(productKind: string | null | undefined, policy: unknown) {
  return productKind === 'DROP_IN' && classTicketCanTransfer(policy);
}

/** Exclusive midnight after the three-month anniversary in the studio's timezone. */
export function singleClassCreditValidUntil(paidAt: Date) {
  return new Date(endOfGiftWindow(paidAt, 3).getTime() + 1);
}

export function singleClassCreditExpiresAt(paidAt: Date, validUntil?: Date | null) {
  const cutoff = singleClassCreditValidUntil(paidAt);
  return validUntil && validUntil < cutoff ? validUntil : cutoff;
}

export function standardSingleClassCreditCanBook(input: {
  productKind: string | null | undefined;
  paidAt: Date | null | undefined;
  occurrenceStartsAt: Date;
  isEvent: boolean;
  validUntil?: Date | null;
  purchasePolicy?: unknown;
  purchaseStatus?: string | null;
  refundedAmountCents?: number;
  occurrenceId?: string;
}) {
  if (input.productKind !== 'DROP_IN' || !input.paidAt || input.purchaseStatus !== 'PAID' ||
      input.refundedAmountCents || input.isEvent || input.occurrenceStartsAt < input.paidAt) return false;
  if (!isStandaloneSingleClassPurchase(input.productKind, input.purchasePolicy)) {
    return classTicketCanBook(input.purchasePolicy, input.occurrenceId, input.occurrenceStartsAt) &&
      (!input.validUntil || input.occurrenceStartsAt < input.validUntil);
  }
  return input.occurrenceStartsAt < singleClassCreditExpiresAt(input.paidAt, input.validUntil);
}

export function instructorAugustStandardClassAccess(input: {
  role: string | null | undefined;
  occurrenceStartsAt: Date;
  isEvent: boolean;
}) {
  return (
    input.role === 'INSTRUCTOR' &&
    !input.isEvent &&
    input.occurrenceStartsAt >= INSTRUCTOR_AUGUST_STANDARD_ACCESS_START &&
    input.occurrenceStartsAt < INSTRUCTOR_AUGUST_STANDARD_ACCESS_END
  );
}

export function instructorStandardClassAccess(input: {
  user: { role: string; status: string; instructorProfile: { isActive: boolean } | null } | null;
  isEvent: boolean;
}) {
  return Boolean(!input.isEvent && input.user && ['INSTRUCTOR', 'OWNER', 'ADMIN', 'MANAGER'].includes(input.user.role) &&
    input.user.status === 'ACTIVE' && input.user.instructorProfile?.isActive);
}
