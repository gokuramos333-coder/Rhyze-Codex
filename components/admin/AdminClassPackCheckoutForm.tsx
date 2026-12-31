'use client';
import React, { useState, useTransition } from 'react';
import { ADMIN_EIGHT_PACK_ID, adminPackQuote } from '@/lib/domain/memberships/admin-pack-quote';

export function AdminClassPackCheckoutForm({
  userId,
  clientName,
  action,
}: {
  userId: string;
  clientName: string;
  action: (data: FormData) => Promise<{ url: string } | { error: string }>;
}) {
  const [type, setType] = useState('none');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [pending, startTransition] = useTransition();
  const [link, setLink] = useState('');
  const [message, setMessage] = useState('');
  const field = React.useRef<HTMLInputElement>(null);
  let quote: ReturnType<typeof adminPackQuote> | null = null;
  try {
    quote = adminPackQuote(
      { packDiscountType: type, packDiscountValue: value, discountReason: reason },
      17900,
    );
  } catch {
    /* Invalid inputs never enable submission. */
  }
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const control = 'mt-1 min-h-12 min-w-0 w-full border border-black/20 bg-white px-3 text-rhyze-black';
  return (
    <section
      className="mt-5 min-w-0 border border-rhyze-orange/30 bg-orange-50 p-3 sm:p-5"
      aria-labelledby="admin-pack-heading"
    >
      <h3 id="admin-pack-heading" className="font-display text-2xl tracking-wider">
        8-CLASS PACK · PAYMENT LINK
      </h3>
      <p className="mt-2 text-sm">
        For <strong>{clientName}</strong>. Eight standard-class credits after verified payment. This
        one-time purchase leaves existing memberships unchanged.
      </p>
      <form
        className="mt-4 grid min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!quote || pending || link) return;
          const data = new FormData(event.currentTarget);
          setMessage('');
          startTransition(async () => {
            try {
              const result = await action(data);
              if ('url' in result) setLink(result.url);
              else setMessage(result.error);
            } catch {
              setMessage(
                'We could not verify a link. Check pending pack purchases before trying again.',
              );
            }
          });
        }}
      >
        <fieldset disabled={pending || !!link} className="grid min-w-0 gap-3">
          <input type="hidden" name="userId" value={userId} />
          <label className="min-w-0 text-sm font-bold">
            Package
            <select name="productId" className={control} defaultValue={ADMIN_EIGHT_PACK_ID}>
              <option value={ADMIN_EIGHT_PACK_ID}>8-Class Pack · $179.00 one time</option>
            </select>
          </label>
          <label className="min-w-0 text-sm font-bold">
            Optional discount
            <select
              name="packDiscountType"
              value={type}
              className={control}
              onChange={(event) => {
                setType(event.target.value);
                setValue('');
                setReason('');
              }}
            >
              <option value="none">No discount — full price</option>
              <option value="percent">Percent off</option>
              <option value="amount">Dollar amount off</option>
            </select>
          </label>
          {type !== 'none' && (
            <>
              <label className="min-w-0 text-sm font-bold">
                Discount value
                <input
                  aria-label="Discount value"
                  name="packDiscountValue"
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  required
                  className={control}
                />
                <span className="mt-1 block text-xs font-normal">
                  {type === 'percent'
                    ? 'Percentage off this purchase only (example: 20).'
                    : 'Dollars off this purchase only (example: 35.80).'}
                </span>
              </label>
              <label className="min-w-0 text-sm font-bold">
                Discount reason
                <input
                  name="discountReason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  minLength={3}
                  maxLength={240}
                  required
                  className={control}
                />
              </label>
            </>
          )}
        </fieldset>
        <div aria-live="polite" className="min-w-0 border border-black/10 bg-white p-4 text-sm">
          <p>Public price: $179.00 — unchanged</p>
          {quote ? (
            <>
              <p className="mt-1">
                Discount: {money(quote.discountCents)}
                {type === 'percent' ? ` (${value}%)` : ''}
              </p>
              <p className="mt-2 text-lg font-black">
                Final one-time payment: {money(quote.amountCents)}
              </p>
            </>
          ) : (
            <p role="alert" className="mt-2 font-bold">
              Enter a discount and a reason of 3–240 characters. Leave at least $1 to pay.
            </p>
          )}
        </div>
        {!link ? (
          <>
            <p className="text-xs">
              Only {clientName} receives the credits. Creating the link won’t charge a card or send an
              email.
            </p>
            <button
              type="submit"
              disabled={!quote || pending}
              className="min-h-12 w-full bg-rhyze-black px-4 py-3 text-sm font-black text-white disabled:opacity-50"
            >
              {pending ? 'Verifying checkout…' : 'Create payment link'}
            </button>
          </>
        ) : (
          <div className="grid min-w-0 gap-2">
            <label className="min-w-0 text-sm font-bold">
              Private payment link for {clientName}
              <input
                ref={field}
                readOnly
                value={link}
                onFocus={(e) => e.target.select()}
                className={control}
              />
            </label>
            <button
              type="button"
              className="min-h-12 bg-rhyze-black px-4 text-sm font-bold text-white"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  setMessage('Copied. Send the link directly to ' + clientName + '.');
                } catch {
                  field.current?.select();
                  setMessage('Select Copy to copy the highlighted link.');
                }
              }}
            >
              Copy payment link
            </button>
            <p className="text-xs">
              Share privately. This link is for a single purchase and expires if unused.
            </p>
          </div>
        )}
        <p role="status" className="text-sm font-bold">
          {message}
        </p>
      </form>
    </section>
  );
}
