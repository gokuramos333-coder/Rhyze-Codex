import 'server-only';
import type { GiftCertificateOrder, Prisma } from '@prisma/client';
import { canAccessArea } from '@/lib/auth/authorization';
import { normalizeFriendPhone } from '@/lib/payments/black-friday-new-friend';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { GIFT_REASON_PREFIX } from '@/lib/domain/credits/gift-credit';
import { giftPackages } from '@/components/holiday-offers/packages';
import { endOfGiftWindow, giftDateLabel } from './dates';
import { giftCodeHash } from './secrets';

type Tx = Prisma.TransactionClient;
type ClaimInput = {
  code: string;
  memberId: string;
  actorId: string;
  staffVerification?: string;
};

export class GiftClaimError extends Error {}
const unavailable = 'Check the gift code and the cell number in your profile, or ask the studio for help.';

export function giftPackageName(packageId: string) {
  return giftPackages.find((gift) => gift.id === packageId)?.name ?? 'Studio gift';
}

function terms(order: GiftCertificateOrder, memberId: string, now: Date) {
  if (!order.paidAt || !order.claimBy || order.status !== 'PAID') throw new GiftClaimError(unavailable);
  const late = now > order.claimBy;
  const end = late ? null : endOfGiftWindow(now, order.months);
  return {
    packageName: giftPackageName(order.packageId),
    classes: order.classCount,
    events: order.eventCount,
    dollars: (order.amountCents / 100).toFixed(2),
    endLabel: end ? giftDateLabel(end) : null,
    // Compare at confirmation, including a changed claim date or anniversary boundary.
    validThrough: end?.toISOString() ?? null,
    confirmation: JSON.stringify([order.id, memberId, end?.toISOString() ?? 'studio-credit']),
  };
}

async function staffActor(tx: Tx, actorId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { status: true, role: true } });
  if (!actor || actor.status !== 'ACTIVE' || !canAccessArea(actor.role, 'admin')) throw new GiftClaimError('Staff access required.');
}

async function loadClaim(tx: Tx, input: ClaimInput, lock: boolean) {
  if (!input.code.trim() || input.code.length > 64) throw new GiftClaimError(unavailable);
  const hash = giftCodeHash(input.code);
  if (lock) await tx.$queryRaw`SELECT id FROM "GiftCertificateOrder" WHERE "redeemCodeHash"=${hash} FOR UPDATE`;
  const order = await tx.giftCertificateOrder.findUnique({ where: { redeemCodeHash: hash } });
  if (!order || order.status !== 'PAID' || !order.claimBy || !order.paidAt) throw new GiftClaimError(unavailable);
  const member = await tx.user.findUnique({ where: { id: input.memberId }, select: { status: true, memberProfile: { select: { phone: true } } } });
  if (!member || member.status !== 'ACTIVE') throw new GiftClaimError(unavailable);
  if (input.staffVerification !== undefined) {
    await staffActor(tx, input.actorId);
    if (input.staffVerification.trim().length < 5 || input.staffVerification.length > 250) throw new GiftClaimError('Record how you verified the intended recipient.');
  } else {
    const phone = normalizeFriendPhone(member.memberProfile?.phone);
    if (input.memberId !== input.actorId || !phone || phone !== normalizeFriendPhone(order.recipientPhone)) throw new GiftClaimError(unavailable);
  }
  if (order.claimedById && order.claimedById !== input.memberId) throw new GiftClaimError(unavailable);
  return order;
}

export async function previewGiftClaim(tx: Tx, input: ClaimInput, now = new Date()) {
  const order = await loadClaim(tx, input, false);
  if (order.claimedAt) throw new GiftClaimError('This certificate is already on this account.');
  return terms(order, input.memberId, now);
}

export async function confirmGiftClaim(tx: Tx, input: ClaimInput, confirmation: string, now = new Date()) {
  const order = await loadClaim(tx, input, true);
  if (order.claimedAt) return;
  const preview = terms(order, input.memberId, now);
  if (preview.confirmation !== confirmation) throw new GiftClaimError('The dates have changed. Review your gift again before activating.');
  await lockMembershipEntitlements(tx, input.memberId);
  const studioCreditCents = preview.endLabel ? 0 : order.amountCents;
  await tx.giftCertificateOrder.update({ where: { id: order.id }, data: {
    claimedAt: now, claimedById: input.memberId, studioCreditCents,
  } });
  if (preview.validThrough) {
    const validUntil = new Date(Date.parse(preview.validThrough) + 1);
    for (const [kind, quantity] of [['CLASS', order.classCount], ['EVENT', order.eventCount]] as const) {
      if (!quantity) continue;
      const id = `gift-credit:${kind}:sold:${order.id}`;
      await tx.creditAccount.create({ data: {
        id, userId: input.memberId, label: `${kind === 'CLASS' ? 'Class' : 'Event'} credit — ${preview.packageName}`,
        validFrom: now, validUntil,
        entries: { create: { type: 'GRANT', quantity, sourceReturnKey: id, reason: GIFT_REASON_PREFIX + preview.packageName } },
      } });
    }
  }
  await tx.auditLog.create({ data: {
    actorId: input.actorId, action: 'gift-certificate.claim', entityType: 'GiftCertificateOrder', entityId: order.id,
    after: { recipientUserId: input.memberId, studioCreditCents, validThrough: preview.validThrough,
      ...(input.staffVerification ? { staffVerification: input.staffVerification.trim() } : { verification: 'code-and-recipient-phone' }) },
  } });
}

/** Apply face value to an identified in-studio sale, exactly once per submitted receipt. */
export async function spendGiftStudioCredit(tx: Tx, input: { actorId: string; orderId: string; memberId: string; cents: number; receipt: string }) {
  await staffActor(tx, input.actorId);
  const receipt = input.receipt.trim();
  if (!Number.isSafeInteger(input.cents) || input.cents <= 0 || !/^[A-Za-z0-9][A-Za-z0-9._/-]{2,79}$/.test(receipt)) {
    throw new GiftClaimError('Enter a positive amount and a unique studio sale or receipt reference.');
  }
  await tx.$queryRaw`SELECT id FROM "GiftCertificateOrder" WHERE id=${input.orderId} FOR UPDATE`;
  const order = await tx.giftCertificateOrder.findUnique({ where: { id: input.orderId } });
  if (!order || order.status !== 'PAID' || !order.claimedAt || order.claimedById !== input.memberId) {
    throw new GiftClaimError('That certificate has no available studio balance for this member.');
  }
  const id = `gift-spend:${order.id}:${receipt.toLowerCase()}`;
  const prior = await tx.auditLog.findUnique({ where: { id } });
  if (prior) {
    if ((prior.after as { amountCents?: number } | null)?.amountCents !== input.cents) throw new GiftClaimError('That receipt was used for a different amount.');
    return;
  }
  if (order.studioCreditCents < input.cents) throw new GiftClaimError('The amount exceeds the available studio balance.');
  await tx.giftCertificateOrder.update({ where: { id: order.id }, data: { studioCreditCents: { decrement: input.cents } } });
  await tx.auditLog.create({ data: {
    id, actorId: input.actorId, action: 'gift-certificate.spend', entityType: 'GiftCertificateOrder', entityId: order.id,
    before: { balanceCents: order.studioCreditCents },
    after: { receipt, amountCents: input.cents, balanceCents: order.studioCreditCents - input.cents, recipientUserId: input.memberId },
  } });
}
