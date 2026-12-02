'use server';

import { revalidatePath } from 'next/cache';
import { requireApprovedOwner } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';

export async function markGiftMailed(form: FormData) {
  const actor = await requireApprovedOwner();
  const id = form.get('orderId');
  if (typeof id !== 'string' || !id) throw new Error('Choose a mail order.');
  await prisma.$transaction(async tx => {
    const updated = await tx.giftCertificateOrder.updateMany({
      where: { id, status: 'PAID', delivery: { in: ['buyer', 'recipient'] }, mailedAt: null },
      data: { mailedAt: new Date(), mailedById: actor.id },
    });
    if (updated.count) await tx.auditLog.create({
      data: { actorId: actor.id, action: 'GIFT_CERTIFICATE_MAILED', entityType: 'GiftCertificateOrder', entityId: id },
    });
  });
  revalidatePath('/admin/gift-certificates');
}
