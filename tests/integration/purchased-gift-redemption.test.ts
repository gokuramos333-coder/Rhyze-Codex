import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prepareBirthdayGifts } from '@/lib/domain/birthdays/birthday-class';
import { BIRTHDAY_CLASS_PREFIX } from '@/lib/domain/credits/gift-credit';
import { holdGiftForAdjustment } from '@/lib/gift-certificates/fulfillment';
import { giftCodeHash, issueGiftCredentials } from '@/lib/gift-certificates/secrets';
import { endOfGiftWindow } from '@/lib/gift-certificates/dates';
import { specialEventOffers } from '@/lib/payments/black-friday-new-friend';
vi.mock('server-only', () => ({}));
const actor = vi.hoisted(() => ({ id: '', email: 'gift@example.test', role: 'MEMBER', name: 'Gift Owner' }));
vi.mock('@/lib/auth/session', () => ({ requireArea: async () => actor, requireActiveUser: async () => actor }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw Error(to); } }));
vi.mock('@/lib/db/prisma', async () => {
  const { PrismaClient } = await import('@prisma/client');
  const url = process.env.GIFT_REDEMPTION_TEST_DATABASE_URL;
  if (url && (!['localhost','127.0.0.1'].includes(new URL(url).hostname) || new URL(url).pathname !== '/gift_redemption_test')) throw Error('Use an isolated localhost gift_redemption_test database.');
  return { prisma: new PrismaClient({ datasourceUrl: url ?? 'postgresql://localhost/gift_redemption_test' }) };
});
import { prisma as db } from '@/lib/db/prisma';
import { confirmGiftClaim, previewGiftClaim, spendGiftStudioCredit } from '@/lib/gift-certificates/redemption';
import { markAttendanceAction } from '@/app/(portal)/instructor/classes/[occurrenceId]/roster/actions';
import { bookOccurrenceAction, cancelBookingAction } from '@/app/(portal)/member/bookings/actions';

const prefix = 'certificate-' + randomUUID();
const member = prefix + '-member', other = prefix + '-other', staff = prefix + '-staff';
const now = new Date('2026-12-02T16:00:00Z');
const phone = '+12025550101';
const claim = (code: string, memberId = member) => ({ code, memberId, actorId: memberId });
async function order(code: string, paidAt = now) {
  return db.giftCertificateOrder.create({ data: {
    requestKey: randomUUID(), packageId: 'studio-sampler', amountCents: 12000, classCount: 4, eventCount: 2, months: 2,
    buyerName: 'Buyer', buyerEmail: 'buyer@example.test', buyerPhone: '+12025550102', recipientName: 'Recipient', recipientPhone: phone,
    delivery: 'email', stripePaymentIntentId: 'pi_fixture_' + randomUUID(), paidAt, claimBy: endOfGiftWindow(paidAt, 12), redeemCodeHash: giftCodeHash(code), status: 'PAID',
  } });
}
async function booking(occurrenceId: string, creditAccountId: string, desired: string) {
  const data = new FormData();
  data.set('occurrenceId', occurrenceId);
  data.set('creditAccountId', creditAccountId);
  await expect(bookOccurrenceAction(data)).rejects.toThrow('result=' + desired);
}
async function balance(creditAccountId: string) {
  return (await db.creditLedgerEntry.aggregate({ where: { creditAccountId }, _sum: { quantity: true } }))._sum.quantity;
}

describe.skipIf(!process.env.GIFT_REDEMPTION_TEST_DATABASE_URL)('paid gift claims and member booking', () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    vi.stubEnv('RHYZE_FINANCIAL_DEPLOY_ID', 'a'.repeat(24));
    vi.stubEnv('RHYZE_FINANCIAL_SOURCE_SHA', 'b'.repeat(40));
    // The same migrations and admission trigger as the reviewed special event release.
    await db.$executeRaw`UPDATE "FinancialRelease" SET "enabledDeployId"=${'a'.repeat(24)}, "sourceSha"=${'b'.repeat(40)}, "evidenceHash"=${'c'.repeat(64)}, "activatedBy"='fixture', "activatedAt"=now() WHERE id='rhyze'`;
    const trigger = await db.$queryRaw<{ present: boolean }[]>`SELECT EXISTS(SELECT FROM pg_trigger WHERE tgname='bf_native_event_admission') AS present`;
    expect(trigger[0].present).toBe(true);
    for (const [id, role, number] of [[member,'MEMBER',phone],[other,'MEMBER','+12025550109'],[staff,'OWNER','+12025550108']] as const) {
      await db.user.create({ data: { id, role, email: id + '@example.test', name: id, memberProfile: { create: { phone: number } } } });
    }
    actor.id = member;
    const waiver = await db.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true } }) ??
      await db.waiverVersion.create({ data: { version: 700009, title: 'Test waiver', body: 'Fixture', effectiveAt: now, isActive: true, requiresSign: true } });
    await db.waiverAcceptance.create({ data: { userId: member, waiverVersionId: waiver.id, signedDate: now, mediaConsent: false } });
  });
  afterAll(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); await db.$disconnect(); });

  it('requires recipient contact or staff verification, grants once under concurrent claims, preserves the paid anniversary', async () => {
    const { code } = issueGiftCredentials();
    const gift = await order(code, new Date('2025-12-02T17:20:00Z'));
    const anniversary = gift.claimBy!;
    await expect(db.$transaction(tx => previewGiftClaim(tx, claim(code, other), anniversary))).rejects.toThrow('cell number');
    const input = claim(code);
    const preview = await db.$transaction(tx => previewGiftClaim(tx, input, anniversary));
    expect(preview.endLabel).toBe('February 2, 2027');
    const staffInput = { ...claim(code, other), actorId: staff, staffVerification: 'Buyer confirmed recipient account' };
    const staffPreview = await db.$transaction(tx => previewGiftClaim(tx, staffInput, anniversary));
    const results = await Promise.allSettled([
      db.$transaction(tx => confirmGiftClaim(tx, input, preview.confirmation, anniversary)),
      db.$transaction(tx => confirmGiftClaim(tx, staffInput, staffPreview.confirmation, anniversary)),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = (await db.giftCertificateOrder.findUniqueOrThrow({ where: { id: gift.id } })).claimedById!;
    const validInput = winner === member ? input : staffInput;
    await db.$transaction(tx => confirmGiftClaim(tx, validInput, winner === member ? preview.confirmation : staffPreview.confirmation, anniversary));
    expect(await db.auditLog.count({ where: { entityId: gift.id, action: 'gift-certificate.claim' } })).toBe(1);
    expect(await balance('gift-credit:CLASS:sold:' + gift.id)).toBe(4);
    expect(await balance('gift-credit:EVENT:sold:' + gift.id)).toBe(2);
  });

  it('retains full purchase value after the anniversary, handles staff assistance and idempotent receipt debits', async () => {
    const { code } = issueGiftCredentials();
    const gift = await order(code, new Date('2025-10-31T18:00Z'));
    const input = { ...claim(code, other), actorId: staff, staffVerification: 'Called buyer on the paid order' };
    const preview = await db.$transaction(tx => previewGiftClaim(tx, input, now));
    expect(preview.endLabel).toBeNull();
    await db.$transaction(tx => confirmGiftClaim(tx, input, preview.confirmation, now));
    const spend = { actorId: staff, memberId: other, orderId: gift.id, cents: 4500, receipt: 'STUDIO-123' };
    await Promise.all([spend,spend].map(item => db.$transaction(tx => spendGiftStudioCredit(tx, item))));
    await expect(db.$transaction(tx => spendGiftStudioCredit(tx, { ...spend, receipt: 'STUDIO-124', cents: 7501 }))).rejects.toThrow('exceeds');
    expect((await db.giftCertificateOrder.findUniqueOrThrow({ where: { id: gift.id } })).studioCreditCents).toBe(7500);
    expect(await db.auditLog.count({ where: { entityId: gift.id, action: 'gift-certificate.spend' } })).toBe(1);
    await db.$transaction(tx => holdGiftForAdjustment(tx, gift.stripePaymentIntentId!));
    await expect(db.$transaction(tx => spendGiftStudioCredit(tx, { ...spend, receipt: 'STUDIO-125' }))).rejects.toThrow('no available');
  });

  it('uses the chosen gift or existing balance for classes, ordinary events and special admissions; returns the original unit', async () => {
    const { code } = issueGiftCredentials();
    const gift = await order(code);
    const args = claim(code);
    const preview = await db.$transaction(tx => previewGiftClaim(tx, args, now));
    await db.$transaction(tx => confirmGiftClaim(tx, args, preview.confirmation, now));
    const classes = 'gift-credit:CLASS:sold:' + gift.id;
    const events = 'gift-credit:EVENT:sold:' + gift.id;
    const product = await db.product.create({ data: { name: 'Elevate', slug: prefix, description: 'Fixture', priceCents: 9200, billingInterval: 'MONTHLY',
      kind: 'LIMITED_MEMBERSHIP', includedCredits: 5, eligibleCategoryIds: [] } });
    const purchase = await db.purchase.create({ data: { userId: member, productId: product.id, amountCents: 9200, status: 'PAID', paidAt: now } });
    const monthly = await db.membership.create({ data: { userId: member, productId: product.id, purchaseId: purchase.id, status: 'ACTIVE',
      stripeSubscriptionId: 'fixture-' + prefix, currentPeriodStart: now, currentPeriodEnd: new Date('2027-01-02T16:00Z') } });
    const monthlyCredit = await db.creditAccount.create({ data: { userId: member, sourcePurchaseId: purchase.id, label: 'Monthly classes', validFrom: now,
      validUntil: monthly.currentPeriodEnd, entries: { create: { type: 'GRANT', quantity: 5 } } } });
    const category = await db.classCategory.create({ data: { name: prefix, slug: prefix } });
    const offer = specialEventOffers[2];
    const base = { categoryId: category.id, description: 'Fixture', durationMinutes: 60, defaultCapacity: 200, tags: [], equipment: [] };
    const plain = await db.classTemplate.create({ data: { ...base, name: 'Class', slug: prefix+'-class' } });
    const event = await db.classTemplate.create({ data: { ...base, name: 'Studio event', slug: prefix+'-event', isEvent: true } });
    const special = await db.classTemplate.upsert({ where: { id: offer.templateId }, update: {}, create: { ...base, id: offer.templateId, slug: offer.slug, name: 'Special event', isEvent: true, dropInPriceCents: offer.singlePriceCents } });
    const add = (id: string, templateId: string, start: string, end: string, priceCents?: number) => db.classOccurrence.upsert({ where: { id }, update: {}, create: { id, templateId, startAt: new Date(start), endAt: new Date(end), capacity: 200, priceCents } });
    const ordinary = await add(prefix+'ordinary', event.id, '2026-12-09T16:00Z','2026-12-09T17:00Z', 7500);
    const class1 = await add(prefix+'class1', plain.id, '2026-12-06T16:00Z','2026-12-06T17:00Z');
    const class2 = await add(prefix+'class2', plain.id, '2026-12-07T16:00Z','2026-12-07T17:00Z');
    const hybridTemplate = await db.classTemplate.upsert({ where: { slug: 'soul-line-dancing-rachel' }, update: {}, create: { ...base, slug: 'soul-line-dancing-rachel', name: 'Member class event' } });
    const hybrid = await add(prefix+'hybrid', hybridTemplate.id, '2026-12-10T16:00Z','2026-12-10T17:00Z');
    const premium = await add(offer.occurrenceId, special.id, offer.startAt, offer.endAt, offer.singlePriceCents);
    await booking(class1.id, events, 'access');
    await booking(ordinary.id, classes, 'access');
    await booking(class1.id, monthlyCredit.id, 'confirmed');
    await booking(class2.id, classes, 'confirmed');
    await booking(ordinary.id, events, 'confirmed');
    await booking(premium.id, events, 'confirmed');
    expect(await balance(classes)).toBe(3);
    expect(await balance(events)).toBe(0);
    expect(await balance(monthlyCredit.id)).toBe(4);
    const booked = await db.booking.findUniqueOrThrow({ where: { occurrenceId_userId: { occurrenceId: premium.id, userId: member } } });
    expect(booked.policySnapshot).toMatchObject({ creditAccountId: events, accessType: 'STANDARD' });
    const form = new FormData(); form.set('bookingId', booked.id);
    await expect(cancelBookingAction(form)).rejects.toThrow('cancelled-credit');
    expect(await balance(events)).toBe(1);
    await booking(hybrid.id, events, 'confirmed');
    expect(await balance(events)).toBe(0);
    expect(await db.membership.findUniqueOrThrow({ where: { id: monthly.id } })).toEqual(monthly);
    expect(await db.paymentRecord.count({ where: { userId: member } })).toBe(0);
    await db.$transaction(tx => holdGiftForAdjustment(tx, gift.stripePaymentIntentId!));
    const afterRefund = await add(prefix+'refund', plain.id, '2026-12-08T16:00Z','2026-12-08T17:00Z');
    await booking(afterRefund.id, classes, 'access');
    await booking(afterRefund.id, monthlyCredit.id, 'confirmed');
    actor.id = staff; actor.role = 'OWNER';
    for (const occurrenceId of [class2.id, ordinary.id, hybrid.id]) {
      const reserved = await db.booking.findUniqueOrThrow({ where: { occurrenceId_userId: { occurrenceId, userId: member } } });
      const checkIn = new FormData();
      checkIn.set('occurrenceId', occurrenceId); checkIn.set('bookingId', reserved.id); checkIn.set('status','CHECKED_IN');
      await expect(markAttendanceAction(checkIn)).rejects.toThrow('payment requires studio review');
      expect(await db.attendanceRecord.count({ where: { bookingId: reserved.id } })).toBe(0);
      expect((await db.booking.findUniqueOrThrow({ where: { id: reserved.id } })).status).toBe('CONFIRMED');
    }
    actor.id = member; actor.role = 'MEMBER';
    expect(await balance(classes)).toBe(3);
    expect(await db.membership.findUniqueOrThrow({ where: { id: monthly.id } })).toEqual(monthly);
  });
  it('honors the last birthday class date at booking and when the studio subsequently moves the class', async () => {
    vi.stubEnv('BIRTHDAY_GIFT_ENABLED', 'true');
    vi.stubEnv('BIRTHDAY_GIFT_START_AT', '2026-12-01T00:00:00Z');
    await db.memberProfile.update({ where: { userId: member }, data: { birthdayGiftOptInAt: now, dateOfBirth: new Date('2000-12-02T12:00Z') } });
    expect(await prepareBirthdayGifts(db, now, undefined, member)).toMatchObject({ granted: 1, queued: 0 });
    const creditId = BIRTHDAY_CLASS_PREFIX + '2026:' + member;
    const category = await db.classCategory.create({ data: { name: prefix+'birthday', slug: prefix+'birthday' } });
    const template = await db.classTemplate.create({ data: { categoryId: category.id, name: 'Birthday class', description: 'Fixture', slug: prefix+'birthday', durationMinutes: 50, defaultCapacity: 8, tags: [], equipment: [] } });
    const last = await db.classOccurrence.create({ data: { templateId: template.id, startAt: new Date('2026-12-31T16:00Z'), endAt: new Date('2026-12-31T17:00Z'), capacity: 8 } });
    await booking(last.id, creditId, 'confirmed');
    await db.classOccurrence.update({ where: {id:last.id}, data: { startAt: new Date('2027-01-01T16:00Z'), endAt: new Date('2027-01-01T17:00Z') } });
    const booked = await db.booking.findUniqueOrThrow({ where: { occurrenceId_userId: { occurrenceId: last.id, userId: member } } });
    actor.id = staff; actor.role = 'OWNER';
    const checkIn = new FormData(); checkIn.set('occurrenceId', last.id); checkIn.set('bookingId', booked.id); checkIn.set('status','CHECKED_IN');
    await expect(markAttendanceAction(checkIn)).rejects.toThrow('outside the gift');
    expect(await db.attendanceRecord.count({ where: { bookingId: booked.id } })).toBe(0);
  });
});
