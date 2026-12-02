'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowRight, ArrowUpRight, CalendarDays, Gift, Mail, Printer, X } from 'lucide-react';
import { giftContents, giftPackages, type GiftPackage } from './packages';
import { GiftCertificate } from './GiftCertificate';
import './holiday-offers.css';

const samplePurchase = new Date('2026-12-02T12:00:00-05:00');

function Field({ label, name, type = 'text' }: { label: string; name: string; type?: string }) {
  return <label className="offer-field">{label}<input type={type} name={name} autoComplete="off" required /></label>;
}

type GiftOffersProps = {
  preview?: boolean;
  signedIn?: boolean;
  purchase?: string;
  requestedGift?: string;
};

export function GiftOffers({ preview = false, signedIn = false, purchase, requestedGift }: GiftOffersProps) {
  const claimPath = '/member/gift-certificates';
  const authQuery = '?callbackUrl=' + encodeURIComponent(claimPath);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [restartable, setRestartable] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [chosen, setChosen] = useState<GiftPackage>(giftPackages[0]);
  const [step, setStep] = useState<'details' | 'certificate' | 'claim'>('details');
  const [delivery, setDelivery] = useState('email');
  const [name, setName] = useState('');
  const [purchasedAt, setPurchasedAt] = useState(samplePurchase);
  const [instance, setInstance] = useState(0);
  useEffect(() => {
    const gift = giftPackages.find(item => item.id === requestedGift);
    if (gift) {
      setChosen(gift);
      dialog.current?.showModal();
    }
  }, [requestedGift]);
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        submitting.current = false;
        setPending(false);
      }
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);
  function open(gift: GiftPackage, next: 'details' | 'claim') {
    if (submitting.current) return;
    setError('');
    setRestartable(false);
    setChosen(gift); setStep(next); setDelivery('email'); setName(''); setInstance(n => n + 1);
    dialog.current?.showModal();
  }
  async function startCheckout(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (preview) {
      setName(String(fields.recipientName).trim());
      setPurchasedAt(new Date());
      setStep('certificate');
      dialog.current?.scrollTo(0, 0);
      return;
    }
    const order = { ...fields, delivery, packageId: chosen.id };
    const fingerprint = JSON.stringify(order);
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    }
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/gift-certificates/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...order, requestKey: attempt.current.key }),
      });
      const data = await response.json();
      if (!response.ok || !data.url) {
        setRestartable(response.status === 409 && data.restartable === true);
        throw new Error(data.error || data.message || 'Checkout could not open. Please try again.');
      }
      window.location.assign(data.url);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Checkout could not open. Please try again.');
      submitting.current = false;
      setPending(false);
    }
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
          <div className="gift-paper-stack" aria-hidden="true"><GiftCertificate gift={giftPackages[0]} recipient="Jordan Sample" purchasedAt={samplePurchase} /></div>
        </div>
      </div>
    </section>
    {purchase === 'success' && <p className="offer-wrap gift-return" role="status">Thank you for your gift order. Once your payment is confirmed, we’ll email your printable certificate to the address you provided.</p>}
    {purchase === 'cancelled' && <p className="offer-wrap gift-return" role="status">You left checkout. Choose a gift below when you’re ready.</p>}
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
        <form onSubmit={startCheckout}>
          <fieldset><legend>Your details</legend><div className="offer-fields"><Field label="Your full name" name="buyerName" /><Field label="Your cell number" name="buyerPhone" type="tel" /><Field label="Your email" name="buyerEmail" type="email" /></div></fieldset>
          <fieldset><legend>Who’s it for?</legend><div className="offer-fields"><Field label="Recipient’s full name" name="recipientName" /><Field label="Recipient’s cell number" name="recipientPhone" type="tel" /></div></fieldset>
          <fieldset><legend>Delivery</legend><p className="offer-help">A printable copy goes to your email with every order.</p>
            <select aria-label="Delivery method" value={delivery} onChange={e => setDelivery(e.target.value)}><option value="email">Email my printable certificate</option><option value="buyer">Also mail a printed copy to me</option><option value="recipient">Also mail a printed copy to the recipient</option></select>
            {delivery !== 'email' && <div className="offer-fields"><Field label="Street address and apartment" name="street" /><Field label="City" name="city" /><Field label="State" name="state" /><Field label="ZIP code" name="zip" /></div>}
          </fieldset>
          <p className="offer-gift-terms">Claim the package within one year of purchase, then use the visits within {chosen.months} months. After one year, an unclaimed gift keeps its purchase amount as studio credit.</p>
          {preview && <p className="offer-preview-note">Private preview. Use sample details.</p>}
          {error && <p role="alert">{error}</p>}
          {restartable && <button type="button" className="offer-text-link" onClick={() => {
            attempt.current = null;
            setRestartable(false);
            setError('');
          }}>Start a fresh checkout</button>}
          <button className="offer-card-button" type="submit" disabled={pending || restartable}>{preview ? 'Preview certificate' : pending ? 'Opening checkout…' : 'Continue to payment'} <ArrowRight size={18} /></button>
        </form>
      </div>}
      {step === 'certificate' && <div className="certificate-preview"><h2 id="gift-dialog-title">Your gift certificate</h2><div className="printable-gift"><GiftCertificate gift={chosen} recipient={name} purchasedAt={purchasedAt} /><p>Claim your gift online or bring it to the studio for help.</p></div><button className="offer-card-button" onClick={() => window.print()}>Print or save as PDF <Printer size={17} /></button><p className="offer-preview-note">Sample only. This preview does not charge or send an order.</p></div>}
      {step === 'claim' && <div><h2 id="gift-dialog-title">Redeem a gift</h2><p>Sign in or create your own Rhyze account to claim the code on your certificate. Claim your package within one year of purchase. Your two or three months of visits begin when you confirm redemption. If the year has passed, the studio can help you use the original amount paid.</p><p>Need help with your code? Bring the certificate to the studio and our team can help.</p><div className="gift-claim-actions">
        {signedIn ? <Link className="offer-card-button" href={claimPath}>Redeem in my account <ArrowRight size={18} /></Link> : <>
          <Link className="offer-card-button" href={'/sign-in' + authQuery}>Sign in <ArrowRight size={18} /></Link>
          <Link className="offer-card-button gift-secondary" href={'/sign-up' + authQuery}>Create your account to redeem <ArrowRight size={18} /></Link>
        </>}
      </div></div>}
    </dialog>
    {step === 'certificate' && createPortal(<section className="gift-print-root offer-page" aria-hidden="true">
      <GiftCertificate gift={chosen} recipient={name} purchasedAt={purchasedAt} />
      <div className="gift-print-instructions"><h2>How to redeem</h2><p>Claim your certificate online with Rhyze Fitness or bring it to the studio for help.
        Your {chosen.months}-month package begins when you redeem. Each event credit covers any studio event.</p>
        <p>Sample code <strong>PREVIEW-ONLY</strong></p></div>
    </section>, document.body)}
  </main>;
}
