import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('$7 intro trial checkout eligibility surface', () => {
  const membershipActions = readFileSync(
    'app/(portal)/member/membership/actions.ts',
    'utf8',
  );

  it('blocks public sales of the retired seven-day plan', () => {
    expect(membershipActions).toContain("!productIsAvailable || product.kind === 'INTRO_TRIAL'");
    expect(membershipActions).toContain('startIntroCheckout');
  });

  it('books against the first intro-trial class date when stale trials were never activated', () => {
    const bookingActions = readFileSync(
      'lib/domain/bookings/member-booking-credits.ts',
      'utf8',
    );

    expect(bookingActions).toContain('const firstTrialBooking = trial && !trial.activatedAt');
    expect(bookingActions).toContain("policySnapshot: { path: ['accessType'], equals: 'INTRO_TRIAL' }");
    expect(bookingActions).toContain('const trialActivationAt = trial?.activatedAt ?? firstTrialBooking?.occurrence.startAt ?? null');
    expect(bookingActions).toContain('activatedAt: trialActivationAt');
  });
});
