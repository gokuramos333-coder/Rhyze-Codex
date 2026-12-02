import type { Prisma } from '@prisma/client';
import { introClientAccounts } from './intro-entitlement';
import { legacyTrialInactivity, LEGACY_TRIAL_INACTIVITY_MS } from './legacy-trial-inactivity';
import { paidLegacyTrialPurchases } from './paid-legacy-trial';

export type LegacyTrialExpiry = {
  memberships: Map<string, Date>;
  creditAccounts: Map<string, Date>;
};

type Membership = { product: { kind: string }; purchase?: { paidAt?: Date | null } | null; currentPeriodStart?: Date };
type Account = { label: string; sourcePurchase?: { product: { kind: string }; paidAt?: Date | null } | null };

type Profile = { id: string; memberships: Membership[]; creditAccounts?: Account[] };

export async function legacyTrialExpiry(tx: Prisma.TransactionClient, userId: string, now: Date, memberships: Membership[], creditAccounts?: Account[], through = now) {
  return legacyTrialExpiryForMembers(tx, [{ id: userId, memberships, creditAccounts }], now, through);
}

/** Batch the payment lookup for staff directories and rosters; only verified paid
 * trials need individual identity and attendance history. The views stay read-only. */
export async function legacyTrialExpiryForMembers(tx: Prisma.TransactionClient, members: Profile[], now: Date, through = now) {
  const expiry: LegacyTrialExpiry = { memberships: new Map(), creditAccounts: new Map() };
  const oldEnough = (paidAt?: Date | null) => !paidAt || through.getTime() - paidAt.getTime() >= LEGACY_TRIAL_INACTIVITY_MS;
  const userIds = members.filter(({ memberships, creditAccounts }) =>
    memberships.some(m => m.product.kind === 'INTRO_TRIAL' && oldEnough(m.purchase?.paidAt ?? m.currentPeriodStart)) ||
    creditAccounts?.some(a => (a.sourcePurchase?.product.kind === 'INTRO_TRIAL' && oldEnough(a.sourcePurchase.paidAt)) ||
      a.label.startsWith('Somble · Intro Offer 7-Days · ')),
  ).map(user => user.id);
  if (!userIds.length) return expiry;
  const purchases = await paidLegacyTrialPurchases(tx, userIds);
  const linkedIds = new Map<string, string[]>();
  for (const purchase of purchases) {
    if (!oldEnough(purchase.paidAt)) continue;
    const accounts = linkedIds.get(purchase.userId) ?? await introClientAccounts(tx, purchase.userId);
    linkedIds.set(purchase.userId, accounts);
    const { expiredAt } = await legacyTrialInactivity(tx, accounts, purchase.paidAt, through, now);
    if (!expiredAt) continue;
    if (purchase.membershipId) expiry.memberships.set(purchase.membershipId, expiredAt);
    if (purchase.creditAccountId) expiry.creditAccounts.set(purchase.creditAccountId, expiredAt);
  }
  return expiry;
}

/** Staff may mark the roster later. Check funds for the class itself, using only
 * attendance evidence available by then; later visits cannot fund the booking. */
export async function legacyTrialBookingExpired(
  tx: Prisma.TransactionClient,
  booking: { userId: string; policySnapshot: unknown },
  startsAt: Date, now = new Date(),
) {
  const snapshot = booking.policySnapshot as { creditAccountId?: string; accessType?: string; importedAccessType?: string } | null;
  const identifiesTrial = snapshot?.accessType === 'INTRO_TRIAL' || snapshot?.importedAccessType === 'Intro Offer 7-Days';
  if (!snapshot?.creditAccountId && !identifiesTrial) return false;
  const paid = await paidLegacyTrialPurchases(tx, [booking.userId]);
  let funding = paid.find(purchase => purchase.creditAccountId && purchase.creditAccountId === snapshot?.creditAccountId);
  if (!funding && !snapshot?.creditAccountId && identifiesTrial && paid.length === 1 && paid[0].membershipId) {
    // Before the credit id was saved in snapshots, a unique linked trial can prove the funding.
    const trials = await tx.membership.count({ where: { userId: booking.userId, product: { kind: 'INTRO_TRIAL' } } });
    if (trials === 1) funding = paid[0];
  }
  if (!funding || startsAt.getTime() - funding.paidAt.getTime() < LEGACY_TRIAL_INACTIVITY_MS) return false;
  const accounts = await introClientAccounts(tx, booking.userId);
  return Boolean((await legacyTrialInactivity(tx, accounts, funding.paidAt, startsAt, now)).expiredAt);
}
