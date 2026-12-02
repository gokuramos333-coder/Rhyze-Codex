import { describe, expect, it } from 'vitest';
import { singleClassCreditValidUntil, standardSingleClassCreditCanBook } from '@/lib/domain/bookings/booking-rules';

const paidAt = new Date('2027-02-01T04:45:00.000Z'); // Jan 31 in New York
const purchase = {
  productKind: 'DROP_IN', paidAt, purchaseStatus: 'PAID', refundedAmountCents: 0, isEvent: false,
  occurrenceStartsAt: new Date('2027-04-30T23:00:00.000Z'),
};

describe('standard single-class credit booking window', () => {
  it.each([
    ['2027-02-01T04:45:00.000Z', '2027-05-01T04:00:00.000Z'], // Jan 31 -> Apr 30
    ['2027-12-01T04:45:00.000Z', '2028-03-01T05:00:00.000Z'], // Nov 30 -> Feb 29
    ['2026-09-12T12:00:00.000Z', '2026-12-13T05:00:00.000Z'], // summer to winter
  ])('expires the credit paid at %s at studio midnight %s', (settled, cutoff) => {
    expect(singleClassCreditValidUntil(new Date(settled))).toEqual(new Date(cutoff));
  });

  it.each([
    ['2027-02-01T04:44:59.999Z', false],
    ['2027-02-01T04:45:00.000Z', true],
    ['2027-03-15T12:00:00.000Z', true],
    ['2027-05-01T03:59:59.999Z', true],
    ['2027-05-01T04:00:00.000Z', false],
  ])('checks the occurrence at %s against the purchase window', (starts, allowed) => {
    expect(standardSingleClassCreditCanBook({
      ...purchase, occurrenceStartsAt: new Date(starts), validUntil: null,
    })).toBe(allowed);
  });

  it('honors an earlier explicit account expiry and caps a later one', () => {
    const starts = purchase.occurrenceStartsAt;
    expect(standardSingleClassCreditCanBook({ ...purchase, validUntil: starts })).toBe(false);
    expect(standardSingleClassCreditCanBook({ ...purchase, validUntil: new Date(+starts + 1) })).toBe(true);
    expect(standardSingleClassCreditCanBook({ ...purchase, occurrenceStartsAt: new Date('2027-06-01'), validUntil: new Date('2027-07-01') })).toBe(false);
  });

  it.each([
    { isEvent: true }, { productKind: 'LIMITED_MEMBERSHIP' }, { paidAt: null },
    { purchaseStatus: 'PENDING' }, { purchaseStatus: 'FAILED' },
    { purchaseStatus: 'REFUNDED' }, { purchaseStatus: 'PARTIALLY_REFUNDED' }, { refundedAmountCents: 1 },
    { purchasePolicy: { classTicket: {} } },
  ])('rejects ineligible credit or occurrence %o', overrides => {
    expect(standardSingleClassCreditCanBook({
      ...purchase, occurrenceStartsAt: paidAt, ...overrides,
    })).toBe(false);
  });
});
