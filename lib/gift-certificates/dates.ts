import { STUDIO_TIME_ZONE } from '@/lib/config/studio';
import { localDateKey } from '@/lib/domain/schedule/public-calendar';
import { zonedLocalDateTimeToDate } from '@/lib/domain/schedule/recurrence-service';

/** The last millisecond of the final studio calendar date, including leap days and DST. */
export function endOfGiftWindow(start: Date, months: number) {
  const [year, month, day] = localDateKey(start, STUDIO_TIME_ZONE)
    .split('-')
    .map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay) + 1);
  const midnight = zonedLocalDateTimeToDate(
    target.toISOString().slice(0, 10) + 'T00:00',
    STUDIO_TIME_ZONE,
  );
  return new Date(midnight.getTime() - 1);
}

export function giftDateLabel(date: Date) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: STUDIO_TIME_ZONE,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
}
