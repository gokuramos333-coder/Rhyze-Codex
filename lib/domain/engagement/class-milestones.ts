import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { isApprovedOwner } from '@/lib/auth/owner-access';
import { birthdayClassWindow } from '@/lib/domain/birthdays/birthday-class';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { GIFT_REASON_PREFIX } from '@/lib/domain/credits/gift-credit';
import { documentSchema, normalizeEmail } from '@/lib/newsletters/domain';
import { giftDateLabel } from '@/lib/gift-certificates/dates';

export const MILESTONE_TEMPLATE = 'CLASS_MILESTONE_GIFT';
export const rewardAddress = 'melissa@rhyzefit.com';
export const rewardSender = 'Rhyze Fitness <' + rewardAddress + '>';
// Start with the approval day in NJ. Older visits count toward the total but
// previously passed thresholds never produce a catch-up campaign.
const start = new Date('2026-12-31T05:00:00Z');
type Crossing = { userId: string; visits: number; endAt: Date };
type Mail = { approverEmail: string; origin: string; postalAddress: string };
type DB = Prisma.TransactionClient;
type Kind = 'CLASS' | 'EVENT';

async function crossings(db: DB, now: Date, member: string | null) {
  return db.$queryRaw<Crossing[]>`
    WITH visits AS (
      SELECT "userId","occurrenceId" FROM "AttendanceRecord" WHERE status IN ('CHECKED_IN','ATTENDED')
      UNION SELECT "userId","occurrenceId" FROM "Booking" WHERE status='ATTENDED'
    ), totals AS (
      SELECT v."userId",o."endAt",row_number() OVER (PARTITION BY v."userId" ORDER BY o."endAt",o.id)::int AS visits
      FROM visits v JOIN "ClassOccurrence" o ON o.id=v."occurrenceId"
      JOIN "ClassTemplate" t ON t.id=o."templateId"
      WHERE (${member}::text IS NULL OR v."userId"=${member})
        AND o."endAt"<=${now} AND o.status<>'CANCELLED' AND NOT t."isEvent"
        AND NOT EXISTS (SELECT 1 FROM "Booking" b WHERE b."userId"=v."userId" AND b."occurrenceId"=o.id
          AND b.status IN ('CANCELLED','NO_SHOW','LATE_CANCELLED'))
        AND NOT EXISTS (SELECT 1 FROM "AttendanceRecord" a WHERE a."userId"=v."userId" AND a."occurrenceId"=o.id
          AND a.status IN ('NO_SHOW','LATE_CANCELLED'))
    )
    SELECT * FROM totals WHERE visits%25=0 AND "endAt">=${start} ORDER BY "userId",visits`;
}

export function milestoneDraft(visits: number, kind: Kind, validUntil: Date) {
  const benefit = kind === 'EVENT' ? 'event' : 'class';
  const subject = 'You did it! Another Rhyze milestone worth celebrating 🎉';
  const previewText =
    'You’ve completed ' +
    visits +
    ' classes. Your complimentary ' +
    benefit +
    ' credit is here!';
  const document = documentSchema.parse({
    version: 1,
    accent: '#f7a928',
    blocks: [
      {
        id: 'greeting',
        type: 'heading',
        text: 'Hi {{first_name}}!',
        fontSize: 28,
      },
      {
        id: 'achievement',
        type: 'text',
        text:
          'You’ve officially completed ' +
          visits +
          ' classes at Rhyze Fitness! 💛\n\nEvery class represents another day you chose to show up for yourself, and we’re so proud of you!',
      },
      {
        id: 'reward',
        type: 'text',
        text:
          'To celebrate your accomplishment, we’ve added one complimentary ' +
          benefit +
          ' credit to your account. Choose a ' +
          benefit +
          ' that takes place by ' +
          giftDateLabel(new Date(+validUntil - 1)) +
          '.',
      },
      {
        id: 'closer',
        type: 'text',
        text: 'Keep showing up, keep pushing yourself, and keep rising. Your next milestone is just 25 classes away!\n\nWith love,\nYour Rhyze Fitness Family',
      },
      {
        id: 'schedule',
        type: 'button',
        text: 'See the schedule',
        url: '/schedule',
      },
    ],
  });
  return { subject, previewText, document };
}

const key = (id: string, n: number) => 'milestone:' + n + ':' + id;
async function recipient(db: DB, userId: string) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      email: true,
      name: true,
      status: true,
      notificationPreference: { select: { marketingEmail: true } },
      leadProfile: { select: { consent: true, doNotContact: true } },
    },
  });
  if (user?.status !== 'ACTIVE') return null;
  const email = normalizeEmail(user.email);
  const canEmail =
    !email.endsWith('@rhyze.local') &&
    z.string().email().safeParse(email).success &&
    user.notificationPreference?.marketingEmail !== false &&
    user.leadProfile?.consent !== 'OPTED_OUT' &&
    !user.leadProfile?.doNotContact &&
    !(await db.marketingSuppression.findUnique({
      where: { email },
      select: { email: true },
    }));
  return {
    email,
    canEmail,
    firstName: user.name?.trim().split(/\s+/)[0] || 'Rhyzer',
  };
}

export async function milestoneDeliverable(
  db: DB,
  data: unknown,
  userId: string | null,
  email: string,
  now: Date,
) {
  const snapshot = z
    .object({
      sender: z.literal(rewardSender),
      replyTo: z.literal(rewardAddress),
      milestone: z.object({
        userId: z.string(),
        visits: z.number().int().positive().multipleOf(25),
        kind: z.enum(['CLASS', 'EVENT']),
      }),
    })
    .safeParse(data);
  if (!snapshot.success || !userId || snapshot.data.milestone.userId !== userId)
    return false;
  const { visits, kind } = snapshot.data.milestone;
  const member = await recipient(db, userId);
  if (!member?.canEmail || member.email !== email) return false;
  const id = key(userId, visits);
  const grant = await db.creditLedgerEntry.findUnique({
    where: { sourceReturnKey: id },
    include: { creditAccount: true },
  });
  const account = grant?.creditAccount;
  return (
    !!account &&
    grant.type === 'GRANT' &&
    grant.quantity === 1 &&
    account.id === 'gift-credit:' + kind + ':' + id &&
    account.userId === userId &&
    !account.isUnlimited &&
    !account.sourcePurchaseId &&
    account.validFrom <= now &&
    !!account.validUntil &&
    now < account.validUntil
  );
}

export async function prepareMilestones(
  db: PrismaClient,
  now: Date,
  mail: Mail,
) {
  const counts = { granted: 0, queued: 0, withheld: 0 };
  const owner = await db.user.findUnique({
    where: { email: normalizeEmail(mail.approverEmail) },
    select: { id: true, email: true, status: true, role: true },
  });
  if (!owner || !isApprovedOwner(owner))
    throw Error('Missing studio rewards approver');
  for (const { userId, visits } of await crossings(db, now, null)) {
    const id = key(userId, visits);
    if (
      await db.creditLedgerEntry.findUnique({
        where: { sourceReturnKey: id },
        select: { id: true },
      })
    )
      continue;
    const result = await db.$transaction(async (tx) => {
      await lockMembershipEntitlements(tx, userId);
      if (
        await tx.creditLedgerEntry.findUnique({
          where: { sourceReturnKey: id },
        })
      )
        return;
      const crossing = (await crossings(tx, now, userId)).find(
        (row) => row.visits === visits,
      );
      if (!crossing) return;
      const member = await recipient(tx, userId);
      if (!member) return;
      const plans = await tx.membership.findMany({
        where: {
          userId,
          status: 'ACTIVE',
          currentPeriodStart: { lte: now },
          OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
          product: {
            OR: [
              { kind: 'VIP' },
              {
                kind: 'LIMITED_MEMBERSHIP',
                slug: { in: ['elevate', 'ritual'] },
              },
            ],
          },
          freezes: {
            none: {
              cancelledAt: null,
              resumedAt: null,
              startAt: { lte: now },
              endAt: { gt: now },
            },
          },
        },
        select: {
          product: { select: { kind: true } },
          activatedAt: true,
          createdAt: true,
          currentPeriodStart: true,
        },
      });
      const active = plans.filter(
        (p) =>
          (p.activatedAt ??
            new Date(Math.min(+p.createdAt, +p.currentPeriodStart))) <=
          crossing.endAt,
      );
      if (!active.length) return;
      const kind: Kind = active.some((p) => p.product.kind === 'VIP')
        ? 'EVENT'
        : 'CLASS';
      const { validUntil } = birthdayClassWindow(now);
      const creditAccountId = 'gift-credit:' + kind + ':' + id;
      await tx.creditAccount.create({
        data: {
          id: creditAccountId,
          userId,
          validFrom: now,
          validUntil,
          label:
            (kind === 'CLASS' ? 'Class' : 'Event') +
            ' credit — ' +
            visits +
            ' classes',
          entries: {
            create: {
              type: 'GRANT',
              quantity: 1,
              sourceReturnKey: id,
              reason: GIFT_REASON_PREFIX + 'Milestone: ' + visits + ' classes',
            },
          },
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: owner.id,
          action: 'milestone.credit-granted',
          entityType: 'User',
          entityId: userId,
          after: {
            visits,
            kind,
            creditAccountId,
            quantity: 1,
            validUntil: validUntil.toISOString(),
            crossedAt: crossing.endAt.toISOString(),
            emailEligible: member.canEmail,
          },
        },
      });
      if (!member.canEmail) return 'withheld';
      if (!mail.postalAddress || !mail.origin)
        throw Error('Missing studio reward delivery settings');
      const draft = milestoneDraft(visits, kind, validUntil);
      await tx.emailCampaign.create({
        data: {
          id: 'reward-' + id.replaceAll(':', '-'),
          createdById: owner.id,
          approvedById: owner.id,
          approvedAt: now,
          approvedVersion: 1,
          name: 'Class milestone gift',
          ...draft,
          body: JSON.stringify(draft.document),
          segment: 'NEWSLETTER_V1',
          templateType: MILESTONE_TEMPLATE,
          status: 'SENDING',
          scheduledFor: now,
          recipientCount: 1,
          sentSnapshot: {
            ...draft,
            sender: rewardSender,
            replyTo: rewardAddress,
            postalAddress: mail.postalAddress,
            origin: mail.origin,
            targetWeek: '',
            schedule: [],
            milestone: { userId, kind, visits },
          },
          recipients: {
            create: {
              userId,
              email: member.email,
              firstName: member.firstName,
              membershipAtSend: 'Active member',
              nextAttemptAt: now,
            },
          },
        },
      });
      return 'queued';
    });
    if (result) {
      counts.granted++;
      counts[result]++;
    }
  }
  return counts;
}
