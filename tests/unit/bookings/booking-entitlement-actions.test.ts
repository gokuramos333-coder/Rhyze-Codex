import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => {
  const tx = {
    waitlistEntry: { findUnique: vi.fn(), count: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    $executeRaw: vi.fn(), user: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    classOccurrence: { findUnique: vi.fn(), findFirst: vi.fn() }, waiverVersion: { findFirst: vi.fn() }, waiverAcceptance: { findUnique: vi.fn() },
    booking: { findUniqueOrThrow: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    membership: { findFirst: vi.fn(), findMany: vi.fn() }, creditAccount: { findMany: vi.fn() },
    creditLedgerEntry: { create: vi.fn(), findFirst: vi.fn() }, auditLog: { create: vi.fn() }, bookingTransfer: { create: vi.fn() },
  };
  return { tx, actor: { id: 'instructor', email: 'instructor@example.test', role: 'INSTRUCTOR' }, queue: vi.fn(), charge: vi.fn() };
});
vi.mock('@/lib/db/prisma', () => ({ prisma: { ...mocks.tx, $transaction: async (fn: (tx: typeof mocks.tx) => unknown) => fn(mocks.tx) } }));
vi.mock('@/lib/auth/session', () => ({ requireArea: async () => mocks.actor, requireApprovedOwner: async () => ({ id: 'admin', email: 'admin@example.test' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Error(url); } }));
vi.mock('@/lib/notifications/email-queue', () => ({ queueEmail: mocks.queue }));
vi.mock('@/lib/payments/attendance-fee', () => ({ chargeAttendanceFee: mocks.charge, refundAttendanceFee: vi.fn() }));
import { bookOccurrenceAction } from '@/app/(portal)/member/bookings/actions';
import { addMemberToClassAction } from '@/app/(studio)/admin/schedule/[occurrenceId]/roster/actions';
import { rescheduleMemberBookingAction } from '@/app/(portal)/member/bookings/reschedule/actions';
import { transferBookingAction } from '@/app/(portal)/instructor/classes/[occurrenceId]/transfers/actions';

const now = new Date('2026-09-21T16:00Z');
const end = new Date('2026-10-03T16:00Z');
function fixture(isEvent = false, role = 'INSTRUCTOR') {
  const membership = { id: 'vip', userId: 'instructor', purchaseId: 'paid', status: 'ACTIVE', currentPeriodEnd: end,
    product: { kind: 'VIP' }, purchase: { status: 'PAID', paidAt: now, creditAccount: { isUnlimited: true, validFrom: now, validUntil: end } } };
  const user = { ...mocks.actor, role, status: 'ACTIVE', instructorProfile: { isActive: true }, memberships: [] as typeof membership[] };
  const occurrence = { id: 'class', status: 'SCHEDULED', startAt: new Date('2026-09-22T16:00Z'), endAt: new Date('2026-09-22T16:50Z'), capacity: 25, historicalSignupCount: 0, _count: { bookings: 0 },
    template: { name: 'Test class', isEvent, durationMinutes: 50, slug: 'test' }, instructor: { name: 'Teacher' } };
  mocks.tx.user.findUnique.mockResolvedValue(user); mocks.tx.user.findFirst.mockResolvedValue(user); mocks.tx.user.findMany.mockResolvedValue([user]);
  mocks.tx.classOccurrence.findUnique.mockResolvedValue(occurrence);
  mocks.tx.waiverVersion.findFirst.mockResolvedValue({ id: 'waiver' }); mocks.tx.waiverAcceptance.findUnique.mockResolvedValue({ id: 'accepted' });
  mocks.tx.booking.findUniqueOrThrow.mockImplementation(async (args: any) => { const row = await mocks.tx.booking.findUnique(args); if (!row) throw Error('Missing booking fixture'); return row; });
  mocks.tx.booking.findUnique.mockResolvedValue(null); mocks.tx.booking.findFirst.mockResolvedValue(null); mocks.tx.booking.count.mockResolvedValue(0);
  mocks.tx.booking.create.mockResolvedValue({ id: 'booking' }); mocks.tx.booking.upsert.mockResolvedValue({ id: 'booking' });
  mocks.tx.membership.findFirst.mockResolvedValue(null);
  mocks.tx.membership.findMany.mockImplementation(async () => user.memberships);
  const accounts: any[] = [{ id: 'finite', isUnlimited: false, label: 'Manual class credit', entries: [{ quantity: 1 }], sourcePurchase: null }];
  mocks.tx.creditAccount.findMany.mockResolvedValue(accounts);
  const form = new FormData(); form.set('occurrenceId', 'class'); form.set('memberQuery', 'instructor@example.test');
  return { user, occurrence, membership, accounts, form };
}
beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(now); });
import { afterEach } from 'vitest';
afterEach(() => vi.useRealTimers());

it('reserves only the renewal-week Saturday with durable contingent VIP funding and no debit', async () => {
  const f = fixture(false, 'MEMBER');
  vi.setSystemTime(new Date('2026-11-03T20:00Z'));
  f.occurrence.startAt = new Date('2026-11-07T16:00Z');
  f.occurrence.endAt = new Date('2026-11-07T16:50Z');
  f.membership.currentPeriodEnd = new Date('2026-11-06T22:09:25Z');
  Object.assign(f.membership, { cancelAtPeriodEnd: false, stripeSubscriptionId: 'sub_synthetic', freezes: [], changeRequests: [], planChanges: [], billingLockToken: null, billingLockNeedsReview: false });
  Object.assign(f.membership.product, { billingInterval: 'MONTHLY', priceCents: 19900 });
  Object.assign(f.membership.purchase.creditAccount, { id: 'vip-unlimited', validUntil: f.membership.currentPeriodEnd });
  f.user.memberships.push(f.membership);
  f.accounts.splice(0, f.accounts.length, { id: 'vip-unlimited', label: 'VIP', isUnlimited: true, validFrom: now, validUntil: f.membership.currentPeriodEnd, entries: [], sourcePurchase: { product: f.membership.product, membership: { id: 'vip', status: 'ACTIVE' } } });
  await expect(bookOccurrenceAction(f.form)).rejects.toThrow('result=confirmed');
  expect(mocks.tx.booking.create.mock.calls[0][0].data.policySnapshot.vipRenewalReservation).toEqual({ version: 1, membershipId: 'vip', creditAccountId: 'vip-unlimited', paidThroughAtBooking: '2026-11-06T22:09:25.000Z' });
  expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
  expect(mocks.charge).not.toHaveBeenCalled();
});

describe.each([['self', bookOccurrenceAction], ['admin', addMemberToClassAction]] as const)('%s booking entitlement', (_label, action) => {
  it.each([
    ['last day', '2026-05-01T03:59:59.999Z', 1, true],
    ['following day', '2026-05-01T04:00Z', 1, false],
    ['spent single', '2026-05-01T03:59:59.999Z', 0, false],
  ] as const)('checks legacy standalone single-class access on the %s before spending', async (_name, startsAt, balance, allowed) => {
    const f = fixture(false, 'MEMBER');
    vi.setSystemTime(new Date('2026-04-22T12:00Z'));
    f.occurrence.startAt = new Date(startsAt);
    f.occurrence.endAt = new Date(+f.occurrence.startAt + 50 * 60_000);
    f.accounts.splice(0, f.accounts.length, { id: 'legacy-single', isUnlimited: false, label: 'Single Class', validUntil: null,
      entries: [{ quantity: 1 }, { quantity: balance - 1 }], sourcePurchase: { status: 'PAID', refundedAmountCents: 0,
        paidAt: new Date('2026-02-01T02:00Z'), product: { kind: 'DROP_IN', includedCredits: 1 } } });
    await expect(action(f.form)).rejects.toThrow(allowed ? /confirmed|member-added/ : /access|member-no-credit/);
    if (allowed) expect(mocks.tx.creditLedgerEntry.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ data: expect.objectContaining({ creditAccountId: 'legacy-single', quantity: -1 }) }));
    else expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
  });
  it('books a November Tricia event with the existing monthly credit once', async () => {
    const f = fixture(true, 'MEMBER');
    vi.setSystemTime(new Date('2026-11-02T17:00Z'));
    f.occurrence.startAt = new Date('2026-11-15T17:00Z');
    f.occurrence.endAt = new Date('2026-11-15T18:15Z');
    f.occurrence.instructor.name = 'Tricia Johnsen';
    f.membership.currentPeriodEnd = new Date('2026-12-01T05:00Z');
    f.membership.purchase.creditAccount.validUntil = f.membership.currentPeriodEnd;
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, { id: 'november-event', label: 'Event credit — November 2026 VIP complimentary event credit', isUnlimited: false, validFrom: new Date('2026-11-01T04:00Z'), validUntil: new Date('2026-12-01T05:00Z'), entries: [{ quantity: 1 }], sourcePurchase: null });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    expect(mocks.tx.creditLedgerEntry.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({ creditAccountId: 'november-event', quantity: -1 }) }));
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it.each([
    ['Tricia specialty', true, 'tricia-workshop', true],
    ['public member-class event', false, 'soul-line-dancing-rachel', true],
    ['standard class', false, 'regular-class', false],
  ] as const)('uses a December VIP credit only for a studio event: %s', async (_name, isEvent, slug, admitted) => {
    const f = fixture(isEvent, 'MEMBER');
    const validFrom = new Date('2026-12-01T05:00Z');
    const validUntil = new Date('2027-01-01T05:00Z');
    vi.setSystemTime(new Date('2026-12-02T16:00Z'));
    Object.assign(f.occurrence.template, { slug, name: 'Guest workshop', dropInPriceCents: 8900 });
    Object.assign(f.occurrence, { startAt: new Date('2026-12-20T17:00Z'), endAt: new Date('2026-12-20T18:00Z') });
    f.occurrence.instructor.name = 'Tricia Johnsen';
    f.membership.currentPeriodEnd = validUntil;
    f.membership.purchase.creditAccount.validUntil = validUntil;
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, {
      id: 'december-grant', label: 'Event credit — December 2026 VIP complimentary event credit — expires 2026-12-31',
      isUnlimited: false, validFrom, validUntil, entries: [{ quantity: 1 }], sourcePurchase: null,
    });
    await expect(action(f.form)).rejects.toThrow(admitted ? /confirmed|member-added/ : /access|member-no-credit/);
    if (admitted) expect(mocks.tx.creditLedgerEntry.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ data: expect.objectContaining({ creditAccountId: 'december-grant', quantity: -1 }) }));
    else expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it.each(['expired', 'outside-credit-window', 'spent', 'ordinary', 'unpaid', 'future-policy'])('denies November benefit misuse: %s', async reason => {
    const f = fixture(true, 'MEMBER');
    vi.setSystemTime(new Date('2026-11-02T17:00Z'));
    f.occurrence.startAt = new Date(reason === 'future-policy' ? '2026-12-15T17:00Z' : '2026-11-15T17:00Z');
    f.occurrence.endAt = new Date(f.occurrence.startAt.getTime() + 75 * 60000);
    f.occurrence.instructor.name = 'Tricia Johnsen';
    f.membership.currentPeriodEnd = new Date('2027-01-01T05:00Z');
    f.membership.purchase.creditAccount.validUntil = f.membership.currentPeriodEnd;
    if (reason === 'unpaid') f.membership.purchase.status = 'FAILED';
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, { id: 'november-event', label: reason === 'ordinary' ? 'Manual class credit' : 'Event credit — November 2026 VIP complimentary event credit', isUnlimited: false, validFrom: new Date('2026-11-01T04:00Z'), validUntil: new Date(reason === 'expired' ? '2026-11-02T17:00Z' : reason === 'outside-credit-window' ? '2026-11-15T17:00Z' : '2027-01-01T05:00Z'), entries: [{ quantity: reason === 'spent' ? 0 : 1 }], sourcePurchase: null });
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.create).not.toHaveBeenCalled(); expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it.each([[30, 50, true], [50, 75, false]])('uses occurrence duration for complimentary access (template %s, actual %s)', async (templateMinutes, actualMinutes, allowed) => {
    const f = fixture(false, 'MEMBER');
    f.occurrence.template.durationMinutes = templateMinutes;
    f.occurrence.endAt = new Date(f.occurrence.startAt.getTime() + actualMinutes * 60000);
    f.accounts.splice(0, f.accounts.length, { id: 'comp', label: 'Comp', isUnlimited: true, sourcePurchase: { product: { kind: 'MONTHLY_UNLIMITED', customPlanType: 'COMPLIMENTARY_STANDARD_50MIN' }, membership: { status: 'ACTIVE' } } });
    await expect(action(f.form)).rejects.toThrow(allowed ? /confirmed|member-added/ : /access|member-no-credit/);
  });
  it('prefers paid VIP unlimited access over an older event credit for Rachel only', async () => {
    const f = fixture(false, 'MEMBER');
    f.occurrence.template.slug = 'soul-line-dancing-rachel';
    f.occurrence.template.durationMinutes = 60;
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length,
      { id: 'monthly-event', label: 'Event credit — VIP complimentary', isUnlimited: false, entries: [{ quantity: 1 }], sourcePurchase: null },
      { id: 'vip-unlimited', label: 'VIP', isUnlimited: true, entries: [], sourcePurchase: { product: { kind: 'VIP' }, membership: { id: 'vip', status: 'ACTIVE' } } });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    const saved = _label === 'self' ? mocks.tx.booking.create.mock.calls[0][0].data : mocks.tx.booking.upsert.mock.calls[0][0].create;
    expect(saved.policySnapshot.creditAccountId).toBe('vip-unlimited');
    expect(saved.policySnapshot.accessType).toBe('VIP');
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it.each(['LIMITED_MEMBERSHIP', 'MONTHLY_UNLIMITED', 'CLASS_PACK'])('Rachel accepts a valid %s account and debits finite access once', async kind => {
    const f = fixture(false, 'MEMBER');
    f.occurrence.template.slug = 'soul-line-dancing-rachel';
    f.occurrence.template.durationMinutes = 60;
    f.accounts.splice(0, f.accounts.length, { id: 'class-access', label: 'Plan credits', isUnlimited: kind === 'MONTHLY_UNLIMITED', entries: [{ quantity: 2 }], sourcePurchase: { product: { kind, includedCredits: 8 }, membership: { id: 'plan', status: 'ACTIVE' } } });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    if (kind === 'MONTHLY_UNLIMITED') expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    else expect(mocks.tx.creditLedgerEntry.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: expect.objectContaining({ creditAccountId: 'class-access', quantity: -1 }) }));
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it('does not extend Rachel unlimited access to another specialty event', async () => {
    const f = fixture(true, 'MEMBER');
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, { id: 'vip-unlimited', label: 'VIP', isUnlimited: true, entries: [], sourcePurchase: { product: { kind: 'VIP' }, membership: { id: 'vip', status: 'ACTIVE' } } });
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.booking.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
  });
  it.each(['within', 'end', 'before-start'])('enforces the selected class date for a corrected manual assignment: %s', async position => {
    const f = fixture(false, 'MEMBER');
    const giftEnd = new Date('2027-02-02T04:59:59.999Z');
    const giftStart = position === 'before-start' ? new Date('2026-09-23T16:00Z') : now;
    f.occurrence.startAt = position === 'end' ? giftEnd : position === 'within' ? new Date('2027-02-01T17:00Z') : new Date('2026-09-22T16:00Z');
    f.occurrence.endAt = new Date(f.occurrence.startAt.getTime() + 50 * 60_000);
    f.accounts.splice(0, f.accounts.length, { id: 'gift', label: 'Complimentary regular classes', isUnlimited: true, validFrom: giftStart, validUntil: giftEnd,
      sourcePurchase: { policyAcceptance: { source: 'ADMIN_ASSIGNMENT', accessEndsAt: giftEnd.toISOString() }, product: { kind: 'VIP' },
        membership: { id: 'manual', status: 'ACTIVE', product: { kind: 'MONTHLY_UNLIMITED', customPlanType: 'COMPLIMENTARY_STANDARD' } } } });
    await expect(action(f.form)).rejects.toThrow(position === 'within' ? /confirmed|member-added/ : /access|member-no-credit/);
    if (position !== 'within') {
      expect(mocks.tx.booking.create).not.toHaveBeenCalled(); expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
    }
  });
  it('uses a September-paid ticket only for its purchased October occurrence, preserving scope in the booking', async () => {
    const f = fixture(false, 'MEMBER');
    f.occurrence.startAt = new Date('2026-10-16T23:30:00Z');
    f.occurrence.endAt = new Date('2026-10-17T00:20:00Z');
    const classTicket = { occurrenceId: 'class', name: 'Soul Line', startAt: f.occurrence.startAt.toISOString(), endAt: f.occurrence.endAt.toISOString(), amountCents: 1500 };
    f.accounts.splice(0, f.accounts.length, { id: 'ticket', label: 'Single-class ticket', isUnlimited: false, validUntil: f.occurrence.endAt, entries: [{ quantity: 1 }], sourcePurchase: { status: 'PAID', refundedAmountCents: 0, paidAt: now, policyAcceptance: { classTicket }, product: { kind: 'DROP_IN', includedCredits: 1 }, membership: null } });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    const saved = _label === 'self' ? mocks.tx.booking.create.mock.calls[0][0].data : mocks.tx.booking.upsert.mock.calls[0][0].create;
    expect(saved.policySnapshot.classTicket).toEqual(classTicket);
    expect(mocks.tx.creditLedgerEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ creditAccountId: 'ticket', quantity: -1 }) }));
  });
  it.each(['REFUNDED', 'PARTIALLY_REFUNDED', 'FAILED', 'REVIEW', 'RESCHEDULED'])('rejects a bound ticket with %s history before reserving credit', async (history) => {
    const f = fixture(false, 'MEMBER');
    const classTicket = { occurrenceId: 'class', name: 'Soul Line', startAt: f.occurrence.startAt.toISOString(), endAt: f.occurrence.endAt.toISOString(), amountCents: 1500 };
    const policy: any = { classTicket };
    if (history === 'REVIEW') policy.classTicketFulfillment = { status: 'REVIEW', reason: 'Class filled' };
    if (history === 'RESCHEDULED') classTicket.startAt = new Date(f.occurrence.startAt.getTime() - 86400000).toISOString();
    f.accounts.splice(0, f.accounts.length, { id: 'ticket', label: 'Single-class ticket', isUnlimited: false, validUntil: null, entries: [{ quantity: 1 }], sourcePurchase: { status: ['REVIEW', 'RESCHEDULED'].includes(history) ? 'PAID' : history, refundedAmountCents: history.includes('REFUNDED') ? 1500 : 0, paidAt: now, policyAcceptance: policy, product: { kind: 'DROP_IN', includedCredits: 1 }, membership: null } });
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
  });
  it('does not spend a discounted or cancellation-released ticket on another class', async () => {
    const f = fixture(false, 'MEMBER');
    f.accounts.splice(0, f.accounts.length, { id: 'ticket', label: 'Single-class ticket', isUnlimited: false, entries: [{ quantity: 1 }, { quantity: -1 }, { quantity: 1 }], sourcePurchase: { status: 'PAID', refundedAmountCents: 0, paidAt: now, policyAcceptance: { classTicket: { occurrenceId: 'another-class', name: 'Soul Line', startAt: f.occurrence.startAt.toISOString(), endAt: f.occurrence.endAt.toISOString(), amountCents: 1500 } }, product: { kind: 'DROP_IN', includedCredits: 1 }, membership: null } });
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.create).not.toHaveBeenCalled();
    expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
  });
  it.each([rescheduleMemberBookingAction, transferBookingAction])('rejects transferring an occurrence-bound ticket before any fee or booking mutation', async (transfer) => {
    const f = fixture(false, 'MEMBER');
    const booking = { updatedAt: now, id: 'booking', source: 'MEMBER', status: 'CONFIRMED', occurrenceId: 'class', userId: mocks.actor.id, user: f.user, policySnapshot: { classTicket: { occurrenceId: 'class' } }, occurrence: { ...f.occurrence, instructorId: mocks.actor.id } };
    mocks.tx.booking.findUnique.mockResolvedValue(booking);
    mocks.tx.booking.findFirst.mockResolvedValue(booking);
    mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    const form = new FormData(); form.set('bookingId', 'booking'); form.set('destinationId', 'expensive-class');
    await expect(transfer(form)).rejects.toThrow(/class-ticket/);
    expect(mocks.charge).not.toHaveBeenCalled();
    expect(mocks.tx.booking.update).not.toHaveBeenCalled();
  });
  it('records bounded gifted VIP provenance without turning the gift into paid VIP or event access', async () => {
    const f = fixture(false, 'MEMBER');
    Object.assign(f.membership, { id: 'rhyze-erika-gifted-vip-membership-2026', purchaseId: null,
      currentPeriodEnd: new Date('2027-02-02T04:59:59.999Z'), product: { kind: 'VIP', slug: 'erika-rivera-gifted-vip' } });
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, 1, { id: 'rhyze-erika-gifted-vip-credit-2026', label: 'UNLIMITED CREDITS VIP', isUnlimited: true, sourcePurchase: null });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    const saved = _label === 'self' ? mocks.tx.booking.create.mock.calls[0][0].data : mocks.tx.booking.upsert.mock.calls[0][0].create;
    expect(saved.policySnapshot.accessType).toBe('VIP');
    f.occurrence.template.isEvent = true;
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
  });
  it.each([rescheduleMemberBookingAction, transferBookingAction])('keeps approved unlinked September VIP provenance through transfer expiry', async (transfer) => {
    const f = fixture(false, 'MEMBER');
    Object.assign(f.user, { id: 'cmryg3hyn000uw9wrjgudtj7l', instructorProfile: null });
    Object.assign(f.membership, { id: 'cms446vbs006fl709vf1ay2ev', userId: f.user.id, purchaseId: null });
    f.user.memberships.push(f.membership);
    f.accounts.splice(0, 1, { id: 'legacy', isUnlimited: true, label: 'VIP membership — unlimited standard class credits — September 2026', sourcePurchase: null });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    const saved = _label === 'self' ? mocks.tx.booking.create.mock.calls[0][0].data : mocks.tx.booking.upsert.mock.calls[0][0].create;
    const booking = { updatedAt: now, ...saved, id: 'booking', source: 'MEMBER', status: 'CONFIRMED', occurrenceId: 'class', user: f.user,
      occurrence: { ...f.occurrence, instructorId: mocks.actor.id } };
    mocks.tx.booking.findUnique.mockResolvedValue(booking);
    mocks.tx.booking.findFirst.mockImplementation(async ({ where }: any) => where.id === 'booking' ? booking : null);
    mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    mocks.tx.classOccurrence.findFirst.mockResolvedValue({ ...f.occurrence, id: 'destination', startAt: new Date('2026-10-02T16:00Z'), endAt: new Date('2026-10-02T16:50Z') });
    const form = new FormData(); form.set('bookingId', 'booking'); form.set('destinationId', 'destination'); form.set('occurrenceId', 'class');
    await expect(transfer(form)).rejects.toThrow(/reschedule-destination|error=destination/);
    expect(mocks.tx.booking.update).not.toHaveBeenCalled();
    expect(saved.policySnapshot.accessType).toBe('VIP');
  });
  it('books approved instructors free in September without consuming their paid credit', async () => {
    const f = fixture();
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    const call = _label === 'self' ? mocks.tx.booking.create.mock.calls[0][0].data : mocks.tx.booking.upsert.mock.calls[0][0].create;
    expect(call.policySnapshot.accessType).toBe('COMPLIMENTARY');
  });
  it('does not give instructors free events', async () => {
    const f = fixture(true);
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.booking.create).not.toHaveBeenCalled(); expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
  });
  it('does not give a revoked instructor free access', async () => {
    const f = fixture(); f.user.instructorProfile.isActive = false; f.accounts.length = 0;
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
  });
  it('rejects stale unlimited credits once a VIP paid period ends', async () => {
    const f = fixture(false, 'MEMBER'); f.membership.currentPeriodEnd = now; f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, { id: 'old-calendar', isUnlimited: true, label: 'VIP membership — unlimited standard class credits — September 2026', sourcePurchase: null });
    await expect(action(f.form)).rejects.toThrow(/access|member-no-credit/);
    expect(mocks.tx.booking.create).not.toHaveBeenCalled(); expect(mocks.tx.booking.upsert).not.toHaveBeenCalled();
  });
  it('allows an actually paid VIP period without charging or reserving another credit', async () => {
    const f = fixture(false, 'MEMBER'); f.user.memberships.push(f.membership);
    f.accounts.splice(0, f.accounts.length, { id: 'paid-account', isUnlimited: true, label: 'VIP', sourcePurchase: { product: { kind: 'VIP' }, membership: { id: 'vip', status: 'ACTIVE' } } });
    await expect(action(f.form)).rejects.toThrow(/confirmed|member-added/);
    expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
  });
});

describe.each([['member', rescheduleMemberBookingAction], ['instructor', transferBookingAction]] as const)('%s transfer fresh entitlement', (_label, transfer) => {
  function transferFixture(snapshot: unknown = { accessType: 'STANDARD', accessProductKind: null }) {
    const f = fixture(false, 'MEMBER'); f.user.memberships.push(f.membership);
    const booking = { updatedAt: now, id: 'booking', userId: f.user.id, source: 'MEMBER', status: 'CONFIRMED', occurrenceId: 'class', user: f.user, policySnapshot: snapshot,
      occurrence: { ...f.occurrence, instructorId: mocks.actor.id } };
    mocks.tx.booking.findUnique.mockResolvedValue(booking);
    mocks.tx.booking.findFirst.mockImplementation(async ({ where }: any) => where.id === 'booking' ? booking : null);
    mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    mocks.tx.classOccurrence.findFirst.mockResolvedValue({ ...f.occurrence, id: 'destination', startAt: new Date('2026-10-04T16:00Z'), endAt: new Date('2026-10-04T16:50Z') });
    const form = new FormData(); form.set('bookingId', 'booking'); form.set('destinationId', 'destination'); form.set('occurrenceId', 'class');
    return { ...f, booking, transferForm: form };
  }
  it.each(['last-day', 'expired', 'funding-missing', 'refunded-during-request'] as const)(
    'checks the original single-class reservation before moving the booking (%s)', async scenario => {
      const f = transferFixture({ accessType: 'STANDARD', accessProductKind: 'DROP_IN' });
      const paidAt = new Date('2026-07-03T20:00Z');
      const credit = { id: 'single', label: 'Single Class', validFrom: paidAt, validUntil: null,
        sourcePurchase: { product: { kind: 'DROP_IN' }, paidAt, status: 'PAID', refundedAmountCents: 0 } };
      Object.assign(f.user, { creditAccounts: scenario === 'funding-missing' ? [] : [credit] });
      mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue({ creditAccount: credit });
      const startsAt = new Date(scenario === 'expired' ? '2026-10-04T04:00Z' : '2026-10-04T03:59:59.999Z');
      mocks.tx.classOccurrence.findFirst.mockResolvedValue({ ...f.occurrence, id: 'destination', startAt: startsAt, endAt: new Date(+startsAt + 50 * 60_000) });
      if (scenario === 'refunded-during-request') {
        mocks.tx.user.findUnique.mockResolvedValueOnce(f.user).mockResolvedValue({ ...f.user, creditAccounts: [
          { ...credit, sourcePurchase: { ...credit.sourcePurchase, status: 'REFUNDED' } },
        ] });
      }
      // An unrelated historic trial cannot veto a booking made with the member's own paid credit.
      if (scenario === 'last-day') mocks.tx.membership.findFirst.mockImplementation(async ({ where }: any) =>
        where.product?.kind === 'INTRO_TRIAL' ? { activatedAt: new Date('2026-08-01T12:00Z') } : null);
      await expect(transfer(f.transferForm)).rejects.toThrow(scenario === 'last-day' ? /rescheduled|transfer=complete/ : /reschedule-destination|error=destination/);
      if (scenario === 'last-day') expect(mocks.tx.booking.update).toHaveBeenCalledOnce();
      else expect(mocks.tx.booking.update).not.toHaveBeenCalled();
      expect(mocks.tx.creditLedgerEntry.create).not.toHaveBeenCalled();
      expect(mocks.charge).not.toHaveBeenCalled();
    },
  );
  it('rejects a manual-assignment transfer at expiry before fees or booking mutation', async () => {
    const f = transferFixture({ accessType: 'STANDARD', accessProductKind: 'MONTHLY_UNLIMITED', creditAccountId: 'gift-credit' });
    const giftEnd = new Date('2026-09-30T16:00Z');
    Object.assign(f.membership, { currentPeriodEnd: giftEnd, product: { kind: 'MONTHLY_UNLIMITED', customPlanType: 'COMPLIMENTARY_STANDARD' },
      purchase: { status: 'PAID', paidAt: now, policyAcceptance: { source: 'ADMIN_ASSIGNMENT', accessEndsAt: giftEnd.toISOString() },
        creditAccount: { id: 'gift-credit', isUnlimited: true, validFrom: now, validUntil: giftEnd } } });
    mocks.tx.classOccurrence.findFirst.mockResolvedValue({ ...f.occurrence, id: 'destination', startAt: giftEnd, endAt: new Date(giftEnd.getTime() + 50 * 60_000) });
    await expect(transfer(f.transferForm)).rejects.toThrow(/reschedule-destination|error=destination/);
    expect(mocks.charge).not.toHaveBeenCalled(); expect(mocks.tx.booking.update).not.toHaveBeenCalled();
  });
  it.each([null, { accessType: 'STANDARD', accessProductKind: null }])('rejects expired historic VIP without trustworthy provenance', async snapshot => {
    const f = transferFixture(snapshot); f.membership.status = 'EXPIRED';
    await expect(transfer(f.transferForm)).rejects.toThrow(/reschedule-destination|error=destination/);
    expect(mocks.tx.booking.update).not.toHaveBeenCalled();
  });
  it('allows a finite manual-credit booking despite an unrelated expired VIP', async () => {
    const f = transferFixture(); f.membership.status = 'EXPIRED';
    mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue({ creditAccount: { label: 'Manual credit', sourcePurchase: null } });
    await expect(transfer(f.transferForm)).rejects.toThrow(/rescheduled|transfer=complete/);
    expect(mocks.tx.booking.update).toHaveBeenCalled();
  });
  it('checks fresh member status before charging a transfer fee', async () => {
    const f = transferFixture({ accessType: 'STANDARD', accessProductKind: 'CLASS_PACK' });
    f.booking.occurrence.startAt = new Date(now.getTime() + 3 * 60 * 60_000);
    mocks.tx.user.findUnique.mockResolvedValue({ ...f.user, status: 'DISABLED' });
    await expect(transfer(f.transferForm)).rejects.toThrow(/reschedule-destination|error=destination/);
    expect(mocks.charge).not.toHaveBeenCalled();
  });
  it('rechecks entitlement inside the transfer transaction after a valid preflight', async () => {
    const f = transferFixture({ accessType: 'VIP', accessProductKind: 'VIP' });
    mocks.tx.classOccurrence.findFirst.mockResolvedValue({ ...f.occurrence, id: 'destination' });
    mocks.tx.user.findUnique.mockResolvedValueOnce(f.user).mockResolvedValue({ ...f.user, status: 'DISABLED' });
    await expect(transfer(f.transferForm)).rejects.toThrow(/reschedule-destination|error=destination/);
    expect(mocks.tx.booking.update).not.toHaveBeenCalled();
  });
});

describe.each([['member', rescheduleMemberBookingAction], ['instructor', transferBookingAction]] as const)('%s trial transfer expiry regression', (_role, transfer) => {
  it.each([false,true])('rejects an out-of-window trial before writes (changed during request: %s)', async (changed) => {
    vi.setSystemTime(new Date('2026-10-19T01:21Z'));
    const f=fixture(false,'MEMBER');
    const trial={...f.membership,id:'trial',status:'TRIALING',activatedAt:new Date('2026-10-17T15:00Z'),currentPeriodEnd:new Date('2026-10-24T15:00Z'),product:{kind:'INTRO_TRIAL'},purchase:{status:'PAID',paidAt:new Date('2026-10-14T15:00Z'),creditAccount:{isUnlimited:true,validFrom:new Date('2026-10-17T15:00Z'),validUntil:new Date('2026-10-24T15:00Z')}}};
    f.user.memberships.push(trial);
    const booking={updatedAt:now,id:'booking',userId:mocks.actor.id,occurrenceId:'source',status:'CONFIRMED',source:'MEMBER',user:f.user,policySnapshot:{accessType:'INTRO_TRIAL',creditAccountId:null,accessProductKind:null},occurrence:{...f.occurrence,instructorId:mocks.actor.id,startAt:new Date('2026-10-19T22:10Z')}};
    mocks.tx.booking.findUnique.mockResolvedValue(booking);
    mocks.tx.booking.findFirst.mockResolvedValueOnce(booking).mockResolvedValue(null);
    mocks.tx.creditLedgerEntry.findFirst.mockResolvedValue(null);
    const destination={...f.occurrence,id:'destination',startAt:new Date(changed?'2026-10-21T22:10Z':'2026-10-26T22:10Z'),endAt:new Date('2026-10-26T23:00Z')};
    mocks.tx.classOccurrence.findFirst.mockResolvedValue(destination);
    if(changed) {
      mocks.tx.user.findUnique.mockResolvedValueOnce(f.user).mockResolvedValue({...f.user,memberships:[{...trial,status:'EXPIRED'}]});
    }
    const form=new FormData();form.set('bookingId','booking');form.set('destinationId','destination');
    await expect(transfer(form)).rejects.toThrow(/destination/);
    expect(mocks.charge).not.toHaveBeenCalled();expect(mocks.tx.booking.update).not.toHaveBeenCalled();expect(mocks.tx.bookingTransfer.create).not.toHaveBeenCalled();expect(mocks.queue).not.toHaveBeenCalled();
  });
});

// Notification boundary is mocked: these tests never enqueue or send real mail.
describe('substitute notification labels', () => {
  it.each([false, true])('uses occurrence labels for booking/reminder or waitlist payloads (full=%s)', async full => {
    mocks.tx.booking.findFirst.mockReset();
    const f = fixture(false, 'MEMBER');
    Object.assign(f.occurrence, { titleOverride: 'Zumba', substituteInstructorName: 'Vincent', isSubstitute: true, instructorId: 'canonical-melissa' });
    f.occurrence.template.name = 'Rhyze Ritmo'; f.occurrence.instructor.name = 'Melissa';
    if (full) {
      mocks.tx.booking.count.mockResolvedValue(25);
      mocks.tx.waitlistEntry.findUnique.mockResolvedValue(null);
      mocks.tx.waitlistEntry.count.mockResolvedValue(1);
      mocks.tx.waitlistEntry.upsert.mockResolvedValue({ id: 'waiting', joinedAt: now });
    }
    await expect(bookOccurrenceAction(f.form)).rejects.toThrow(full ? /result=waitlist/ : /result=confirmed/);
    const messages = mocks.queue.mock.calls.map(call => call[1]);
    expect(messages.map(m => m.template)).toEqual(full ? ['WAITLIST_JOINED'] : ['BOOKING_CONFIRMATION', 'CLASS_REMINDER']);
    for (const message of messages) {
      expect(message.subject).toContain('Zumba');
      expect(message.payload).toMatchObject({ className: 'Zumba', instructorName: 'Vincent' });
      expect(JSON.stringify(message)).not.toMatch(/Melissa|Rhyze Ritmo/);
    }
    expect(f.occurrence.instructor.name).toBe('Melissa'); expect(mocks.charge).not.toHaveBeenCalled();
  });
});
