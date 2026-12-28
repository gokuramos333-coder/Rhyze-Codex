import Link from 'next/link';
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/Button';
import { prisma } from '@/lib/db/prisma';
import { membershipDisplayDetails } from '@/lib/catalog/membership-copy';
import {
  isProductAvailable,
  productAvailabilityMessage,
} from '@/lib/catalog/product-availability';
import { auth } from '@/auth';
import { productCheckoutCadence } from '@/lib/catalog/product-cadence';
import {
  groupPublicPlans,
  membershipClassRate,
  planDisplayName,
} from '@/lib/catalog/public-plan-display';
import {
  isRhyze2026PromoEligibleProduct,
  shouldShowRhyze2026PromoCopy,
  removeExpiredRhyze2026PromoCopy,
} from '@/lib/domain/memberships/rhyze-2026-promo';

export async function PricingCards({
  membershipsOnly = false,
  introPromo,
}: { membershipsOnly?: boolean; introPromo?: ReactNode } = {}) {
  const session = await auth();
  const now = new Date();
  const products = await prisma.product.findMany({
    where: {
      isActive: true,
      isPublic: true,
      kind: { not: 'DROP_IN' },
      OR: [
        { alwaysAvailable: true },
        { availabilityEnd: null },
        { availabilityEnd: { gte: now } },
      ],
    },
    orderBy: [{ displayOrder: 'asc' }, { priceCents: 'asc' }],
  });
  const groups = groupPublicPlans(products).filter(
    (group) => !membershipsOnly || group.key === 'memberships',
  );
  return (
    <div className="space-y-10 text-rhyze-cream">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`pricing-${group.key}`}>
          <h2
            id={`pricing-${group.key}`}
            className="mb-4 font-display text-4xl tracking-wide"
          >
            {group.title}
          </h2>
          {group.key === 'intros' && (
            <p className="mb-4 max-w-2xl text-sm text-rhyze-cream/75">
              Choose one intro. Both start on the date of your first booked
              standard class and run for 2 weeks.{' '}
              <Link className="text-rhyze-gold underline" href="/intro-offers">
                See eligibility and intro terms
              </Link>
              .
            </p>
          )}
          <div
            className={
              group.key === 'intros'
                ? 'grid grid-cols-2 gap-2 sm:gap-5'
                : 'grid gap-5 md:grid-cols-2 lg:grid-cols-3'
            }
          >
            {group.products.map((product) => {
              const cadence = productCheckoutCadence(product).label;
              const displayDescription = removeExpiredRhyze2026PromoCopy(
                product.description,
                now,
              );
              const details =
                group.key === 'intros'
                  ? [
                      product.includedCredits && !product.isUnlimited
                        ? `$${(product.priceCents / 100 / product.includedCredits).toLocaleString('en-US', { maximumFractionDigits: 2 })} per standard class`
                        : null,
                      'One-time payment',
                    ].filter((line): line is string => line !== null)
                  : membershipDisplayDetails({
                      ...product,
                      description: displayDescription,
                    });
              const rate = membershipClassRate(product);
              const promoEligible =
                shouldShowRhyze2026PromoCopy(now) &&
                isRhyze2026PromoEligibleProduct(product);
              const popular = product.name.toLowerCase() === 'ritual';
              const promo = group.key === 'intros' ? introPromo : null;
              const availabilityMessage = productAvailabilityMessage(
                product,
                now,
              );
              const available = isProductAvailable(product, now);
              const memberDestination = `/member/membership?plan=${encodeURIComponent(product.slug)}#available-plans`;
              const choosePlanHref = session?.user?.id
                ? memberDestination
                : `/sign-up?plan=${encodeURIComponent(product.slug)}&callbackUrl=${encodeURIComponent(memberDestination)}`;
              return (
                <article
                  key={product.id}
                  className={cn(
                    'relative flex min-w-0 flex-col overflow-hidden rounded-3xl border bg-rhyze-charcoal transition hover:-translate-y-1',
                    group.key === 'intros' ? 'p-3 sm:p-6' : 'p-6',
                    popular
                      ? 'border-rhyze-coral shadow-glow'
                      : 'border-white/10 hover:border-rhyze-coral/40',
                  )}
                >
                  {popular && (
                    <div className="absolute -right-14 top-5 rotate-45 bg-rhyze-gradient px-14 py-1 text-[10px] font-bold uppercase tracking-widest text-rhyze-black">
                      Most Popular
                    </div>
                  )}
                  <div
                    className={cn(
                      'mb-5 h-1 rounded-full',
                      popular
                        ? 'bg-rhyze-gradient'
                        : 'bg-gradient-to-r from-white/10 to-transparent',
                    )}
                  />
                  <h3
                    className={cn(
                      'mb-2 font-display text-2xl tracking-wider',
                      group.key === 'intros' && 'min-h-16 sm:min-h-0',
                    )}
                  >
                    {planDisplayName(product)}
                  </h3>
                  <div className="mb-2 flex flex-wrap items-baseline gap-2">
                    <span className="font-display text-5xl text-rhyze-cream">
                      $
                      {(product.priceCents / 100).toFixed(
                        product.priceCents % 100 ? 2 : 0,
                      )}
                    </span>
                    <span className="text-sm text-rhyze-cream/60">
                      {cadence}
                    </span>
                  </div>
                  {(product.includedCredits || product.isUnlimited) && (
                    <p className="mb-4 text-xs uppercase tracking-widest text-rhyze-gold">
                      {group.key === 'intros'
                        ? `${product.isUnlimited ? 'Unlimited' : product.includedCredits} standard classes`
                        : product.isUnlimited
                          ? 'Unlimited access'
                          : `${product.includedCredits} credits`}
                    </p>
                  )}
                  <ul className="mb-6 flex-1 space-y-2 text-sm text-rhyze-cream/75">
                    {details.map((bullet) => (
                      <li key={bullet} className="flex gap-2">
                        <Check
                          className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-gold"
                          aria-hidden
                        />
                        <span>{bullet}</span>
                      </li>
                    ))}
                    {rate && (
                      <li className="flex gap-2 font-semibold text-rhyze-gold">
                        <Check
                          aria-hidden
                          className="mt-0.5 h-4 w-4 shrink-0"
                        />
                        <span>{rate}</span>
                      </li>
                    )}
                  </ul>
                  {promoEligible && (
                    <p className="mb-3 text-sm font-bold text-rhyze-gold">
                      Labor Day sale: use RHYZE2026 for 20% off the first 2
                      months
                    </p>
                  )}
                  {available ? (
                    <Button
                      href={choosePlanHref}
                      variant={popular || promo ? 'primary' : 'outline'}
                      className={cn(
                        'w-full',
                        promo && 'min-h-11 px-1 text-center text-xs min-[360px]:text-sm sm:px-6',
                      )}
                    >
                      Choose Plan
                    </Button>
                  ) : (
                    <Button disabled variant="outline" className="w-full">
                      {availabilityMessage || 'Currently unavailable'}
                    </Button>
                  )}
                  {promo}
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
