import { isTwoWeekAccount, introAccountAllows } from '@/lib/domain/bookings/two-week-intro';
import { GIFT_CREDIT_PREFIX, giftCreditAllows } from '@/lib/domain/credits/gift-credit';
import { ownerUnlimitedAccessAllows, type OwnerUnlimitedAccount } from '@/lib/domain/credits/owner-unlimited-access';
import { instructorStandardClassAccess } from '@/lib/domain/bookings/booking-rules';
import { giftedVipThrough, vipCreditBenefit, vipMembershipPaidThrough, type VipEntitlementMembership } from '@/lib/domain/credits/vip-access';
import { bookingAccessType } from '@/lib/domain/bookings/booking-access';
import { isAdminAssignment, manualAssignmentWindowAllows } from '@/lib/domain/credits/manual-assignment-access';
import { evaluateIntroTrialBooking } from '@/lib/domain/bookings/intro-trial-rules';

export function transferBookingAccessType(input: {
  policySnapshot: unknown;
  bookingSource: string;
  reservation: { creditAccount: { label: string; sourcePurchase?: { product: { kind: string } } | null } } | null;
  memberships: { status: string; product: { kind: string; customPlanType?: string | null } }[];
}) {
  const snapshot = input.policySnapshot as Record<string, unknown> | null;
  const reserved = input.reservation?.creditAccount;
  const standardProof = snapshot?.creditAccountId || snapshot?.accessProductKind || reserved;
  const explicitStandardComp = input.memberships.some(m => m.status === 'ACTIVE' && m.product.customPlanType === 'COMPLIMENTARY_STANDARD');
  const unprovenStandard = snapshot?.accessType === 'STANDARD' && !snapshot.accessProductKind && !snapshot.creditAccountId;
  return bookingAccessType({
    policySnapshot: unprovenStandard && (!standardProof || (reserved && vipCreditBenefit(reserved))) ? null : snapshot,
    bookingSource: input.bookingSource,
    reservedProductKind: reserved ? (vipCreditBenefit(reserved) ? 'VIP' : reserved.sourcePurchase?.product.kind ?? 'STANDARD') : null,
    // Historic VIP rows still matter for unproven legacy bookings after expiry.
    activeProductKinds: explicitStandardComp ? ['MONTHLY_UNLIMITED'] : input.memberships.map(m => m.product.kind),
  });
}

export function transferEntitlementAllowed(input: {
  accessType: string;
  creditAccountId?: string | null;
  user: { creditAccounts?: OwnerUnlimitedAccount[]; role: string; status: string; instructorProfile: { isActive: boolean } | null; memberships: (VipEntitlementMembership & { activatedAt?: Date | null })[] };
  sourceIsEvent: boolean;
  destinationIsEvent: boolean;
  destinationStartsAt: Date;
  now: Date;
}) {
  if (input.user.status !== 'ACTIVE' || input.sourceIsEvent !== input.destinationIsEvent) return false;
  if (input.accessType === 'TWO_WEEK_INTRO' || isTwoWeekAccount({ id: input.creditAccountId ?? '' })) {
    const intro = input.user.creditAccounts?.find(account => account.id === input.creditAccountId);
    return Boolean(intro?.validUntil && introAccountAllows({ ...intro, sourcePurchase: intro.sourcePurchase as { status: string; refundedAmountCents: number } | undefined }, input.destinationStartsAt, input.destinationIsEvent));
  }
  if (input.creditAccountId?.startsWith(GIFT_CREDIT_PREFIX)) {
    const gift = input.user.creditAccounts?.find(a => a.id === input.creditAccountId);
    return Boolean(gift && giftCreditAllows(gift, input.now, input.destinationStartsAt, input.destinationIsEvent));
  }
  // Trial bookings often have no RESERVE entry or creditAccountId: unlimited
  // access still has a fixed window. A transfer must never activate a new week
  // or silently consume a different membership instead of its original trial.
  if (input.accessType === 'INTRO_TRIAL') return input.user.memberships.some(m => {
    const account = m.purchase?.creditAccount;
    if (m.product.kind !== 'INTRO_TRIAL' || !['TRIALING', 'ACTIVE'].includes(m.status) ||
      !m.activatedAt || !m.currentPeriodEnd || !m.purchase?.paidAt ||
      !['PAID', 'PARTIALLY_REFUNDED'].includes(m.purchase.status) ||
      !account?.validUntil || !account.isUnlimited ||
      (input.creditAccountId && account.id !== input.creditAccountId)) return false;
    const end = Math.min(m.currentPeriodEnd.getTime(), account.validUntil.getTime());
    return input.now.getTime() < end && input.destinationStartsAt.getTime() < end &&
      input.destinationStartsAt >= account.validFrom &&
      evaluateIntroTrialBooking({
        activatedAt: m.activatedAt,
        occurrenceStartsAt: input.destinationStartsAt,
        now: input.now,
        isEvent: input.destinationIsEvent,
      }).allowed;
  });
  const assigned = input.creditAccountId && input.user.memberships.find(m =>
    m.purchase?.creditAccount?.id === input.creditAccountId && isAdminAssignment(m.purchase?.policyAcceptance));
  if (assigned) {
    return assigned.status === 'ACTIVE' && assigned.purchase?.status === 'PAID' &&
      !(assigned.product.customPlanType === 'COMPLIMENTARY_STANDARD' && input.destinationIsEvent) &&
      manualAssignmentWindowAllows({
        policyAcceptance: assigned.purchase.policyAcceptance,
        validFrom: assigned.purchase.creditAccount?.validFrom,
        validUntil: assigned.purchase.creditAccount?.validUntil,
        membershipEnd: assigned.currentPeriodEnd,
        now: input.now, occurrenceStartsAt: input.destinationStartsAt,
      });
  }
  if (input.accessType === 'VIP') return input.user.memberships.some(m => {
    const end = vipMembershipPaidThrough(m, input.now) ?? (!input.destinationIsEvent ? giftedVipThrough(m, input.now) : null);
    return end && input.destinationStartsAt < end;
  });
  if (input.accessType === 'COMPLIMENTARY' && input.creditAccountId?.startsWith('owner-unlimited:')) return !input.destinationIsEvent &&
    Boolean(input.user.creditAccounts?.some(account => account.id === input.creditAccountId && ownerUnlimitedAccessAllows(account, input.now, input.destinationStartsAt)));
  if (input.accessType === 'COMPLIMENTARY') return input.user.role === 'OWNER' ||
    instructorStandardClassAccess({ user: input.user, isEvent: input.destinationIsEvent });
  return true;
}
