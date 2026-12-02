import { describe, expect, it } from 'vitest';
import { membershipDisplayDetails, membershipCheckoutTerms } from '@/lib/catalog/membership-copy';

describe('membership display copy', () => {
  it('removes repeated meaning from imported paragraph and line copy', () => {
    expect(
      membershipDisplayDetails({
        description:
          'Includes 7 consecutive days of unlimited access to all standard classes. Valid for first-time clients only.\nUnlimited standard classes during the trial window\nValid for first-time clients only',
        isUnlimited: true,
        includedCredits: null,
        cancellationPolicy: null,
      }),
    ).toEqual([
      'Includes 7 consecutive days of unlimited access to all standard classes.',
      'Valid for first-time clients only.',
    ]);
  });

  it('moves cancellation and rollover rules into the pre-payment terms', () => {
    const product = {
      kind: 'LIMITED_MEMBERSHIP',
      description: 'Five standard classes each month.\nAuto-renews monthly.\nCredits do not roll over.',
      isUnlimited: false,
      includedCredits: 5,
      cancellationPolicy: 'Email the studio at least 14 days before your next billing date.',
    };
    expect(membershipDisplayDetails(product)).toEqual(['Five standard classes each month.', 'Auto-renews monthly.']);
    expect(membershipCheckoutTerms(product)).toEqual(['Credits do not roll over.', product.cancellationPolicy]);
  });

  it('replaces imported VIP event limits and explains monthly expiry before payment', () => {
    const product = {
      kind: 'VIP',
      description: 'Unlimited standard classes\n1 eligible specialty event per month\nEligible event choices are announced monthly\n20% off merchandise',
      isUnlimited: true, includedCredits: null, cancellationPolicy: null,
    };
    expect(membershipDisplayDetails(product)).toEqual(['Unlimited standard classes', '1 free event credit each month for any studio event of your choice.', '20% off merchandise']);
    expect(membershipCheckoutTerms(product)).toEqual(['Your monthly event credit expires at the end of the calendar month and does not roll over.']);
  });

  it('keeps explicit pack validity on the public card and shows imported cancellation rules before payment', () => {
    const product = { kind: 'CLASS_PACK', description: 'Unused credits expire after 3 months.\nTo cancel, email the studio.\nCredits do not rollover.', cancellationPolicy: null, isUnlimited: false, includedCredits: 8 };
    expect(membershipDisplayDetails(product)).toEqual(['Unused credits expire after 3 months.']);
    expect(membershipCheckoutTerms(product)).toEqual(['To cancel, email the studio.', 'Credits do not rollover.']);
  });
});
