'use client';

import { motion } from 'framer-motion';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight, Gift } from 'lucide-react';
import { Button } from '@/components/ui/Button';

export function Hero() {
  return (
    <section className="grain relative flex min-h-[92vh] items-center overflow-hidden bg-rhyze-black pb-16 pt-44 md:pt-48">
      {/* Background photo */}
      <Image
        src="/founders/main-intro.jpg"
        alt=""
        fill
        priority
        sizes="100vw"
        aria-hidden
        className="absolute inset-0 object-cover opacity-50"
      />
      {/* Darken + vignette so the headline pops */}
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-r from-rhyze-black/90 via-rhyze-black/70 to-rhyze-black/40"
      />
      <div aria-hidden className="absolute inset-0 bg-rhyze-black/40" />
      {/* Ambient sunrise glow */}
      <div
        aria-hidden
        className="absolute -left-1/4 -top-1/4 h-[120%] w-[120%] animate-beam-drift bg-rhyze-gradient-radial opacity-60 blur-3xl"
      />
      <div
        aria-hidden
        className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-rhyze-black to-transparent"
      />
      {/* Vertical light beam */}
      <div
        aria-hidden
        className="absolute right-0 top-0 h-full w-px bg-gradient-to-b from-transparent via-rhyze-coral/40 to-transparent"
      />

      <div className="relative mx-auto w-full max-w-7xl px-6">
        <motion.p
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.1 }}
          className="mb-6 inline-flex items-center gap-2 rounded-full border border-rhyze-coral/30 bg-rhyze-coral/10 px-4 py-1.5 text-xs uppercase tracking-[0.2em] text-rhyze-coral"
        >
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rhyze-coral" />
          Dance - Yoga - Strength - Community
        </motion.p>

        <motion.h1
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.2 }}
          className="max-w-5xl font-display text-[clamp(3.75rem,11vw,10rem)] leading-[0.9] tracking-wider text-rhyze-cream"
        >
          IN <span className="rhyze-gradient-text">RHYTHM,</span>
          <br />
          WE RISE
        </motion.h1>

        <motion.p
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.45 }}
          className="mt-8 max-w-xl text-lg text-rhyze-cream/75 md:text-xl"
        >
          Elevate your mind, energize your body, and evolve your soul. We are a
          boutique movement studio offering dance, yoga, and strength classes
          for all levels, designed for self-expression, confidence, and the love
          of sweat. Every class is powered by rhythm, passion, and community.
          Let&apos;s Rhyze together.
        </motion.p>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.6 }}
          className="mt-10 flex flex-col items-start gap-4 sm:flex-row sm:flex-wrap"
        >
          <div>
            <Button href="/intro-offers" size="lg">
              Start your Intro Trial <ArrowRight className="h-4 w-4" />
            </Button>
            <p className="mt-2 text-xs text-rhyze-cream/60">
              Activates with first booked class · Valid for two weeks
            </p>
          </div>
          <Button href="/gift-certificates" variant="outline" size="lg">
            <Gift className="h-4 w-4 text-rhyze-gold" aria-hidden="true" /> Gift Certificates
          </Button>
          <Link
            href="/classes#schedule"
            className="focus-ring group rounded-full px-4 py-2 text-sm font-semibold uppercase tracking-wide text-rhyze-cream hover:text-rhyze-coral sm:mt-2"
          >
            View Class Schedule{' '}
            <span className="inline-block transition group-hover:translate-x-1">
              →
            </span>
          </Link>
        </motion.div>
      </div>

      {/* Scroll cue */}
      <div className="absolute bottom-8 left-1/2 -translate-x-1/2 text-[10px] uppercase tracking-[0.3em] text-rhyze-cream/40">
        Scroll ↓
      </div>
    </section>
  );
}
