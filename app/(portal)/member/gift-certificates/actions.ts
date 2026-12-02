'use server';
import { revalidatePath } from 'next/cache';
import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { confirmGiftClaim, GiftClaimError, previewGiftClaim } from '@/lib/gift-certificates/redemption';

type ClaimState = { error?: string; done?: boolean; preview?: Awaited<ReturnType<typeof previewGiftClaim>> };
async function submit(staff: boolean, data: FormData): Promise<ClaimState> {
  const user = await requireArea(staff ? 'admin' : 'member');
  const recipient = staff ? await prisma.user.findUnique({ where: { email: String(data.get('email') ?? '').trim().toLowerCase() }, select: { id: true } }) : user;
  if (!recipient) return { error: 'Check the recipient’s Rhyze account email.' };
  const input = { code: String(data.get('code') ?? ''), memberId: recipient.id, actorId: user.id,
    ...(staff ? { staffVerification: String(data.get('verification') ?? '') } : {}) };
  try {
    if (data.get('confirm') !== 'yes') return { preview: await prisma.$transaction(tx => previewGiftClaim(tx, input)) };
    await prisma.$transaction(tx => confirmGiftClaim(tx, input, String(data.get('confirmation') ?? '')));
    revalidatePath('/member/gift-certificates');
    revalidatePath('/member/membership');
    revalidatePath('/admin/gift-certificates/assist');
    return { done: true };
  } catch (error) {
    if (error instanceof GiftClaimError) return { error: error.message };
    throw error;
  }
}

export async function memberGiftClaim(_state: ClaimState, data: FormData) {
  return submit(false, data);
}
export async function staffGiftClaim(_state: ClaimState, data: FormData) {
  return submit(true, data);
}
