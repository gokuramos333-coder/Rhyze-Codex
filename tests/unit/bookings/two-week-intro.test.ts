import { describe, expect, it } from 'vitest';
import { introAccountAllows, introWindow, flyerGrantCutoff } from '@/lib/domain/bookings/two-week-intro';
import { cancellationPolicyDecision } from '@/lib/domain/bookings/cancellation-policy';
import { noShowFeeDecision } from '@/lib/domain/bookings/booking-rules';

describe('two-week intro terms', () => {
  it.each([
    ['2026-12-08T23:00:00Z', '2026-12-08T05:00:00Z', '2026-12-22T05:00:00Z'],
    ['2026-12-28T01:00:00Z', '2026-12-27T05:00:00Z', '2027-01-10T05:00:00Z'],
    ['2027-03-10T22:00:00Z', '2027-03-10T05:00:00Z', '2027-03-24T04:00:00Z'],
    ['2027-11-01T19:00:00Z', '2027-11-01T04:00:00Z', '2027-11-15T05:00:00Z'],
  ])('counts 14 studio dates for %s', (scheduled, first, end) => {
    const window = introWindow(new Date(scheduled));
    expect(window).toEqual({ validFrom: new Date(first), validUntil: new Date(end) });
    const account = { id: 'two-week-intro:1', ...window, sourcePurchase: { status: 'PAID', refundedAmountCents: 0 } };
    expect(introAccountAllows(account, new Date(+window.validUntil - 1), false)).toBe(true);
    expect(introAccountAllows(account, window.validUntil, false)).toBe(false);
    expect(introAccountAllows(account, new Date(+window.validFrom - 1), false)).toBe(false);
    expect(introAccountAllows(account, window.validFrom, true)).toBe(false);
    expect(introAccountAllows({ ...account, sourcePurchase: { status: 'REFUNDED', refundedAmountCents: 3900 } }, window.validFrom, false)).toBe(false);
  });
  it('charges neither attendance fee and preserves the two-hour cutoff', () => {
    const classAt = new Date('2027-02-02T12:00:00Z');
    const cancel = (minutes: number) => cancellationPolicyDecision({ accessType: 'TWO_WEEK_INTRO', isEvent: false, hasReservedCredit: true, startAt: classAt, requestedAt: new Date(+classAt - minutes * 60000) });
    expect(cancel(120)).toMatchObject({ restoreCredit: false, feeCents: 0 });
    expect(cancel(121)).toMatchObject({ restoreCredit: true, feeCents: 0 });
    expect(noShowFeeDecision({ accessType: 'TWO_WEEK_INTRO', activeMemberships: [], previousNoShowCount: 0 }).amountCents).toBe(0);
    expect(flyerGrantCutoff.toISOString()).toBe('2027-01-01T05:00:00.000Z');
  });
});
