'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db/prisma';
import { requireArea } from '@/lib/auth/session';
import { GiftClaimError, spendGiftStudioCredit } from '@/lib/gift-certificates/redemption';

export async function spendStudioCreditAction(data: FormData) {
  const user = await requireArea('admin');
  const amount = String(data.get('amount') || '');
  const [dollars, fractional = ''] = amount.split('.');
  const cents = /^\d{1,4}(?:\.\d{1,2})?$/.test(amount) ? Number(dollars) * 100 + Number(fractional.padEnd(2, '0')) : 0;
  const input = { actorId: user.id, orderId: String(data.get('orderId') ?? ''), memberId: String(data.get('memberId') ?? ''), cents, receipt: String(data.get('receipt') ?? '') };
  let message = 'Studio credit applied.';
  try {
    await prisma.$transaction(tx => spendGiftStudioCredit(tx, input));
  } catch (error) {
    if (!(error instanceof GiftClaimError)) throw error;
    message = error.message;
  }
  revalidatePath('/member/gift-certificates');
  revalidatePath('/admin/gift-certificates/assist');
  redirect('/admin/gift-certificates/assist?notice=' + encodeURIComponent(message));
}
