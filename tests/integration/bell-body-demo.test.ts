import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env.VIP_TEST_DATABASE_URL;
if (url && (!['localhost', '127.0.0.1'].includes(new URL(url).hostname) || new URL(url).pathname !== '/identity_migration')) throw Error('Waitlist tests require disposable local identity_migration');
const state = vi.hoisted(() => ({ actor: { id: '', email: 'synthetic@example.test', name: 'Synthetic' } }));
vi.mock('@/lib/db/prisma', async () => { const { PrismaClient } = await import('@prisma/client'); return { prisma: new PrismaClient({ datasourceUrl: process.env.VIP_TEST_DATABASE_URL }) }; });
vi.mock('@/lib/auth/session', () => ({ requireArea: async () => ({ ...state.actor }) }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', () => ({ redirect: (url: string) => { throw Error(url); } }));
// Any accidental financial operation must fail this read/write-isolated test.
vi.mock('@/lib/payments/attendance-fee', () => ({ chargeAttendanceFee: () => { throw Error('Unexpected charge'); }, refundAttendanceFee: () => { throw Error('Unexpected refund'); } }));
import { classTicketOffer } from '@/lib/payments/class-ticket-checkout';
import { isBellBodyDemo, bellBodyDemoIds } from '@/lib/domain/schedule/bell-body-demo';
import { occurrenceTitle } from '@/lib/domain/schedule/occurrence-management';
import { bookOccurrenceAction } from '@/app/(portal)/member/bookings/actions';
import { prisma as db } from '@/lib/db/prisma';

describe.skipIf(!url)('January Bell Body bookings in PostgreSQL', () => {
  const prefix = `waitlist-${randomUUID()}`;
  let templateId: string;
  let categoryId: string;
  let userIds: string[];
  let waiverId: string;
  beforeAll(async () => {
    const category = await db.classCategory.create({ data: { name: prefix, slug: prefix } }); categoryId = category.id;
    const template = await db.classTemplate.create({ data: { id: 'cmrykl6le0004w9219yjmyjig', name: 'Synthetic demo', slug: prefix, categoryId, description: 'Synthetic', durationMinutes: 50, defaultCapacity: 1, isEvent: false } }); templateId = template.id;
    userIds = [];
    for (let i=0;i<3;i++) { const u = await db.user.create({ data: { ...(i===2 ? {id:'cmsd9ulbd0000k0096sb35oow'} : {}), email: `${prefix}-${i}@example.test` } }); userIds.push(u.id); }
    state.actor.id = userIds[0];
    const waiver = await db.waiverVersion.create({ data: { version: 99999999, title: prefix, body: 'Synthetic', effectiveAt: new Date(), isActive: true } }); waiverId = waiver.id;
    for (const userId of userIds) await db.waiverAcceptance.create({ data: { waiverVersionId: waiverId, userId, signedDate: new Date() } });
  });
  afterAll(async () => {
    const occurrences = await db.classOccurrence.findMany({ where: { templateId }, select: { id: true } });
    const ids = occurrences.map(o=>o.id);
    await db.emailMessage.deleteMany({ where: { userId: { in: userIds } } });
    await db.inAppNotification.deleteMany({ where: { link: { in: ids.map(id=>`/admin/schedule/${id}/roster`) } } });
    await db.waitlistEntry.deleteMany({ where: { occurrenceId: { in: ids } } });
    await db.booking.deleteMany({ where: { occurrenceId: { in: ids } } });
    await db.creditLedgerEntry.deleteMany({where:{creditAccount:{userId:{in:userIds}}}});
    await db.creditAccount.deleteMany({where:{userId:{in:userIds}}});
    await db.classOccurrence.deleteMany({ where: { templateId } });
    await db.classTemplate.delete({ where: { id: templateId } }); await db.classCategory.delete({ where: { id: categoryId } });
    await db.waiverAcceptance.deleteMany({ where: { waiverVersionId: waiverId } });
    await db.waiverVersion.delete({ where: { id: waiverId } });
    await db.user.deleteMany({ where: { id: { in: userIds } } }); await db.$disconnect();
  });

  it('books both dates for free with or without existing credits and rejects a paid class with no access', async () => {
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2027-01-02T15:00:00Z'));
    try {
      const account = await db.creditAccount.create({data:{userId:userIds[1],label:'Class credit',validFrom:new Date('2026-12-01'),entries:{create:{type:'GRANT',quantity:1,reason:'Fixture'}}}});
      for (const [index,id] of [...bellBodyDemoIds, prefix, prefix+'free'].entries()) {
        const startAt = new Date(['2027-01-04T22:10Z','2027-01-05T14:00Z','2027-01-12T14:00Z','2027-01-14T14:00Z'][index]);
        const o=await db.classOccurrence.create({data:{id,templateId,instructorId:userIds[2],startAt,endAt:new Date(+startAt+3000000),capacity:3,priceCents:index===2?2500:0},include:{template:true}});
        expect(isBellBodyDemo(o)).toBe(index<2);
        expect(isBellBodyDemo({...o,startAt:new Date(+startAt+60000)})).toBe(false);
        expect(isBellBodyDemo({...o,instructorId:userIds[0]})).toBe(false);
        if(index!==2) await expect(classTicketOffer(db,id)).rejects.toMatchObject({code:'unavailable'});
        if (index<2) expect(occurrenceTitle(o)).toBe('Bell Body with Kenzie');
        for(const userId of userIds.slice(0,index!==2?2:1)){
          state.actor.id=userId;
          const f=new FormData(); f.set('occurrenceId',id);
          if(userId===userIds[1]) f.set('creditAccountId',account.id);
          await expect(bookOccurrenceAction(f)).rejects.toThrow('/member/bookings?result='+(index!==2?'confirmed':'access'));
          const booking=await db.booking.findUnique({where:{occurrenceId_userId:{occurrenceId:id,userId}}});
          if(index!==2) expect(booking?.policySnapshot).toMatchObject({creditAccountId:null,accessType:'COMPLIMENTARY',complimentaryClass:true,bellBodyDemo:index<2});
          else expect(booking).toBeNull();
        }
      }
      expect(await db.creditLedgerEntry.count({where:{creditAccountId:account.id}})).toBe(1);
      expect(await db.purchase.count({where:{userId:{in:userIds}}})).toBe(0);
    } finally { vi.useRealTimers() }
  });
});
