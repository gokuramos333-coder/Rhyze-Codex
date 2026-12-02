import type { Prisma, PrismaClient } from '@prisma/client';

export function giftDeliveryRetry(
  now = new Date(),
): Prisma.EmailMessageWhereInput {
  // Resend guarantees idempotent requests for 24 hours. Recover a crashed
  // worker or transient send failure only inside the original provider window.
  return {
    dedupeKey: { startsWith: 'gift-certificate:' },
    status: { in: ['PROCESSING', 'FAILED'] },
    providerId: null,
    sentAt: null,
    createdAt: { gt: new Date(now.getTime() - 23 * 60 * 60 * 1000) },
    updatedAt: { lt: new Date(now.getTime() - 10 * 60 * 1000) },
    attempts: { lt: 4 },
  };
}

export async function giftDeliveryAvailable(
  db: PrismaClient,
  message: { template: string; dedupeKey: string | null },
) {
  if (!message.dedupeKey?.startsWith('gift-certificate:')) return true;
  return Boolean(
    await db.giftCertificateOrder.findFirst({
      where: {
        id: message.dedupeKey.slice('gift-certificate:'.length),
        status: 'PAID',
      },
      select: { id: true },
    }),
  );
}
