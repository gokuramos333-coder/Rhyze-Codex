import type { Metadata } from 'next';
import Image from 'next/image';
import { Instagram, Mail, Phone, MapPin, Clock } from 'lucide-react';
import { ContactForm } from '@/components/sections/ContactForm';
import { CallbackScheduler } from '@/components/sections/CallbackScheduler';
import { LocationBlock } from '@/components/sections/LocationBlock';
import { site } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/contact' },
  title: 'Contact',
  description:
    'Reach out to Rhyze Fitness, Lafayette, NJ. Membership questions, private events, press, or just to say hi.',
};

export default async function ContactPage({ searchParams }: { searchParams: Promise<{ call?: string }> }) {
  const membershipCall = (await searchParams).call === 'membership';
  return (
    <main className="py-20">
      <section className="mx-auto max-w-4xl px-6 text-left md:text-center">
        <p className="mb-4 text-xs uppercase tracking-[0.3em] text-rhyze-coral">
          Get In Touch
        </p>
        <h1 className="font-display text-6xl tracking-wider md:text-8xl">
          SAY <span className="rhyze-gradient-text">HELLO</span>
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg text-rhyze-cream/75">
          Got a question, an idea, or just want to say hi? We&apos;d love to
          hear from you. Whether you&apos;re booking your first class, planning
          a private event, or asking about birthday parties and corporate
          sessions. We answer every message, usually within 24 hours.
        </p>
      </section>

      <CallbackScheduler kind={membershipCall ? 'membership' : 'general'} key={membershipCall ? 'membership' : 'general'} />

      <section className="mx-auto mt-16 max-w-7xl px-6">
        <div className="grid gap-10 lg:grid-cols-5">
          <aside className="space-y-6 lg:col-span-2">
            <div className="rounded-[1.75rem] border border-white/15 bg-rhyze-charcoal/95 p-8 shadow-2xl shadow-black/20 md:p-10">
              <h2 className="font-display text-4xl tracking-wider">
                THE DETAILS
              </h2>
              <div className="mt-8 space-y-6 text-base">
                <div className="flex items-start gap-4">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-orange" />
                  <div>
                    <p className="font-black">{site.address.line1}</p>
                    <p className="text-rhyze-cream/70">{site.address.line2}</p>
                    <p className="text-rhyze-cream/70">{site.address.line3}</p>
                  </div>
                </div>
                <div className="flex items-start gap-4">
                  <Phone className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-orange" />
                  <a
                    href={`tel:${site.phoneTel}`}
                    className="hover:text-rhyze-coral"
                  >
                    {site.phone}
                  </a>
                </div>
                <div className="flex items-start gap-4">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-orange" />
                  <div className="space-y-1">
                    <a
                      href={`mailto:${site.emails.vanessa}`}
                      className="block hover:text-rhyze-coral"
                    >
                      {site.emails.vanessa}
                    </a>
                    <a
                      href={`mailto:${site.emails.melissa}`}
                      className="block hover:text-rhyze-coral"
                    >
                      {site.emails.melissa}
                    </a>
                  </div>
                </div>
                <div className="flex items-start gap-4">
                  <Instagram className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-orange" />
                  <a
                    href={site.instagram.url}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-rhyze-coral"
                  >
                    {site.instagram.handle}
                  </a>
                </div>
                <div className="flex items-start gap-4">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-rhyze-orange" />
                  <div className="space-y-1">
                    {site.hours.map((h) => (
                      <p
                        key={h.days}
                        className="grid grid-cols-[4.5rem_auto] gap-x-3"
                      >
                        <span className="text-rhyze-cream/60">{h.days}</span>
                        <span className="whitespace-nowrap">{h.hours}</span>
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div className="relative aspect-[4/5] overflow-hidden rounded-3xl">
              <Image
                src="/founders/founders-vanessa-melissa-3.jpg"
                alt="Vanessa and Melissa at Rhyze Fitness"
                fill
                sizes="(max-width: 1024px) 100vw, 40vw"
                className="object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-rhyze-black/70 via-transparent to-transparent" />
              <p className="absolute bottom-5 left-5 font-display text-2xl tracking-wider">
                SEE YOU ON THE FLOOR
              </p>
            </div>
          </aside>

          <div className="rounded-3xl border border-white/10 bg-rhyze-charcoal p-8 lg:col-span-3">
            <h2 className="mb-6 font-display text-3xl tracking-wider">
              DROP A NOTE
            </h2>
            <ContactForm />
          </div>
        </div>
      </section>

      <LocationBlock />
    </main>
  );
}
