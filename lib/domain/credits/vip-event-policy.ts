const ANY_EVENT_START = new Date('2026-11-01T04:00:00Z');
const DECEMBER_START = new Date('2026-12-01T05:00:00Z');
const studioMonth = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: 'long', year: 'numeric',
});

export const VIP_MONTHLY_EVENT_CREDIT_POLICY =
  'VIP members receive one free credit each month for their own admission to any studio event. It expires at the end of the month.';

export function isVipMonthlyEventCredit(label: string) {
  return label.startsWith('Event credit') && label.toLowerCase().includes('vip complimentary event credit');
}

export function vipEventAccessCopy(date?: Date | null) {
  if (date && date >= ANY_EVENT_START && date < DECEMBER_START) {
    return 'For November 2026, VIP members may use one valid monthly event credit for ANY event, including Tricia. Credits expire at month end; no rollover.';
  }
  return VIP_MONTHLY_EVENT_CREDIT_POLICY;
}

export function vipMonthlyCreditCovers(input: {
  label: string;
  isUnlimited?: boolean;
  now?: Date;
  occurrenceStartsAt?: Date;
  validFrom?: Date;
  validUntil?: Date | null;
  className?: string | null;
  instructorName?: string | null;
}) {
  const { now, occurrenceStartsAt, validFrom, validUntil } = input;
  if (input.isUnlimited || !now || !occurrenceStartsAt || !validFrom || !validUntil ||
      !(validFrom <= now && now < validUntil && validFrom <= occurrenceStartsAt && occurrenceStartsAt < validUntil)) return false;
  const month = studioMonth.format(occurrenceStartsAt);
  if (studioMonth.format(now) !== month) return false;
  // Grant labels with and without an expiry suffix are in use. Honor the
  // printed grant month even when an older account used a fixed UTC offset.
  const datedGrant = input.label.match(/([A-Za-z]+ \d{4}) VIP complimentary event credit/i);
  if (datedGrant && datedGrant[1].toLowerCase() !== month.toLowerCase()) return false;
  return occurrenceStartsAt >= ANY_EVENT_START || !/tricia/i.test(`${input.className ?? ''} ${input.instructorName ?? ''}`);
}
