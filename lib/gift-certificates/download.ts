import { Prisma, type PrismaClient } from '@prisma/client';
import { downloadTokenHash } from './secrets';

export const certificateHeaders = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
};

export async function giftCertificateDownload(
  db: PrismaClient,
  reference: { token: string } | { staffOrderId: string },
) {
  const predicate =
    'token' in reference
      ? Prisma.sql`o."downloadTokenHash" = ${downloadTokenHash(reference.token)}`
      : Prisma.sql`o.id = ${reference.staffOrderId}`;
  const [attachment] = await db.$queryRaw<{ content: Uint8Array }[]>`
    SELECT a.content FROM "GiftCertificateOrder" o
    JOIN "EmailMessage" m ON m."dedupeKey" = 'gift-certificate:' || o.id
    JOIN "EmailAttachment" a ON a."emailMessageId" = m.id AND a.filename = 'Rhyze-Gift-Certificate.pdf'
    WHERE ${predicate} AND o.status = 'PAID' LIMIT 1`;
  if (!attachment)
    return new Response(
      'This certificate is unavailable. Please contact Rhyze Fitness.',
      { status: 404, headers: certificateHeaders },
    );
  return new Response(new Uint8Array(attachment.content), {
    headers: {
      ...certificateHeaders,
      'Content-Type': 'application/pdf',
      'Content-Disposition':
        'attachment; filename="Rhyze-Gift-Certificate.pdf"',
    },
  });
}
