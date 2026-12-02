'use client';

import Link from 'next/link';
import { useRef, type ReactNode } from 'react';
import { introNames } from '@/lib/catalog/public-plan-display';
import Image from 'next/image';
import { ArrowRight, CalendarDays } from 'lucide-react';
import './holiday-offers.css';

const intros = [
  { slug: 'intro-three-classes', title: introNames['intro-three-classes'], price: 39, includes: '3 standard classes', rate: '$13 per class' },
  { slug: 'intro-unlimited-two-weeks', title: introNames['intro-unlimited-two-weeks'], price: 69, includes: 'Unlimited standard classes', rate: 'One payment for 2 weeks' },
] as const;

export function IntroOffers({ signedIn = false, preview = false, children }: { signedIn?: boolean; preview?: boolean; children?: ReactNode }) {
  const review = useRef<HTMLDialogElement>(null);
  return <main className="offer-page intro-page">
    <section className="offer-hero"><div className="offer-wrap offer-hero-grid">
      <div className="offer-hero-copy"><h1>Start your intro trial</h1><p>Choose how you’d like to spend 2 weeks in the studio.</p></div>
      <div className="intro-scene"><Image src="/classes-slideshow/slide-08.jpg" alt="Rhyze members moving together in a studio class" fill sizes="(min-width: 800px) 50vw, 100vw" /></div>
    </div></section>
    <section className="gift-shop offer-wrap"><div className="offer-section-title"><h2>Choose your intro</h2><p className="offer-new">Choose one offer per person</p></div>
      <p className="intro-terms">These offers are open to new clients. If the $7 trial was your only paid studio plan, you can also choose an offer after 30 days away. If you never attended, the 30 days start on your purchase date.</p>
      <div className="offer-cards intro-cards">{intros.map(offer => <article className="offer-card" key={offer.title}>
        <h3>{offer.title}</h3><p className="offer-includes">{offer.includes}</p>
        <div className="offer-prices"><span>${offer.price}</span><span className="offer-regular">{offer.rate}</span></div>
        <p className="offer-duration"><CalendarDays size={16} /> 2 weeks from your first booked class</p>
        {preview ? <button className="offer-card-button" onClick={() => review.current?.showModal()}>Choose {offer.title} <ArrowRight size={18} /></button> : <Link className="offer-card-button" href={signedIn ? `/member/membership?plan=${offer.slug}#available-plans` : `/sign-up?plan=${offer.slug}`}>Choose {offer.title} <ArrowRight size={18} /></Link>}
      </article>)}</div>
      <p className="intro-terms">Your 2 weeks begin on the scheduled date of your first booked standard class. Both offers are one-time purchases. Cancel more than two hours before class to have your reserved intro class returned. Late cancellations and no-shows use a class on the 3 Class Intro.</p>
    </section>
    {children}
    {preview && <dialog className="offer-dialog" ref={review}>
      <h2>Intro checkout preview</h2><p>Sign in or create an account and make one payment. Both offers begin on the scheduled date of the first booked standard class.</p>
      <button className="offer-card-button" onClick={() => review.current?.close()}>Back to intro options</button>
    </dialog>}
  </main>;
}
