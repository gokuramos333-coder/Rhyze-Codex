import type { PrismaClient } from '@prisma/client';
import { isApprovedOwner } from '@/lib/auth/owner-access';
import { parseProfilePatch } from '@/lib/validation/profile';

export async function updateClientProfile(
  db: PrismaClient,
  actorId: string,
  userId: string,
  version: string,
  form: FormData,
) {
  return db.$transaction(async (tx) => {
    for (const id of [actorId, userId].sort()) {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
    }
    const actor = await tx.user.findUnique({
      where: { id: actorId },
      select: { role: true, status: true, email: true },
    });
    const member = await tx.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        status: true,
        archivedAt: true,
        memberProfile: true,
      },
    });
    if (
      !actor ||
      !isApprovedOwner(actor) ||
      member?.role !== 'MEMBER' ||
      member.archivedAt ||
      !['ACTIVE', 'INVITED'].includes(member.status)
    )
      throw new Error('forbidden');
    const profile = member.memberProfile;
    const stale =
      'This profile changed. Refresh the page and review the latest details.';
    if ((profile?.updatedAt.toISOString() ?? 'new') !== version) return stale;
    // A missing birthday must not prevent editing a different field.
    if (
      !form.get('birthdayMonth') &&
      !form.get('birthdayDay') &&
      !profile?.dateOfBirth
    ) {
      form.delete('birthdayMonth');
      form.delete('birthdayDay');
    }
    let patch;
    try {
      patch = parseProfilePatch(form, profile);
      if (patch.dateOfBirth && profile?.dateOfBirth) {
        const month = patch.dateOfBirth.getUTCMonth();
        patch.dateOfBirth.setUTCFullYear(profile.dateOfBirth.getUTCFullYear());
        if (patch.dateOfBirth.getUTCMonth() !== month) return 'Check the birthday before saving.';
      }
    } catch {
      return 'Check the birthday and phone numbers (7–15 digits). Enter both emergency contact fields or leave both blank.';
    }
    const fields = Object.keys(patch);
    if (!fields.length) return 'No changes to save.';
    if (profile) {
      const result = await tx.memberProfile.updateMany({
        where: { userId, updatedAt: profile.updatedAt },
        data: patch,
      });
      if (result.count !== 1) return stale;
    } else {
      await tx.memberProfile.create({ data: { userId, ...patch } });
    }
    await tx.auditLog.create({
      data: {
        actorId,
        action: 'admin.member.profile.updated',
        entityType: 'MemberProfile',
        entityId: userId,
        after: { fields },
      },
    });
    return null;
  });
}
