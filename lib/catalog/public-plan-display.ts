export const introNames = {
  'intro-three-classes': '3 Class Intro',
  'intro-unlimited-two-weeks': 'Unlimited 2 Week Intro',
} as const;

export function planDisplayName(product: { id: string; name: string }) {
  return Object.hasOwn(introNames, product.id)
    ? introNames[product.id as keyof typeof introNames]
    : product.name;
}

export function groupPublicPlans<
  T extends { id: string; billingInterval: string; kind?: string },
>(products: T[]) {
  const intros: T[] = [];
  const memberships: T[] = [];
  const singleClasses: T[] = [];
  const packs: T[] = [];
  for (const product of products) {
    if (Object.hasOwn(introNames, product.id)) intros.push(product);
    else if (product.kind === 'DROP_IN') singleClasses.push(product);
    else if (
      product.billingInterval !== 'ONE_TIME' &&
      product.kind !== 'CLASS_PACK'
    )
      memberships.push(product);
    else packs.push(product);
  }

  return [
    { key: 'intros', title: 'Intro offers', products: intros },
    {
      key: 'memberships',
      title: memberships.some((plan) => plan.billingInterval === 'YEARLY')
        ? 'Memberships'
        : 'Monthly memberships',
      products: memberships,
    },
    { key: 'single', title: 'Pay per class', products: singleClasses },
    { key: 'packs', title: 'Class packs', products: packs },
  ].filter((group) => group.products.length);
}

export function membershipClassRate(product: {
  billingInterval: string;
  priceCents: number;
  includedCredits: number | null;
  isUnlimited: boolean;
  kind?: string;
}) {
  if (product.billingInterval !== 'MONTHLY' || product.kind === 'CLASS_PACK')
    return null;
  const classes = product.isUnlimited ? 12 : product.includedCredits;
  if (!classes || classes < 1) return null;
  const rate = (product.priceCents / 100 / classes).toFixed(2);
  const comparison = product.isUnlimited
    ? `Ex. At ${classes} classes a month, you would pay`
    : `Use all ${classes} each month and pay`;
  return `A standard class is $25. ${comparison} $${rate} per class.`;
}
