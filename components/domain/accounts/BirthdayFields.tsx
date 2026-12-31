import React from 'react';
import { birthdayMonthDay } from '@/lib/domain/birthdays/birthday-reminders';

const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export function BirthdayFields({
  value,
  className = '',
  optional = false,
}: {
  value?: Date | null;
  className?: string;
  optional?: boolean;
}) {
  const selected = birthdayMonthDay(value);
  const inputClassName =
    'focus-ring min-h-14 w-full border border-rhyze-black/20 bg-white px-4 text-base outline-none focus:border-rhyze-coral';

  return (
    <fieldset className={className}>
      <legend className="text-xs font-black uppercase tracking-[0.22em] text-rhyze-black/65">
        Birthday{' '}
        {!optional && (
          <span className="text-rhyze-coral" aria-hidden="true">
            *
          </span>
        )}
      </legend>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <label className="grid gap-1.5 text-xs font-bold text-rhyze-black/60">
          Birthday month
          <select
            name="birthdayMonth"
            required={!optional}
            defaultValue={selected.month || ''}
            className={inputClassName}
          >
            <option value="" disabled>
              Month
            </option>
            {months.map((month, index) => (
              <option key={month} value={index + 1}>
                {month}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1.5 text-xs font-bold text-rhyze-black/60">
          Birthday day
          <select
            name="birthdayDay"
            required={!optional}
            defaultValue={selected.day || ''}
            className={inputClassName}
          >
            <option value="" disabled>
              Day
            </option>
            {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="mt-2 text-xs font-bold text-rhyze-black/50">
        {optional
          ? 'Month and day only. This does not change birthday email preferences.'
          : 'No year needed. We use this to celebrate upcoming birthdays and help management send your free standard class.'}
      </p>
    </fieldset>
  );
}
