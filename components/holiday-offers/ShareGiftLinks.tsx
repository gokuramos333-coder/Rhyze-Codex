'use client';

import { useState } from 'react';
import { giftPackages } from './packages';

export function ShareGiftLinks({ baseUrl }: { baseUrl: string }) {
  const [packageId, setPackageId] = useState('');
  const [feedback, setFeedback] = useState('');
  const url = new URL('/gift-certificates', baseUrl);
  if (packageId) url.searchParams.set('gift', packageId);
  const link = url.toString();
  const message = 'Here’s your Rhyze gift certificate link. Open it to enter the gift details, choose delivery and pay securely: ' + link;
  return <section className="max-w-xl space-y-3 rounded-xl border border-white/15 p-5">
    <h2 className="font-display text-3xl">Send a gift purchase link</h2>
    <p>The buyer enters their own card details. Once payment clears, their printable certificate is emailed automatically.</p>
    <label className="block">Choose a gift
      <select value={packageId} onChange={event => {setPackageId(event.target.value); setFeedback('');}} className="mt-2 block w-full rounded bg-rhyze-charcoal p-2">
        <option value="">Let the buyer choose</option>
        {giftPackages.map(gift => <option key={gift.id} value={gift.id}>{gift.name} · ${gift.price}</option>)}
      </select>
    </label>
    <input aria-label="Gift purchase link" readOnly value={link} onFocus={event => event.target.select()} className="w-full rounded bg-rhyze-charcoal p-2" />
    <div className="flex flex-wrap items-center gap-4">
      <button className="rounded border px-3 py-2" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(link); setFeedback('Link copied.'); }
        catch { setFeedback('Select and copy the link above.'); }
      }}>Copy link</button>
      <a className="text-rhyze-gold underline" href={'sms:?&body=' + encodeURIComponent(message)}>Text link</a>
      <a className="text-rhyze-gold underline" href={'mailto:?subject=' + encodeURIComponent('Your Rhyze gift certificate link') + '&body=' + encodeURIComponent(message)}>Email link</a>
    </div>
    <p role="status">{feedback}</p>
  </section>;
}
