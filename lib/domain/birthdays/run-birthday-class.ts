import { rewardAddress, rewardSender } from '@/lib/domain/engagement/class-milestones';
import { prisma } from '@/lib/db/prisma';
import { origin, settings } from '@/lib/newsletters/repository';
import { birthdayEmailEnabled, birthdayGiftsEnabled, prepareBirthdayGifts } from './birthday-class';

export async function runBirthdayGifts(onlyUserId?: string, now = new Date()) {
  if (!birthdayGiftsEnabled(now)) return { paused: true, granted: 0, queued: 0 };
  const config = birthdayEmailEnabled(now) ? await settings() : null;
  return prepareBirthdayGifts(prisma, now, config ? {
    sender: rewardSender, approverEmail: process.env.BIRTHDAY_GIFT_APPROVED_BY ?? '',
    replyTo: rewardAddress, postalAddress: config.postalAddress, origin: origin(),
  } : undefined, onlyUserId);
}
