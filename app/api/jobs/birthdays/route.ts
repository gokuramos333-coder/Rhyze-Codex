import { prepareMilestones } from '@/lib/domain/engagement/class-milestones';
import { origin, settings } from '@/lib/newsletters/repository';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { buildBirthdayReminderPlans } from '@/lib/domain/birthdays/birthday-reminders';
import { runBirthdayGifts } from '@/lib/domain/birthdays/run-birthday-class';
import { queueEmail } from '@/lib/notifications/email-queue';

export async function POST(request: Request) {
  if (
    !process.env.JOB_SECRET ||
    request.headers.get('authorization') !== `Bearer ${process.env.JOB_SECRET}`
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const people = await prisma.user.findMany({
    where: {
      status: 'ACTIVE',
      role: { in: ['MEMBER', 'INSTRUCTOR'] },
      memberProfile: { dateOfBirth: { not: null } },
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      memberProfile: { select: { dateOfBirth: true } },
    },
  });
  const plans = buildBirthdayReminderPlans(
    new Date(),
    people.flatMap((person) => person.memberProfile?.dateOfBirth
      ? [{
          id: person.id,
          name: person.name,
          email: person.email,
          role: person.role,
          dateOfBirth: person.memberProfile.dateOfBirth,
        }]
      : []),
  );

  await Promise.all(plans.map((plan) => queueEmail(prisma, plan)));

  const gifts = await runBirthdayGifts();
  const milestones = await prepareMilestones(prisma, new Date(), {
    approverEmail: process.env.BIRTHDAY_GIFT_APPROVED_BY ?? '',
    origin: origin(),
    postalAddress: (await settings()).postalAddress,
  });
  return NextResponse.json({
    milestones,
    birthdayGifts: gifts,
    peopleChecked: people.length,
    emailsQueued: plans.length,
    monthlyEmails: plans.filter((plan) => plan.kind === 'MONTHLY').length,
    weekAheadEmails: plans.filter((plan) => plan.kind === 'WEEK_AHEAD').length,
  });
}
