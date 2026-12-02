const vipEventBenefit = '1 free event credit each month for any studio event of your choice.';
export const singleClassValidityCopy = 'Your credit expires 3 months from the date of purchase.';

type MembershipCopySource = {
  kind?: string;
  description: string;
  isUnlimited: boolean;
  includedCredits: number | null;
  cancellationPolicy: string | null;
};

export function publicMembershipDescription(description: string) {
  return description.replace(/Founding members lock in \$199\/month for life\.?\s*/gi, '').trim();
}

function meaningKey(sentence: string) {
  const normalized = sentence
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.includes('first') && normalized.includes('client')) {
    return 'first-time-clients';
  }
  if (
    normalized.includes('unlimited') &&
    normalized.includes('standard class')
  ) {
    return 'unlimited-standard-classes';
  }
  if (
    (normalized.includes('specialty') || normalized.includes('event')) &&
    (normalized.includes('exclude') || normalized.includes('not included'))
  ) {
    return 'specialty-events-excluded';
  }
  if (normalized.includes('credit') && normalized.includes('roll over')) {
    return 'credits-rollover';
  }
  if (normalized.includes('activat') && normalized.includes('first class')) {
    return 'trial-activation';
  }
  if (normalized.includes('expir') && normalized.includes('day')) {
    return 'trial-expiration';
  }
  if (normalized.includes('merch') && normalized.includes('%')) {
    return normalized.match(/\d+%/)?.[0]
      ? `merch-${normalized.match(/\d+%/)![0]}`
      : 'merch-discount';
  }

  return normalized;
}

// Imported catalog descriptions sometimes include these terms as ordinary feature bullets.
function isCheckoutTerm(line: string) {
  return /\b(?:roll[ -]?over|cancel(?:lation|lations|led|ling|ing)?|no[- ]shows?)\b/i.test(line);
}

function descriptionLines(product: MembershipCopySource) {
  return publicMembershipDescription(product.description)
    .split(/\n|(?<=[.!?])\s+/)
    .map(line => line.trim())
    .filter(Boolean);
}

function uniqueDetails(lines: string[]) {
  const seen = new Set<string>();
  return lines.filter(line => {
    const key = meaningKey(line);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function membershipDisplayDetails(product: MembershipCopySource) {
  const vip = product.kind === 'VIP';
  const details = descriptionLines(product)
    .filter(line => !isCheckoutTerm(line) && line !== product.cancellationPolicy?.trim())
    .filter(line => !vip || !/^(?:eligible event choices are announced monthly|monthly eligible event list)/i.test(line))
    .map(line => vip && /^(?:1|one) (?:eligible )?specialty (?:event|class) (?:per month|monthly)\.?$/i.test(line) ? vipEventBenefit : line);
  if (vip && !details.includes(vipEventBenefit)) details.push(vipEventBenefit);
  if (product.kind === 'DROP_IN') details.push(singleClassValidityCopy);
  return uniqueDetails(details);
}

export function membershipCheckoutTerms(product: MembershipCopySource) {
  const terms = descriptionLines(product).filter(isCheckoutTerm);
  if (product.kind === 'VIP' && !terms.some(line => /roll[ -]?over/i.test(line))) {
    terms.push('Your monthly event credit expires at the end of the calendar month and does not roll over.');
  }
  if (product.cancellationPolicy?.trim()) terms.push(product.cancellationPolicy.trim());
  return uniqueDetails(terms);
}
