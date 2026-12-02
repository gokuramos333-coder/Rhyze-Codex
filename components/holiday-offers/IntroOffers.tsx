'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import { ArrowRight, CalendarDays, X } from 'lucide-react';
import './holiday-offers.css';

const intros = [
  { title: 'Three-class intro', price: 39, includes: '3 standard classes', rate: '$13 per class' },
  { title: 'Unlimited intro', price: 69, includes: 'Unlimited standard classes', rate: 'One payment for two weeks' },
] as const;

export function IntroOffers() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<(typeof intros)[number]>(intros[0]);
  return <main className="offer-page intro-page">
    <section className="offer-hero"><div className="offer-wrap offer-hero-grid">
      <div className="offer-hero-copy"><h1>Start your intro trial</h1><p>New to Rhyze? Choose how you’d like to spend your first two weeks in the studio.</p></div>
      <div className="intro-scene"><Image src="/classes-slideshow/slide-08.jpg" alt="Rhyze members moving together in a studio class" fill sizes="(min-width: 800px) 50vw, 100vw" /></div>
    </div></section>
    <section className="gift-shop offer-wrap"><div className="offer-section-title"><h2>Choose your intro</h2><p className="offer-new">New clients only · One intro per person</p></div>
      <div className="offer-cards intro-cards">{intros.map(offer => <article className="offer-card" key={offer.title}>
        <h3>{offer.title}</h3><p className="offer-includes">{offer.includes}</p>
        <div className="offer-prices"><span>${offer.price}</span><span className="offer-regular">{offer.rate}</span></div>
        <p className="offer-duration"><CalendarDays size={16} /> 2 weeks from your first booked class</p>
        <button className="offer-card-button" onClick={() => { setSelected(offer); dialog.current?.showModal(); }}>Choose {offer.title.toLowerCase()} <ArrowRight size={18} /></button>
      </article>)}</div>
      <p className="intro-terms">Your two weeks begin on the scheduled date of your first booked standard class. Both offers are one-time purchases.</p>
    </section>
    <dialog className="offer-dialog" ref={dialog} aria-labelledby="intro-preview-title">
      <button className="offer-close" aria-label="Close" onClick={() => dialog.current?.close()}><X size={20} /></button>
      <h2 id="intro-preview-title">{selected.title}</h2><p>{selected.includes} for ${selected.price}. Your pass runs for two weeks starting on the date of your first booked class.</p>
      <p className="offer-preview-note">Private preview. At launch, new clients will continue to sign in or create an account and pay securely.</p>
      <button className="offer-card-button" onClick={() => dialog.current?.close()}>Back to intro options <ArrowRight size={18} /></button>
    </dialog>
  </main>;
}
