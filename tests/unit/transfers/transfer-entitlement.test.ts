import { describe, expect, it } from 'vitest';
import { transferBookingAccessType, transferEntitlementAllowed } from '@/lib/domain/transfers/transfer-entitlement';

const now = new Date('2026-09-21T16:00Z');
const user = { role: 'INSTRUCTOR', status: 'ACTIVE', instructorProfile: { isActive: true }, memberships: [] };
describe('transfers cannot bypass the original entitlement', () => {
  it('checks the original paid single purchase and the destination against its final New York day', () => {
    const paidAt = new Date('2026-02-01T02:00Z'); // January 31 in New York.
    const sourcePurchase = { paidAt, product: { kind: 'DROP_IN' }, status: 'PAID', refundedAmountCents: 0 };
    const account = { id: 'single', label: 'Single Class', validFrom: paidAt, validUntil: null, sourcePurchase };
    const input = { creditAccountId: account.id, user: { ...user, creditAccounts: [account] }, accessType: 'STANDARD',
      sourceIsEvent: false, destinationIsEvent: false, now: new Date('2026-04-22T12:00Z'), destinationStartsAt: new Date('2026-05-01T03:59:59.999Z') };
    expect(transferEntitlementAllowed(input)).toBe(true);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date('2026-05-01T04:00Z') })).toBe(false);
    for (const invalid of [{ ...sourcePurchase, refundedAmountCents: 1 }, { ...sourcePurchase, status: 'FAILED' },
      { ...sourcePurchase, policyAcceptance: { classTicket: {} } }]) {
      expect(transferEntitlementAllowed({ ...input, user: { ...user, creditAccounts: [{ ...account, sourcePurchase: invalid }] } })).toBe(false);
    }
  });
  it('keeps a VIP event reservation inside its original month even when the membership is paid past month-end', () => {
    const validFrom = new Date('2026-12-01T05:00Z'), validUntil = new Date('2027-01-01T05:00Z');
    const membershipEnd = new Date('2027-01-22T05:00Z');
    const membership = { id: 'vip', userId: 'member', purchaseId: 'paid', status: 'ACTIVE', currentPeriodEnd: membershipEnd,
      product: { kind: 'VIP' }, purchase: { status: 'PAID', paidAt: validFrom,
        creditAccount: { id: 'unlimited', isUnlimited: true, validFrom, validUntil: membershipEnd } } };
    const credit = { id: 'monthly', label: 'Event credit — December 2026 VIP complimentary event credit — expires 2026-12-31',
      isUnlimited: false, sourcePurchaseId: null, validFrom, validUntil };
    const input = { user: { ...user, memberships: [membership], creditAccounts: [credit] }, creditAccountId: credit.id,
      accessType: 'VIP', sourceIsEvent: true, destinationIsEvent: true, now: new Date('2026-12-22T12:00Z'), destinationStartsAt: validUntil };
    expect(transferEntitlementAllowed(input)).toBe(false);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date(+validUntil - 1) })).toBe(true);
    expect(transferEntitlementAllowed({ ...input, sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: input.now })).toBe(false);
  });
  it('keeps a standard-class manual assignment inside its original window during transfer', () => {
    const start = new Date('2026-09-29T17:00Z');
    const end = new Date('2027-02-02T04:59:59.999Z');
    const membership = { id: 'manual', userId: 'member', purchaseId: 'gift', status: 'ACTIVE', currentPeriodEnd: end,
      product: { kind: 'MONTHLY_UNLIMITED', customPlanType: 'COMPLIMENTARY_STANDARD' },
      purchase: { status: 'PAID', paidAt: start, policyAcceptance: { source: 'ADMIN_ASSIGNMENT', accessEndsAt: end.toISOString() },
        creditAccount: { id: 'gift-credit', isUnlimited: true, validFrom: start, validUntil: end } } };
    const input = { accessType: 'STANDARD', creditAccountId: 'gift-credit', user: { ...user, role: 'MEMBER', memberships: [membership] },
      sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: new Date('2027-02-01T17:00Z'), now: start };
    expect(transferEntitlementAllowed(input)).toBe(true);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: end })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date(start.getTime() - 1) })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, now: end })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, user: { ...input.user, memberships: [{ ...membership, status: 'PAUSED' }] } })).toBe(false);
    // An independent purchased credit keeps its existing transfer policy.
    expect(transferEntitlementAllowed({ ...input, creditAccountId: 'paid-credit', destinationStartsAt: end })).toBe(true);
  });
  it('treats unproven legacy STANDARD snapshots with historic VIP benefits as VIP, but preserves actual finite/manual credits', () => {
    const input = { policySnapshot: { accessType: 'STANDARD', accessProductKind: null }, bookingSource: 'MEMBER',
      reservation: null, memberships: [{ product: { kind: 'VIP' }, status: 'EXPIRED' }] };
    expect(transferBookingAccessType(input)).toBe('VIP');
    expect(transferBookingAccessType({ ...input, reservation: { creditAccount: { label: 'Manual class credit', sourcePurchase: null } } })).toBe('STANDARD');
    expect(transferBookingAccessType({ ...input, reservation: { creditAccount: { label: 'VIP complimentary event credit', sourcePurchase: null } } })).toBe('VIP');
    expect(transferBookingAccessType({ ...input, policySnapshot: { ...input.policySnapshot, creditAccountId: 'manual' } })).toBe('STANDARD');
    expect(transferBookingAccessType({ ...input, memberships: [...input.memberships, { status: 'ACTIVE', product: { kind: 'MONTHLY_UNLIMITED', customPlanType: 'COMPLIMENTARY_STANDARD' } }] })).toBe('STANDARD');
  });
  it('preserves only the exact bounded Erika gift for regular classes', () => {
    const membership = { id: 'rhyze-erika-gifted-vip-membership-2026', userId: 'erika', purchaseId: null, status: 'ACTIVE',
      currentPeriodEnd: new Date('2027-02-02T04:59:59.999Z'), product: { kind: 'VIP', slug: 'erika-rivera-gifted-vip' } };
    const input = { accessType: 'VIP', user: { ...user, role: 'MEMBER', memberships: [membership] },
      sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: new Date('2026-10-01T16:00Z'), now };
    expect(transferEntitlementAllowed(input)).toBe(true);
    expect(transferEntitlementAllowed({ ...input, sourceIsEvent: true, destinationIsEvent: true })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: membership.currentPeriodEnd })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, user: { ...input.user, memberships: [{ ...membership, id: 'another-free-vip' }] } })).toBe(false);
  });
  it('does not convert a free regular class into an event', () => {
    expect(transferEntitlementAllowed({ accessType: 'COMPLIMENTARY', user, sourceIsEvent: false, destinationIsEvent: true, destinationStartsAt: now, now })).toBe(false);
  });
  it('rejects expired unpaid VIP transfer access', () => {
    expect(transferEntitlementAllowed({ accessType: 'VIP', user, sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: now, now })).toBe(false);
  });
  it('allows a still-approved instructor regular class and rejects a revoked profile', () => {
    const input = { accessType: 'COMPLIMENTARY', user, sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: now, now };
    expect(transferEntitlementAllowed(input)).toBe(true);
    expect(transferEntitlementAllowed({ ...input, user: { ...user, role: 'MEMBER', instructorProfile: null } })).toBe(false);
  });
});

describe('intro trial transfer window', () => {
  const start = new Date('2026-10-17T15:00:00Z');
  const end = new Date('2026-10-24T15:00:00Z');
  const trial = { id: 'trial', userId: 'member', purchaseId: 'trial-purchase', status: 'TRIALING', activatedAt: start, currentPeriodStart: start, currentPeriodEnd: end,
    product: { kind: 'INTRO_TRIAL' }, purchase: { status: 'PAID', paidAt: new Date('2026-10-14T14:58Z'), creditAccount: { id: 'trial-credit', isUnlimited: true, validFrom: start, validUntil: end } } };
  const input = { accessType: 'INTRO_TRIAL', creditAccountId: null, user: { role: 'MEMBER', status: 'ACTIVE', instructorProfile: null, memberships: [trial] },
    sourceIsEvent: false, destinationIsEvent: false, destinationStartsAt: new Date('2026-10-21T15:00Z'), now: new Date('2026-10-19T01:21Z') };
  it('rejects the reported October 26 self-transfer without a reserved credit account', () => {
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date('2026-10-26T22:10Z') })).toBe(false);
  });
  it('allows only destinations inside the original window, including before activation', () => {
    expect(transferEntitlementAllowed(input)).toBe(true);
    expect(transferEntitlementAllowed({ ...input, now: new Date('2026-10-15T12:00Z') })).toBe(true);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: start })).toBe(true);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date(end.getTime() - 1) })).toBe(true);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: end })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt: new Date(start.getTime() - 1) })).toBe(false);
  });
  it('fails closed for expired, unpaid, cancelled or unanchored trial access', () => {
    expect(transferEntitlementAllowed({ ...input, now: end })).toBe(false);
    for (const change of [{status:'EXPIRED'}, {status:'CANCELLED'}, {activatedAt:null}, {purchase:{...trial.purchase,status:'REFUNDED'}}]) {
      expect(transferEntitlementAllowed({ ...input, user:{...input.user,memberships:[{...trial,...change}]} })).toBe(false);
    }
    expect(transferEntitlementAllowed({ ...input, user:{...input.user,memberships:[]} })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, creditAccountId: 'different-credit' })).toBe(false);
  });
  it('respects a shorter saved end and never extends a trial beyond seven days', () => {
    for (const change of [{currentPeriodEnd:new Date('2026-10-20T15:00Z')}, {purchase:{...trial.purchase,creditAccount:{...trial.purchase.creditAccount,validUntil:new Date('2026-10-20T15:00Z')}}}]) {
      expect(transferEntitlementAllowed({ ...input, user:{...input.user,memberships:[{...trial,...change}]} })).toBe(false);
    }
    expect(transferEntitlementAllowed({...input,destinationStartsAt:new Date('2026-10-26T22:10Z'),user:{...input.user,memberships:[{...trial,currentPeriodEnd:new Date('2026-11-01T15:00Z'),purchase:{...trial.purchase,creditAccount:{...trial.purchase.creditAccount,validUntil:new Date('2026-11-01T15:00Z')}}}]}})).toBe(false);
  });
  it('does not turn an existing trial booking into a purchased membership credit or an event', () => {
    expect(transferEntitlementAllowed({ ...input, sourceIsEvent:true, destinationIsEvent:true })).toBe(false);
    expect(transferEntitlementAllowed({ ...input, destinationStartsAt:end, user:{...input.user,memberships:[trial,{...trial,id:'paid',product:{kind:'LIMITED_MEMBERSHIP'}}]} })).toBe(false);
  });
});
