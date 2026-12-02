import type { Prisma } from '@prisma/client';
import { normalizeFriendPhone, normalizedFriendName } from '@/lib/payments/black-friday-new-friend';

type GuestVisit = { occurrenceId: string; guestCheckedInAt: Date };

export async function eventGuestCheckIns(tx: Prisma.TransactionClient, userIds: string[]): Promise<GuestVisit[]> {
  // The ticket and the later guest check-in column are supplied by separate SQL migrations.
  const [schema] = await tx.$queryRaw<{ available: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass('"BlackFridayTicket"') AND attname = 'guestCheckedInAt'
        AND NOT attisdropped) AS available`;
  if (!schema.available) return [];

  const profiles = await tx.user.findMany({
    where: { id: { in: userIds } },
    select: { name: true, memberProfile: { select: { phone: true } } },
  });
  const contacts = profiles.flatMap(profile => {
    const phone = normalizeFriendPhone(profile.memberProfile?.phone);
    return profile.name && phone ? [{ name: normalizedFriendName(profile.name), phone }] : [];
  });
  const phones = contacts.map(contact => contact.phone);
  // Linking a guest transfers this timestamp to the roster. A later roster correction supersedes it.
  const tickets = await tx.$queryRaw<(GuestVisit & { guestUserId: string | null; guestName: string; guestPhone: string })[]>`
    SELECT "guestUserId", "guestName", "guestPhone", "occurrenceId", "guestCheckedInAt" FROM "BlackFridayTicket" t
    WHERE "guestCheckedInAt" IS NOT NULL AND seats = 2
      AND ("guestBookingId" IS NULL OR EXISTS (SELECT 1 FROM "AttendanceRecord" a
        WHERE a."bookingId" = t."guestBookingId" AND a.status IN ('ATTENDED', 'CHECKED_IN')
          AND a."checkedInAt" = t."guestCheckedInAt"))
      AND ("guestUserId" = ANY(${userIds}::text[])
        OR ("guestUserId" IS NULL AND "guestPhone" = ANY(${phones}::text[])))`;
  return tickets.filter(ticket => ticket.guestUserId !== null || contacts.some(contact =>
    contact.phone === ticket.guestPhone && contact.name === normalizedFriendName(ticket.guestName)));
}

export async function hasPriorEventGuestCheckIn(tx: Prisma.TransactionClient, userIds: string[]) {
  return (await eventGuestCheckIns(tx, userIds)).length > 0;
}
