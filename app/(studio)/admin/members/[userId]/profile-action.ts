'use server';
import { revalidatePath } from 'next/cache';
import { requireApprovedOwner } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { updateClientProfile } from '@/lib/domain/accounts/admin-profile';

export async function saveClientProfile(
  userId: string,
  version: string,
  form: FormData,
) {
  const actor = await requireApprovedOwner();
  try {
    const message = await updateClientProfile(
      prisma,
      actor.id,
      userId,
      version,
      form,
    );
    if (message) return message;
  } catch {
    return 'Unable to save. Refresh the client profile before trying again.';
  }
  revalidatePath('/admin/members/' + encodeURIComponent(userId));
  revalidatePath('/admin/members');
  revalidatePath('/member/profile');
  return null;
}
