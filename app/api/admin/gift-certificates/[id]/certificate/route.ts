import { auth } from '@/auth';
import { isApprovedOwner } from '@/lib/auth/owner-access';
import { prisma } from '@/lib/db/prisma';
import {
  certificateHeaders,
  giftCertificateDownload,
} from '@/lib/gift-certificates/download';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  const actor =
    session?.user?.id &&
    (await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { status: true, role: true, email: true },
    }));
  if (!actor || !isApprovedOwner(actor)) {
    return new Response('Studio owner access required.', {
      status: 403,
      headers: certificateHeaders,
    });
  }
  return giftCertificateDownload(prisma, { staffOrderId: (await params).id });
}
