import type { Prisma } from '@prisma/client';
import { normalizeFriendPhone } from '@/lib/payments/black-friday-new-friend';
import { INTRO_PRODUCT_IDS, introWindow, isTwoWeekAccount } from './two-week-intro';

type Tx = Prisma.TransactionClient;
/** A returning client may have registered a second email. Use both name and cell so a
 * household sharing one number can still book distinct people. Serialize equivalent profiles. */
export async function introClientAccounts(tx: Tx, userId: string) {
  const client = await tx.user.findUnique({ where: { id: userId }, select: { name: true, memberProfile: { select: { phone: true } } } });
  const name = client?.name?.trim().toLowerCase().replace(/\s+/g, ' ');
  const phone = normalizeFriendPhone(client?.memberProfile?.phone);
  if (!name || !phone) return [userId];
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'intro-client:' + name + ':' + phone}, 0))`;
  const accounts = await tx.$queryRaw<{ id: string }[]>`SELECT u.id FROM "User" u JOIN "MemberProfile" p ON p."userId" = u.id
    WHERE lower(regexp_replace(trim(u.name), '[[:space:]]+', ' ', 'g')) = ${name}
      AND regexp_replace(p.phone, '[^0-9]', '', 'g') IN (${phone.startsWith('+1') ? phone.slice(2) : phone.slice(1)}, ${phone.slice(1)})`;
  return [...new Set([userId, ...accounts.map(row => row.id)])];
}
export async function hasPriorStudioAccess(tx: Tx, userIds: string[], excludePurchaseId?: string) {
  const userId = { in: userIds };
  const evidence = await Promise.all([
    tx.sombleClientProfile.findFirst({ where: { userId, OR: [{ totalWorkouts: { gt: 0 } }, { lastWorkoutAt: { not: null } }] }, select: { id: true } }),
    tx.sombleTransaction.findFirst({ where: { userId, amountCents: { gt: 0 } }, select: { id: true } }),
    tx.commerceOrder.findFirst({ where: { userId, kind: 'EVENT', paidAt: { not: null } }, select: { id: true } }),
    tx.membership.findFirst({ where: { userId }, select: { id: true } }),
    tx.purchase.findFirst({ where: { userId, paidAt: { not: null }, ...(excludePurchaseId ? { id: { not: excludePurchaseId } } : {}) }, select: { id: true } }),
    tx.attendanceRecord.findFirst({ where: { userId, status: { in: ['ATTENDED', 'CHECKED_IN'] } }, select: { id: true } }),
    tx.booking.findFirst({ where: { userId, status: 'ATTENDED' }, select: { id: true } }),
  ]);
  return evidence.some(Boolean);
}

export function pendingIntro(tx: Tx, userIds: string[]) {
  const userId = { in: userIds };
  return tx.purchase.findFirst({ where: { userId, status: 'PENDING', productId: { in: INTRO_PRODUCT_IDS } } });
}

export async function activateIntroAccount(tx: Tx, account: { id: string; validUntil: Date | null } | undefined, startsAt: Date) {
  if (account && isTwoWeekAccount(account) && !account.validUntil)
    await tx.creditAccount.update({ where: { id: account.id }, data: introWindow(startsAt) });
}

export async function resetUnusedIntro(tx: Tx, snapshot: unknown, now: Date) {
  const id = (snapshot as { creditAccountId?: string } | null)?.creditAccountId;
  if (!id || !isTwoWeekAccount({ id })) return;
  const account = await tx.creditAccount.findUnique({ where: { id } });
  if (!account?.validUntil || now >= account.validFrom) return;
  const remaining = await tx.booking.findFirst({
    where: { userId: account.userId, status: { not: 'CANCELLED' }, policySnapshot: { path: ['creditAccountId'], equals: id } },
    select: { id: true },
  });
  if (!remaining) await tx.creditAccount.update({ where: { id }, data: { validFrom: account.createdAt, validUntil: null } });
}
