'use client';
import { useActionState, useState } from 'react';
import { memberGiftClaim, staffGiftClaim } from '@/app/(portal)/member/gift-certificates/actions';

const field = 'mt-1 block min-h-12 w-full rounded border border-black/25 bg-white px-3 text-black';
export function ClaimGiftForm({ staff = false }: { staff?: boolean }) {
  const [state, action, pending] = useActionState(staff ? staffGiftClaim : memberGiftClaim, {});
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const [verification, setVerification] = useState('');
  if (state.done) return <p role="status" className="mt-4 border-l-4 border-rhyze-gold p-3 font-bold">Gift added to the recipient’s account.</p>;
  return <form action={action} className="mt-5 grid max-w-lg gap-4">
    <label className="font-bold">Certificate code
      <input className={field} autoComplete="off" autoCapitalize="characters" required maxLength={64} name="code" value={code} onChange={e => setCode(e.target.value)} readOnly={Boolean(state.preview)} />
    </label>
    {staff && <>
      <label className="font-bold">Recipient’s Rhyze account email<input className={field} name="email" value={email} onChange={e => setEmail(e.target.value)} type="email" required readOnly={Boolean(state.preview)} /></label>
      <label className="font-bold">How did you verify the intended recipient?<input className={field} name="verification" value={verification} onChange={e => setVerification(e.target.value)} required minLength={5} maxLength={250} readOnly={Boolean(state.preview)} /></label>
    </>}
    {state.error && <p role="alert" className="font-bold">{state.error}</p>}
    {state.preview && <div className="border-l-4 border-rhyze-gold p-4">
      <strong>{state.preview.packageName}</strong>
      {state.preview.endLabel ? <p>Activate today for {state.preview.classes ? `${state.preview.classes} standard classes and ` : ''}{state.preview.events} studio events through {state.preview.endLabel} (New Jersey). Each event credit admits you to any studio event with an available spot.</p>
        : <p>The package claim period has ended. Claim ${state.preview.dollars} in studio credit, available at the front desk with no expiration.</p>}
      <input type="hidden" name="confirm" value="yes" /><input type="hidden" name="confirmation" value={state.preview.confirmation} />
    </div>}
    <button disabled={pending} className="min-h-12 rounded bg-rhyze-gold px-5 py-3 font-bold text-black disabled:opacity-50">{pending ? 'Please wait…' : state.preview ? 'Confirm and claim gift' : 'Review my gift'}</button>
  </form>;
}
