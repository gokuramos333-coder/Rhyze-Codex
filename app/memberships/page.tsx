export const metadata = { alternates: { canonical: '/memberships' } };
import Link from 'next/link';
import { PricingCards } from '@/components/sections/PricingCards';
import { stripeIsConfigured } from '@/lib/payments/stripe';
import { JANUARY_END } from '@/lib/domain/discounts/january-intro';

export const dynamic = 'force-dynamic';

const januaryIntroBanner = (
  <p className="-mx-3 -mb-3 mt-4 border-t-2 border-rhyze-coral bg-rhyze-black p-3 text-pretty text-sm leading-relaxed text-rhyze-cream sm:-mx-6 sm:-mb-6 sm:mt-6 sm:px-6 sm:py-5 lg:text-base">
    <strong className="mb-1 block text-balance leading-snug min-[360px]:text-base lg:text-lg">
      <span className="block text-rhyze-gold lg:inline">January Only:</span>{' '}
      Your first step pays for itself.
    </strong>{' '}
    Start your intro in January, and if you join one of our tiered memberships
    before your intro runs out, every dollar of your intro goes toward your
    first month.{' '}
    <span className="mt-2 block text-balance font-semibold text-rhyze-gold">
      This promo requires a 3 month commitment to an auto renewing membership
    </span>
  </p>
);

export default function MembershipsPage() {
  const januaryIntroPromo = Date.now() < JANUARY_END ? januaryIntroBanner : null;
  return (
    <main className="min-h-screen bg-rhyze-black px-6 py-24 text-rhyze-cream">
      <div className="mx-auto max-w-7xl">
        <p className="text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">Memberships & passes</p>
        <h1 className="mt-4 font-display text-6xl tracking-wider md:text-8xl">PICK YOUR RHYTHM</h1>
        <p className="mt-5 max-w-2xl text-rhyze-cream/80">
          New to Rhyze? <Link className="text-rhyze-gold underline" href="/intro-offers">Start with an intro trial</Link>.
          {' '}For help choosing a plan, <Link className="text-rhyze-gold underline" href="/contact?call=membership#callback">book a free 10-minute call with Melissa or Vanessa</Link>.
        </p>
        {!stripeIsConfigured() && <p className="mt-6 border-l-4 border-rhyze-gold bg-white/5 p-4 text-sm">Online checkout is in preview mode. The studio can connect Stripe from deployment settings; plan browsing and account setup are ready now.</p>}
        <div className="mt-10">
          <PricingCards introPromo={januaryIntroPromo} />
        </div>
      </div>
    </main>
  );
}
