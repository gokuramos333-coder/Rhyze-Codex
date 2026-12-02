'use client';

import { useRef, useState, type FormEvent } from 'react';
import Image from 'next/image';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowRight, ArrowUpRight, CalendarDays, Check, Gift, Mail, Printer, X } from 'lucide-react';
import { giftContents, giftPackages, type GiftPackage } from './packages';
import './holiday-offers.css';

function Certificate({ gift, recipient, sample = false }: { gift: GiftPackage; recipient?: string; sample?: boolean }) {
  return <div className="gift-paper">
    <div className="gift-paper-top"><span>Rhyze Fitness</span><Gift size={19} strokeWidth={1.5} aria-hidden /></div>
    <div className="gift-paper-heading">Gift certificate</div>
    <div className="gift-paper-details">{recipient && <strong>For {recipient}</strong>}<span>{gift.name}</span><span>{giftContents(gift)}</span></div>
    <div className="gift-paper-bottom"><span>{sample ? 'Sample · no cash value' : 'In rhythm, we rise'}</span><span>Lafayette, NJ</span></div>
  </div>;
}

function Field({ label, name, type = 'text' }: { label: string; name: string; type?: string }) {
  return <label className="offer-field">{label}<input type={type} name={name} autoComplete="off" required /></label>;
}

export function GiftOffers() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [chosen, setChosen] = useState<GiftPackage>(giftPackages[0]);
  const [step, setStep] = useState<'details' | 'certificate' | 'claim'>('details');
  const [delivery, setDelivery] = useState('email');
  const [name, setName] = useState('');
  const [instance, setInstance] = useState(0);
  function open(gift: GiftPackage, next: 'details' | 'claim') {
    setChosen(gift); setStep(next); setDelivery('email'); setName(''); setInstance(n => n + 1);
    dialog.current?.showModal();
  }
  function previewCertificate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setName(String(data.get('recipient') || '').trim());
    setStep('certificate');
    dialog.current?.scrollTo(0, 0);
  }
  return <main className="offer-page">
    <section className="offer-hero">
      <div className="offer-wrap offer-hero-grid">
        <div className="offer-hero-copy">
          <h1>Gift certificates</h1>
          <p>Give them time on the studio floor. Choose a mix of classes and events, or treat them to an event pass.</p>
          <a className="offer-pill" href="#gift-packages">Choose a gift <ArrowDown size={17} aria-hidden /></a>
        </div>
        <div className="gift-scene" aria-label="Rhyze Full Studio Pass gift certificate">
          <Image src="/classes-slideshow/slide-11.jpg" alt="" fill sizes="(min-width: 800px) 50vw, 100vw" className="gift-scene-photo" />
          <div className="gift-scene-shade" />
          <div className="gift-paper-stack" aria-hidden="true"><Certificate gift={giftPackages[0]} /></div>
        </div>
      </div>
    </section>
    <section id="gift-packages" className="gift-shop offer-wrap" aria-labelledby="gift-shop-heading">
      <div className="offer-section-title"><h2 id="gift-shop-heading">Choose their gift</h2><button className="offer-text-link" onClick={() => open(giftPackages[0], 'claim')}>Already have a certificate? <strong>Redeem it</strong> <ArrowUpRight size={15} aria-hidden /></button></div>
      <div className="offer-cards">{giftPackages.map(gift => <article className={'offer-card tone-' + gift.id} key={gift.id}>
        <div className="offer-card-head"><h3>{gift.name}</h3><span className="offer-saving">Save ${gift.value - gift.price}</span></div>
        <p className="offer-includes">{giftContents(gift)}</p>
        <div className="offer-prices"><span>${gift.price}</span><span className="offer-regular">Regular <s>${gift.value}</s></span></div>
        <p className="offer-duration"><CalendarDays size={16} aria-hidden /> {gift.months} months from redemption</p>
        <button className="offer-card-button" onClick={() => open(gift, 'details')} aria-label={'Choose ' + gift.name}>Choose this gift <ArrowRight size={18} aria-hidden /></button>
      </article>)}</div>
      <div className="gift-notes">
        <div><Mail aria-hidden /><div><h3>Email, print or mail</h3><p>We’ll email you a printable certificate to give in your own time. You can also request a mailed copy for you or the recipient.</p></div></div>
        <div><Gift aria-hidden /><div><h3>For members and new faces</h3><p>Buy as a guest. They redeem on their own account, with staff help if needed. Gift credits are separate from monthly billing and cover any studio event.</p></div></div>
      </div>
    </section>
    <dialog ref={dialog} onClose={() => setStep('details')} className="offer-dialog" aria-labelledby="gift-dialog-title">
      <button className="offer-close" aria-label="Close" onClick={() => dialog.current?.close()}><X size={20} /></button>
      {step === 'details' && <div key={instance}>
        <h2 id="gift-dialog-title">{chosen.name}</h2>
        <p className="offer-dialog-sub">{giftContents(chosen)} · ${chosen.price} · {chosen.months} months from redemption</p>
        <form onSubmit={previewCertificate}>
          <fieldset><legend>Your details</legend><div className="offer-fields"><Field label="Your full name" name="buyer" /><Field label="Your cell number" name="phone" type="tel" /><Field label="Your email" name="email" type="email" /></div></fieldset>
          <fieldset><legend>Who’s it for?</legend><div className="offer-fields"><Field label="Recipient’s full name" name="recipient" /><Field label="Recipient’s cell number" name="recipientPhone" type="tel" /></div></fieldset>
          <fieldset><legend>Delivery</legend><p className="offer-help">A printable copy goes to your email with every order.</p>
            <select aria-label="Delivery method" value={delivery} onChange={e => setDelivery(e.target.value)}><option value="email">Email my printable certificate</option><option value="buyer">Also mail a printed copy to me</option><option value="recipient">Also mail a printed copy to the recipient</option></select>
            {delivery !== 'email' && <div className="offer-fields"><Field label="Street address and apartment" name="street" /><Field label="City" name="city" /><Field label="State" name="state" /><Field label="ZIP code" name="zip" /></div>}
          </fieldset>
          <p className="offer-preview-note">Private preview. Use sample details. The live checkout will collect payment securely.</p>
          <button className="offer-card-button" type="submit">Preview certificate <ArrowRight size={18} /></button>
        </form>
      </div>}
      {step === 'certificate' && <div className="certificate-preview"><h2 id="gift-dialog-title">Your gift certificate</h2><div className="printable-gift"><Certificate gift={chosen} recipient={name} sample /><p>Redeem with Rhyze Fitness to begin your {chosen.months}-month package. Studio staff can help you claim your gift.</p></div><button className="offer-card-button" onClick={() => window.print()}>Print or save as PDF <Printer size={17} /></button><p className="offer-preview-note">Sample only. This preview does not charge or send an order.</p></div>}
      {step === 'claim' && <div><h2 id="gift-dialog-title">Redeem a gift</h2><p>Sign in or create your own Rhyze account to claim the code on your certificate. Your two- or three-month package begins when you confirm redemption.</p><p>Need help with your code? Bring the certificate to the studio and our team can help.</p><p className="offer-preview-note">Online claims will be available at launch.</p><button className="offer-card-button" onClick={() => dialog.current?.close()}>Back to certificates <Check size={18} /></button></div>}
    </dialog>
    {step === 'certificate' && createPortal(<section className="gift-print-root offer-page" aria-hidden="true">
      <Certificate gift={chosen} recipient={name} sample />
      <div className="gift-print-instructions"><h2>How to redeem</h2><p>Claim your certificate online with Rhyze Fitness or bring it to the studio for help.
        Your {chosen.months}-month package begins when you redeem. Each event credit covers any studio event.</p>
        <p>Sample code <strong>PREVIEW-ONLY</strong></p></div>
    </section>, document.body)}
  </main>;
}
