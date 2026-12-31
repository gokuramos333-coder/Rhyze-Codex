export function parseClassPriceCents(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  // Only an explicit zero makes a class free. Never coerce blanks or round tiny amounts to zero.
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function shouldSyncOccurrencePrice(
  previousTemplatePriceCents: number | null,
  occurrencePriceCents: number | null,
): boolean {
  return (
    occurrencePriceCents === null ||
    occurrencePriceCents === previousTemplatePriceCents
  );
}

export function isComplimentaryClass(o: {
  priceCents?: number | null;
  archivedAt?: Date | null;
  template: { isEvent?: boolean; isActive?: boolean; archivedAt?: Date | null };
}) {
  return o.priceCents === 0 && !o.archivedAt && o.template.isEvent === false &&
    o.template.isActive !== false && !o.template.archivedAt;
}

export function complimentaryBooking(snapshot: unknown) {
  return (snapshot as { complimentaryClass?: boolean } | null)?.complimentaryClass === true;
}
