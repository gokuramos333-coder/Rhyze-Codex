import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('public membership surfaces', () => {
  it('shares plan cards across public comparisons and keeps class-specific booking available', () => {
    const membershipsSource = readFileSync('app/memberships/page.tsx', 'utf8');
    const joinSource = readFileSync('app/join/page.tsx', 'utf8');
    const bookingSource = readFileSync('app/book/[slug]/page.tsx', 'utf8');

    expect(membershipsSource).toContain('<PricingCards />');
    expect(joinSource).toContain('<PricingCards />');
    expect(bookingSource).toContain("'DROP_IN'");
    expect(bookingSource).toContain('Single Class');
  });

  it('provides a private OG Rhyze Tribe destination without listing it publicly', () => {
    expect(
      existsSync('app/memberships/private/og-rhyze-tribe-2026/page.tsx'),
    ).toBe(true);
    const privatePage = readFileSync(
      'app/memberships/private/og-rhyze-tribe-2026/page.tsx',
      'utf8',
    );
    const publicPricing = readFileSync(
      'components/sections/PricingCards.tsx',
      'utf8',
    );

    expect(privatePage).toContain('OG Rhyze Tribe');
    expect(privatePage).toContain('8 standard class credits per month');
    expect(privatePage).toContain('$92');
    expect(publicPricing).toContain('isPublic: true');
  });
});
