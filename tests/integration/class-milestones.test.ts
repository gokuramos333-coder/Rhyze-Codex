import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  milestoneDeliverable,
  prepareMilestones,
  rewardSender,
} from '@/lib/domain/engagement/class-milestones';
import {
  giftCreditAllows,
  isSelectableGiftAccount,
} from '@/lib/domain/credits/gift-credit';
import { renderNewsletter } from '@/lib/newsletters/render';
import type { FrozenNewsletter } from '@/lib/newsletters/delivery';
const url = process.env.GIFT_REDEMPTION_TEST_DATABASE_URL;
if (
  url &&
  (!['localhost', '127.0.0.1'].includes(new URL(url).hostname) ||
    new URL(url).pathname !== '/gift_redemption_test')
)
  throw Error('Disposable local database required');
const db = new PrismaClient({
  datasourceUrl: url ?? 'postgresql://localhost/gift_redemption_test',
});
vi.mock('@/lib/db/prisma', () => ({
  get prisma() {
    return db;
  },
}));
const prefix = randomUUID();
const now = new Date('2027-01-04T11:00:00Z');
const mail = {
  approverEmail: 'melissa@rhyzefit.com',
  origin: 'https://example.test',
  postalAddress: 'Test studio',
};
const ids = ['vip', 'elevate', 'ritual', 'cancelled', 'pack', 'old'].map(
  (s) => prefix + s,
);
const occurrenceId = (i: number) => prefix + '-class-' + i;
describe.skipIf(!url)('class milestone gifts in PostgreSQL', () => {
  beforeAll(async () => {
    await db.user.upsert({
      where: { email: mail.approverEmail },
      update: {},
      create: { role: 'OWNER', email: mail.approverEmail },
    });
    const category = await db.classCategory.create({
      data: { name: prefix, slug: prefix },
    });
    for (const isEvent of [false, true]) {
      const template = await db.classTemplate.create({
        data: {
          slug: prefix + isEvent,
          name: 'Fixture',
          categoryId: category.id,
          isEvent,
          durationMinutes: 45,
          defaultCapacity: 20,
          description: 'fixture',
        },
      });
      const numbers = isEvent
        ? [51]
        : Array.from({ length: 55 }, (_, i) => i + 1).filter((i) => i !== 51);
      await db.classOccurrence.createMany({
        data: numbers.map((i) => {
          const endAt = new Date(
            i <= 24
              ? Date.UTC(2026, 10, i)
              : i === 55
                ? Date.UTC(2027, 2, 1)
                : Date.UTC(2027, 0, 1, i),
          );
          return {
            id: occurrenceId(i),
            templateId: template.id,
            endAt,
            startAt: new Date(+endAt - 2700000),
            capacity: 20,
            status: i === 54 ? ('CANCELLED' as const) : ('SCHEDULED' as const),
          };
        }),
      });
    }
    const productIds = [];
    for (const slug of ['vip', 'elevate', 'ritual', 'pack']) {
      const product = await db.product.upsert({
        where: { slug },
        update: {},
        create: {
          slug,
          kind:
            slug === 'vip'
              ? 'VIP'
              : slug === 'pack'
                ? 'CLASS_PACK'
                : 'LIMITED_MEMBERSHIP',
          billingInterval: 'MONTHLY',
          priceCents: 3000,
          eligibleCategoryIds: [],
          name: slug,
          description: 'fixture',
        },
      });
      productIds.push(product.id);
    }
    for (const [i, userId] of ids.entries()) {
      await db.user.create({
        data: {
          id: userId,
          email: userId + '@example.test',
          name: 'Jess Example',
          notificationPreference: { create: { marketingEmail: i !== 2 } },
        },
      });
      await db.membership.create({
        data: {
          userId,
          productId: productIds[[0, 1, 2, 0, 3, 1][i]],
          status: i === 3 ? 'CANCELLED' : 'ACTIVE',
          currentPeriodStart: new Date('2026-12-10T13:00Z'),
          currentPeriodEnd: new Date('2027-01-10T13:00Z'),
        },
      });
      await db.attendanceRecord.createMany({
        data: [
          ...Array.from({ length: 24 }, (_, j) => j + 1),
          51,
          52,
          53,
          54,
          55,
        ].map((n) => ({
          userId,
          occurrenceId: occurrenceId(n),
          status: n === 52 ? ('NO_SHOW' as const) : ('CHECKED_IN' as const),
        })),
      });
      await db.booking.createMany({
        data: [1, 52, 53].map((n) => ({
          userId,
          occurrenceId: occurrenceId(n),
          status: n === 53 ? ('CANCELLED' as const) : ('ATTENDED' as const),
        })),
      });
    }
  });
  afterAll(async () => {
    await db.newsletterRecipient.updateMany({
      where: { userId: { in: ids } },
      data: { status: 'CANCELLED' },
    });
    await db.$disconnect();
  });
  it('excludes duplicate evidence, cancellations, no-shows, unfinished classes and events', async () => {
    expect((await prepareMilestones(db, now, mail)).granted).toBe(0);
  });
  it('serializes simultaneous awards, excludes ineligible plans and honors opt-outs', async () => {
    await db.booking.createMany({
      data: ids.slice(0, 5).map((userId) => ({
        userId,
        occurrenceId: occurrenceId(25),
        status: 'ATTENDED' as const,
      })),
    });
    const results = await Promise.all([
      prepareMilestones(db, now, mail),
      prepareMilestones(db, now, mail),
    ]);
    expect(results.reduce((s, r) => s + r.granted, 0)).toBe(3);
    expect(results.reduce((s, r) => s + r.queued, 0)).toBe(2);
    expect(results.reduce((s, r) => s + r.withheld, 0)).toBe(1);
    for (const [i, userId] of ids.slice(0, 3).entries()) {
      const account = await db.creditAccount.findFirstOrThrow({
        where: { userId },
        include: { entries: true },
      });
      expect(account.entries).toMatchObject([{ quantity: 1, type: 'GRANT' }]);
      expect(isSelectableGiftAccount(account)).toBe(true);
      expect(giftCreditAllows(account, now, now, i === 0)).toBe(true);
      expect(giftCreditAllows(account, now, now, i !== 0)).toBe(false);
      expect(giftCreditAllows(account, now, account.validUntil!, i === 0)).toBe(
        false,
      );
    }
  });
  it('checks the actual grant, sender, recipient and personalized approved copy before delivery', async () => {
    const userId = ids[0];
    const r = await db.newsletterRecipient.findFirstOrThrow({
      where: { userId },
      include: { campaign: true },
    });
    const snapshot = r.campaign.sentSnapshot as unknown as FrozenNewsletter;
    expect(snapshot.sender).toBe('Rhyze Fitness <melissa@rhyzefit.com>');
    expect(snapshot.replyTo).toBe('melissa@rhyzefit.com');
    const rendered = renderNewsletter({
      ...snapshot,
      firstName: r.firstName!,
      unsubscribeUrl: 'https://example.test/unsubscribe',
    });
    expect(rendered.text).toContain('Hi Jess!');
    expect(rendered.text).toContain('25 classes');
    expect(rendered.text).toContain('complimentary event credit');
    expect(await milestoneDeliverable(db, snapshot, userId, r.email, now)).toBe(
      true,
    );
    expect(
      await milestoneDeliverable(
        db,
        { ...snapshot, sender: 'other@example.test' },
        userId,
        r.email,
        now,
      ),
    ).toBe(false);
    expect(
      await milestoneDeliverable(
        db,
        { ...snapshot, replyTo: 'other@example.test' },
        userId,
        r.email,
        now,
      ),
    ).toBe(false);
    expect(
      await milestoneDeliverable(
        db,
        snapshot,
        userId,
        'other@example.test',
        now,
      ),
    ).toBe(false);
    await db.notificationPreference.update({
      where: { userId },
      data: { marketingEmail: false },
    });
    expect(await milestoneDeliverable(db, snapshot, userId, r.email, now)).toBe(
      false,
    );
  });
  it('awards a second time only at 50 and never repeats a threshold after a change of plan', async () => {
    const userId = ids[1];
    await db.booking.createMany({
      data: Array.from({ length: 25 }, (_, i) => ({
        userId,
        occurrenceId: occurrenceId(i + 26),
        status: 'ATTENDED' as const,
      })),
    });
    const vip = await db.membership.findFirstOrThrow({
      where: { userId: ids[0] },
    });
    await db.membership.updateMany({
      where: { userId },
      data: { productId: vip.productId },
    });
    expect(await prepareMilestones(db, now, mail)).toMatchObject({
      granted: 1,
      queued: 1,
    });
    expect(await db.creditAccount.count({ where: { userId } })).toBe(2);
    expect((await prepareMilestones(db, now, mail)).granted).toBe(0);
  });

  it('uses Melissa even when the default sender is different, with no repeat delivery', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    vi.stubEnv('EMAIL_DELIVERY_ENABLED', 'true');
    vi.stubEnv('NEWSLETTER_DELIVERY_ENABLED', 'true');
    vi.stubEnv('NEWSLETTER_CAPTURE', 'false');
    vi.stubEnv('RESEND_API_KEY', 'local-test-only');
    vi.stubEnv('EMAIL_FROM', 'other@example.test');
    const sent: { from: string; reply_to: string; text: string }[] = [];
    vi.stubGlobal('fetch', async (_: string, o: RequestInit) => {
      const body = JSON.parse(String(o.body));
      if (body.to.includes(ids[1] + '@example.test')) sent.push(body);
      return Response.json({ id: randomUUID() });
    });
    try {
      const { runNewsletterBatch } = await import('@/lib/newsletters/delivery');
      await runNewsletterBatch();
      await runNewsletterBatch();
      expect(sent).toHaveLength(2);
      for (const message of sent) {
        expect(message.from).toBe(rewardSender);
        expect(message.reply_to).toBe('melissa@rhyzefit.com');
      }
      expect(
        sent.some((m) => m.text.includes('complimentary event credit')),
      ).toBe(true);
      expect(
        sent.some((m) => m.text.includes('complimentary class credit')),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});
