import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { isApprovedOwner } from '@/lib/auth/owner-access';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { BIRTHDAY_CLASS_PREFIX, GIFT_REASON_PREFIX } from '@/lib/domain/credits/gift-credit';
import { qualifyingMembershipWhere } from '@/lib/domain/memberships/active-membership';
import { studioCampaignDraft } from '@/lib/domain/engagement/campaign-previews';
import { localDateKey } from '@/lib/domain/schedule/public-calendar';
import { zonedLocalDateTimeToDate } from '@/lib/domain/schedule/recurrence-service';
import { STUDIO_TIME_ZONE } from '@/lib/config/studio';
import { addDays, normalizeEmail } from '@/lib/newsletters/domain';
import { giftDateLabel } from '@/lib/gift-certificates/dates';

export const BIRTHDAY_GIFT_TEMPLATE = 'BIRTHDAY_CLASS_GIFT';
type DB = Prisma.TransactionClient;
type Mail = { approverEmail: string; sender: string; replyTo: string; postalAddress: string; origin: string };

export function birthdayGiftsEnabled(now = new Date()) {
  const startAt = process.env.BIRTHDAY_GIFT_START_AT ?? '';
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(startAt)) return false;
  const start = Date.parse(startAt);
  return process.env.BIRTHDAY_GIFT_ENABLED === 'true' && Number.isFinite(start) && now.getTime() >= start;
}

export function birthdayEmailEnabled(now = new Date()) {
  return birthdayGiftsEnabled(now) && process.env.BIRTHDAY_GIFT_EMAIL_ENABLED === 'true';
}

export function birthdayClassWindow(now: Date) {
  const day = localDateKey(now, STUDIO_TIME_ZONE);
  const atMidnight = (key: string) => zonedLocalDateTimeToDate(key + 'T00:00', STUDIO_TIME_ZONE);
  return { day, validFrom: atMidnight(day), validUntil: atMidnight(addDays(day, 30)) };
}

async function birthdayMember(db: DB, userId: string, now: Date) {
  const user = await db.user.findUnique({ where: { id: userId }, select: {
    id: true, name: true, email: true, role: true, status: true,
    memberProfile: { select: { dateOfBirth: true } },
    notificationPreference: { select: { marketingEmail: true } },
    leadProfile: { select: { consent: true, doNotContact: true } },
    memberships: { where: { ...qualifyingMembershipWhere, currentPeriodStart: { lte: now }, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] }, select: { id: true }, take: 1 },
  } });
  if (!user || user.status !== 'ACTIVE') return null;
  const dob = user.memberProfile?.dateOfBirth;
  if (!dob || dob.toISOString().slice(5, 10) !== localDateKey(now, STUDIO_TIME_ZONE).slice(5)) return null;
  const email = normalizeEmail(user.email);
  // Birthday gifts are account benefits. Delivery restrictions apply only to the email.
  const invalidAddress = email.endsWith('@rhyze.local') || !z.string().email().safeParse(email).success;
  const optedOut = user.notificationPreference?.marketingEmail === false || user.leadProfile?.consent === 'OPTED_OUT' || user.leadProfile?.doNotContact;
  const suppression = !optedOut ? await db.marketingSuppression.findUnique({ where: { email }, select: { email: true } }) : null;
  return { user, email, canEmail: !invalidAddress && !optedOut && !suppression };
}

async function birthdayGrant(db: DB, userId: string, now: Date) {
  const { day, validFrom, validUntil } = birthdayClassWindow(now);
  const id = BIRTHDAY_CLASS_PREFIX + day.slice(0, 4) + ':' + userId;
  const account = await db.creditAccount.findUnique({
    where: { id },
    select: { userId: true, validFrom: true, validUntil: true, sourcePurchaseId: true, isUnlimited: true,
      entries: { where: { type: 'GRANT' }, select: { quantity: true, sourceReturnKey: true } } },
  });
  if (!account) return 'missing';
  // The original grant is what matters, even after the member uses the class.
  return account.userId === userId && !account.isUnlimited && !account.sourcePurchaseId &&
    +account.validFrom === +validFrom && account.validUntil?.getTime() === +validUntil &&
    account.entries.length === 1 && account.entries[0].quantity === 1 && account.entries[0].sourceReturnKey === id
    ? 'verified' : 'conflict';
}

export async function birthdayStillDeliverable(db: DB, snapshot: unknown, now = new Date()) {
  if (!birthdayEmailEnabled(now)) return false;
  const birthday = (snapshot as { birthday?: { userId?: string; day?: string; email?: string } } | null)?.birthday;
  if (!birthday?.userId || birthday.day !== localDateKey(now, STUDIO_TIME_ZONE)) return false;
  const member = await birthdayMember(db, birthday.userId, now);
  return Boolean(member?.canEmail && member.email === birthday.email &&
    await birthdayGrant(db, birthday.userId, now) === 'verified');
}

export async function prepareBirthdayGifts(db: PrismaClient, now: Date, mail?: Mail, onlyUserId?: string) {
  if (!birthdayGiftsEnabled(now)) return { granted: 0, queued: 0, paused: true };
  const { day, validFrom, validUntil } = birthdayClassWindow(now);
  const [year, month, date] = day.split('-').map(Number);
  const people = onlyUserId ? [{ userId: onlyUserId }] : await db.$queryRaw<{ userId: string }[]>`
    SELECT p."userId" FROM "MemberProfile" p JOIN "User" u ON u.id=p."userId"
    WHERE u.status='ACTIVE' AND EXTRACT(MONTH FROM p."dateOfBirth")=${month} AND EXTRACT(DAY FROM p."dateOfBirth")=${date}
    ORDER BY p."userId"`;
  const owner = birthdayEmailEnabled(now) && mail?.approverEmail && mail.sender && mail.replyTo && mail.postalAddress
    ? await db.user.findUnique({ where: { email: normalizeEmail(mail.approverEmail) }, select: { id: true, email: true, role: true, status: true } })
    : null;
  const totals = { granted: 0, queued: 0, paused: false };
  for (const { userId } of people) {
    const result = await db.$transaction(async tx => {
      await lockMembershipEntitlements(tx, userId);
      const member = await birthdayMember(tx, userId, now);
      if (!member) return { granted: 0, queued: 0 };
      const id = BIRTHDAY_CLASS_PREFIX + year + ':' + userId;
      const grant = await birthdayGrant(tx, userId, now);
      const existing = grant === 'verified';
      if (grant === 'conflict') return { granted: 0, queued: 0 };
      if (!existing) {
        await tx.creditAccount.create({ data: {
          id, userId, label: 'Class credit — Birthday gift', validFrom, validUntil,
          entries: { create: { sourceReturnKey: id, quantity: 1, type: 'GRANT', reason: GIFT_REASON_PREFIX + 'Birthday class' } },
        } });
        await tx.auditLog.create({ data: { action: 'birthday.class-granted', entityType: 'User', entityId: userId,
          after: { creditAccountId: id, validFrom: validFrom.toISOString(), validUntil: validUntil.toISOString() } } });
      }
      const campaignId = 'birthday-class-email:' + year + ':' + userId;
      if (!member.canEmail || !owner || !isApprovedOwner(owner) || !mail ||
          await tx.emailCampaign.findUnique({ where: { id: campaignId }, select: { id: true } })) return { granted: Number(!existing), queued: 0 };
      const { subject, previewText, document } = studioCampaignDraft('birthday-class', giftDateLabel(new Date(+validUntil - 1)));
      const snapshot = { subject, previewText, document, schedule: [], sender: mail.sender, replyTo: mail.replyTo,
        postalAddress: mail.postalAddress, targetWeek: '', origin: mail.origin, birthday: { userId, email: member.email, day } };
      await tx.emailCampaign.create({ data: {
        id: campaignId, createdById: owner.id, approvedById: owner.id, approvedAt: new Date(process.env.BIRTHDAY_GIFT_START_AT!),
        approvedVersion: 1, name: 'Birthday class gift', subject, previewText, body: JSON.stringify(document), document,
        segment: 'NEWSLETTER_V1', templateType: BIRTHDAY_GIFT_TEMPLATE, status: 'SENDING', scheduledFor: now,
        recipientCount: 1, sentSnapshot: snapshot, recipients: { create: { userId, email: member.email,
          firstName: member.user.name?.trim().split(/\s+/)[0] || 'Rhyzer', membershipAtSend: member.user.memberships.length ? 'Active member' : 'Rhyze account', nextAttemptAt: now } },
      } });
      return { granted: Number(!existing), queued: 1 };
    });
    totals.granted += result.granted;
    totals.queued += result.queued;
  }
  return totals;
}
