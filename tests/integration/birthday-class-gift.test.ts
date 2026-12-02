import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { birthdayClassWindow, birthdayStillDeliverable, prepareBirthdayGifts } from '@/lib/domain/birthdays/birthday-class';
import { BIRTHDAY_CLASS_PREFIX, giftCreditAllows } from '@/lib/domain/credits/gift-credit';
import { studioCampaignDraft } from '@/lib/domain/engagement/campaign-previews';

const url = process.env.GIFT_REDEMPTION_TEST_DATABASE_URL;
if (url && (!['localhost','127.0.0.1'].includes(new URL(url).hostname) || new URL(url).pathname !== '/gift_redemption_test')) throw Error('Local disposable test database required.');
const db = new PrismaClient({ datasourceUrl: url ?? 'postgresql://localhost/gift_redemption_test' });
const prefix = 'birthday-' + randomUUID();
const day = new Date('2028-02-29T15:00Z');
const mail = { approverEmail: 'melissa@rhyzefit.com', sender: 'studio@example.test', replyTo: 'hello@example.test', postalAddress: 'Studio address', origin: 'https://example.test' };
const member = prefix+'member', optedOut = prefix+'out', subscriber = prefix+'subscriber', unrelatedInstructor = prefix+'instructor', freeAccount = prefix+'free', birthdayOnly = prefix+'opted', payingMember = prefix+'plan';
const enable = () => {
  vi.stubEnv('BIRTHDAY_GIFT_ENABLED', 'true');
  vi.stubEnv('BIRTHDAY_GIFT_START_AT', '2028-01-01T00:00:00Z');
  vi.stubEnv('BIRTHDAY_GIFT_EMAIL_ENABLED', 'true');
};
describe.skipIf(!url)('annual birthday gifts on native PostgreSQL', () => {
  beforeAll(async () => {
    await db.user.upsert({ where: { email: mail.approverEmail }, update: {}, create: { role: 'OWNER', email: mail.approverEmail } });
    for (const [id, role, marketing] of [[member,'MEMBER',true],[optedOut,'MEMBER',false],[subscriber,'INSTRUCTOR',true],[unrelatedInstructor,'INSTRUCTOR',true],[freeAccount,'MEMBER',true],[birthdayOnly,'MEMBER',true],[payingMember,'MEMBER',true]] as const) {
      await db.user.create({ data: { id, role, name: 'Ana Example', email: id+'@example.test', memberProfile: { create: { dateOfBirth: new Date('2000-02-29T12:00Z'), ...(id === birthdayOnly ? { birthdayGiftOptInAt: day } : {}) } }, notificationPreference: { create: { marketingEmail: marketing } } } });
      if (![unrelatedInstructor,freeAccount,birthdayOnly,payingMember].includes(id)) await db.newsletterLead.create({ data: { email: id+'@example.test' } });
    }
    const product = await db.product.create({ data: { name: 'Monthly birthday fixture', slug: prefix, description: 'Fixture', priceCents: 9200, billingInterval: 'MONTHLY', kind: 'LIMITED_MEMBERSHIP', eligibleCategoryIds: [] } });
    await db.membership.create({ data: { userId: payingMember, productId: product.id, status: 'ACTIVE', currentPeriodStart: new Date('2028-02-01T05:00Z'), currentPeriodEnd: new Date('2028-03-01T05:00Z') } });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await db.$disconnect(); });
  it('stays disabled without a valid start, excludes other dates and awards no substitute leap-day birthday', async () => {
    vi.stubEnv('BIRTHDAY_GIFT_ENABLED', 'false');
    expect(await prepareBirthdayGifts(db,day,mail,member)).toMatchObject({ paused: true, granted: 0, queued: 0 });
    enable();
    expect(await prepareBirthdayGifts(db,new Date('2028-03-01T15:00Z'),mail,member)).toMatchObject({ granted: 0 });
    expect(await prepareBirthdayGifts(db,new Date('2029-02-28T15:00Z'),mail,member)).toMatchObject({ granted: 0 });
    expect(await prepareBirthdayGifts(db,day,mail,unrelatedInstructor)).toMatchObject({ granted: 0 });
    expect(await prepareBirthdayGifts(db,day,mail,payingMember)).toMatchObject({ granted: 1, queued: 0 });
    expect(await prepareBirthdayGifts(db,day,mail,freeAccount)).toMatchObject({ granted: 0, queued: 0 });
    expect(await prepareBirthdayGifts(db,day,mail,birthdayOnly)).toMatchObject({ granted: 1, queued: 1 });
    expect(await db.newsletterLead.findUnique({ where: { email: birthdayOnly+'@example.test' } })).toBeNull();
  });
  it('grants once per account and year even on retries/date edits; suppresses only marketing and honors actual studio dates', async () => {
    enable();
    const runs = await Promise.all([1,2,3].map(() => prepareBirthdayGifts(db, day, mail, member)));
    expect(runs.reduce((n,r)=>n+r.granted,0)).toBe(1);
    expect(runs.reduce((n,r)=>n+r.queued,0)).toBe(1);
    expect(await prepareBirthdayGifts(db, day, mail, optedOut)).toMatchObject({ granted: 1, queued: 0 });
    expect(await prepareBirthdayGifts(db, day, mail, subscriber)).toMatchObject({ granted: 1, queued: 1 });
    const account = await db.creditAccount.findUniqueOrThrow({ where: { id: BIRTHDAY_CLASS_PREFIX+'2028:'+member }, include: { entries: true } });
    expect(account.entries.map(e=>e.quantity)).toEqual([1]);
    expect(account.validUntil?.toISOString()).toBe('2028-03-30T04:00:00.000Z');
    expect(giftCreditAllows(account, day, new Date('2028-03-30T03:59Z'), false)).toBe(true);
    expect(giftCreditAllows(account, day, account.validUntil!, false)).toBe(false);
    expect(giftCreditAllows(account, day, day, true)).toBe(false);
    const campaign = await db.emailCampaign.findUniqueOrThrow({ where: { id: 'birthday-class-email:2028:'+member } });
    expect(campaign.document).toEqual(studioCampaignDraft('birthday-class', 'March 29, 2028').document);
    expect(await birthdayStillDeliverable(db,campaign.sentSnapshot,day)).toBe(true);
    expect(await birthdayStillDeliverable(db,campaign.sentSnapshot,new Date('2028-03-01T05:00Z'))).toBe(false);
    await db.notificationPreference.update({ where: { userId: member }, data: { marketingEmail: false } });
    expect(await birthdayStillDeliverable(db,campaign.sentSnapshot,day)).toBe(false);
    await db.memberProfile.update({ where: { userId: member }, data: { dateOfBirth: new Date('2000-03-01T12:00Z') } });
    expect(await prepareBirthdayGifts(db,new Date('2028-03-01T16:00Z'),mail,member)).toMatchObject({ granted: 0, queued: 0 });
    expect(birthdayClassWindow(new Date('2028-03-01T02:00Z')).day).toBe('2028-02-29');
  });
});
