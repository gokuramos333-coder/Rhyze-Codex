import { describe, expect, it } from 'vitest';
import {
  groupPublicPlans,
  membershipClassRate,
  planDisplayName,
} from '@/lib/catalog/public-plan-display';

const pack = { id: 'pack', name: '8-Class Pack', billingInterval: 'ONE_TIME' };
const limited = {
  id: 'elevate',
  name: 'Elevate',
  billingInterval: 'MONTHLY',
  priceCents: 9200,
  includedCredits: 5,
  isUnlimited: false,
};
const three = { ...pack, id: 'intro-three-classes', name: 'Three-class intro' };
const unlimited = {
  ...pack,
  id: 'intro-unlimited-two-weeks',
  name: 'Unlimited two-week intro',
};

describe('public plan comparisons', () => {
  it('puts both numeral-labelled intro offers first, followed by memberships and packs', () => {
    const groups = groupPublicPlans([pack, limited, three, unlimited]);
    expect(groups.map((group) => group.title)).toEqual([
      'Intro offers',
      'Monthly memberships',
      'Class packs',
    ]);
    expect(groups.map((group) => group.products.map(planDisplayName))).toEqual([
      ['3 Class Intro', 'Unlimited 2 Week Intro'],
      ['Elevate'],
      ['8-Class Pack'],
    ]);
    expect(groupPublicPlans([])).toEqual([]);
  });
  it('uses the published monthly price and all included classes to compute the rate', () => {
    expect(membershipClassRate(limited)).toBe(
      'A standard class is $25. Use all 5 each month and pay $18.40 per class.',
    );
    expect(
      membershipClassRate({
        ...limited,
        priceCents: 16800,
        includedCredits: 9,
      }),
    ).toContain('$18.67 per class');
  });
  it('qualifies the unlimited example and avoids misleading one-time or zero-credit rates', () => {
    expect(
      membershipClassRate({
        ...limited,
        isUnlimited: true,
        includedCredits: null,
        priceCents: 22200,
      }),
    ).toBe(
      'A standard class is $25. Ex. At 12 classes a month, you would pay $18.50 per class.',
    );
    expect(membershipClassRate({ ...limited, includedCredits: 0 })).toBeNull();
    expect(
      membershipClassRate({ ...limited, billingInterval: 'ONE_TIME' }),
    ).toBeNull();
  });
});
