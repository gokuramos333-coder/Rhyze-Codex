import Link from 'next/link';
import { Button } from '@/components/ui/Button';

export function FinalCTA() {
  return (
    <section className="px-6 py-24">
      <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-rhyze-gradient p-12 text-center md:p-20">
        <div
          aria-hidden
          className="grain absolute inset-0 opacity-30 mix-blend-overlay"
        />
        <div className="relative">
          <p className="mb-4 text-xs font-bold uppercase tracking-[0.3em] text-rhyze-black/70">
            Ready when you are
          </p>
          <h2 className="mb-6 font-display text-6xl leading-none tracking-wider text-rhyze-black md:text-8xl">
            READY TO RHYZE?
          </h2>
          <p className="mx-auto mb-10 max-w-2xl text-lg text-rhyze-black/80 md:text-xl">
            Choose three standard classes for $39 or two weeks of unlimited standard classes for $69.
          </p>
          <Button
            href="/intro-offers"
            size="lg"
            className="bg-rhyze-black text-rhyze-cream hover:bg-rhyze-charcoal hover:shadow-[0_0_40px_rgba(0,0,0,0.35)]"
          >
            Start your Intro Trial →
          </Button>
          <p className="mt-6 text-rhyze-black">
            Have a question about memberships?{' '}
            <Link className="focus-ring font-bold underline underline-offset-4" href="/contact?call=membership#callback">
              Book a free 10-minute call with Melissa or Vanessa.
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}
