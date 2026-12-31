'use client';
import React, { useState, useTransition } from 'react';
import type { MemberProfile } from '@prisma/client';
import { BirthdayFields } from '@/components/domain/accounts/BirthdayFields';

const fields = [
  ['preferredName', 'Preferred name'],
  ['phone', 'Phone'],
  ['addressLine1', 'Street address'],
  ['addressLine2', 'Apartment or unit'],
  ['city', 'City'],
  ['region', 'State or region'],
  ['postalCode', 'ZIP or postal code'],
  ['emergencyContactName', 'Emergency contact'],
  ['emergencyContactPhone', 'Emergency phone'],
] as const;

export function ClientProfileForm({
  profile,
  save,
}: {
  profile: Pick<MemberProfile, (typeof fields)[number][0] | 'dateOfBirth'> | null;
  save: (data: FormData) => Promise<string | null>;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>();
  return (
    <form
      autoComplete="off"
      className="mt-5 grid min-w-0 gap-4"
      onChange={() => setResult(undefined)}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        start(async () => {
          try {
            setResult(await save(data));
          } catch {
            setResult(
              'Check your connection and refresh to verify the saved details.',
            );
          }
        });
      }}
    >
      <fieldset
        disabled={pending}
        className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2"
      >
        {fields.map(([key, label]) => (
          <label key={key} className="grid min-w-0 gap-1 text-xs font-bold">
            {label}
            <input
              name={key}
              type={key.toLowerCase().includes('phone') ? 'tel' : 'text'}
              maxLength={120}
              defaultValue={profile?.[key] ?? ''}
              className="min-h-12 w-full min-w-0 border border-black/20 bg-white px-3 text-base font-normal"
            />
          </label>
        ))}
        <BirthdayFields
          optional
          value={profile?.dateOfBirth}
          className="col-span-full min-w-0"
        />
      </fieldset>
      {result !== undefined && (
        <p role={result ? 'alert' : 'status'} className="text-sm font-bold">
          {result ?? 'Contact details saved.'}
        </p>
      )}
      <button
        disabled={pending}
        className="min-h-12 bg-rhyze-black px-4 text-xs font-black uppercase tracking-widest text-white disabled:opacity-60"
      >
        {pending ? 'Saving…' : 'Save contact details'}
      </button>
    </form>
  );
}
