'use server';

import { redirect } from 'next/navigation';
import { requireActiveUser } from '@/lib/auth/session';
import { runBirthdayGifts } from '@/lib/domain/birthdays/run-birthday-class';
import { prisma } from '@/lib/db/prisma';
import { birthdayDateFromMonthDay } from '@/lib/domain/birthdays/birthday-reminders';

export async function enrollBirthday(form: FormData) {
  const user = await requireActiveUser();
  let dateOfBirth: Date;
  try {
    dateOfBirth = birthdayDateFromMonthDay(Number(form.get('birthdayMonth')), Number(form.get('birthdayDay')));
  } catch {
    redirect('/birthday?error=date');
  }
  await prisma.memberProfile.upsert({
    where: { userId: user.id },
    create: { userId: user.id, dateOfBirth, birthdayGiftOptInAt: new Date() },
    update: { dateOfBirth, birthdayGiftOptInAt: new Date() },
  });
  await runBirthdayGifts(user.id);
  redirect('/birthday?saved=1');
}
