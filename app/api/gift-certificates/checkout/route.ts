import { NextResponse } from 'next/server';
import { isTrustedAdminOrigin } from '@/lib/auth/request-origin';
import { prisma } from '@/lib/db/prisma';
import {
  createGiftCheckout,
  GiftCheckoutConflict,
  guestGiftOrder,
} from '@/lib/gift-certificates/checkout';
import { getStripe, stripeConfiguration } from '@/lib/payments/stripe';
import {
  emailDeliveryEnabled,
  emailDeliveryResumeAt,
} from '@/lib/notifications/email-delivery-config';
import { EMAIL_TEMPLATE_REVISION } from '@/lib/notifications/email-templates';

export async function POST(request: Request) {
  if (!isTrustedAdminOrigin(request))
    return NextResponse.json(
      { error: 'Open checkout on the Rhyze website.' },
      { status: 403 },
    );
  const input = guestGiftOrder.safeParse(
    await request.json().catch(() => null),
  );
  if (!input.success)
    return NextResponse.json(
      { error: 'Check the buyer, recipient, and delivery information.' },
      { status: 400 },
    );
  try {
    const reviewed = await prisma.emailTemplateReview.findFirst({
      where: {
        revision: EMAIL_TEMPLATE_REVISION,
        template: { in: ['GIFT_CERTIFICATE_PURCHASED', 'PAYMENT_RECEIPT'] },
      },
      select: { id: true },
    });
    if (
      !stripeConfiguration().webhooks ||
      !emailDeliveryEnabled() ||
      (emailDeliveryResumeAt()?.getTime() ?? 0) > Date.now() ||
      !process.env.RESEND_API_KEY ||
      !process.env.EMAIL_FROM ||
      !reviewed
    ) {
      return NextResponse.json(
        {
          error:
            'Gift checkout is temporarily unavailable. Please contact the studio.',
        },
        { status: 503 },
      );
    }
    const origin = new URL(process.env.NEXT_PUBLIC_APP_URL || request.url)
      .origin;
    return NextResponse.json(
      await createGiftCheckout(prisma, getStripe(), input.data, origin),
    );
  } catch (error) {
    if (error instanceof GiftCheckoutConflict)
      return NextResponse.json(
        { error: error.message, restartable: error.restartable },
        { status: 409 },
      );
    return NextResponse.json(
      { error: 'Checkout could not be opened. Please retry.' },
      { status: 503 },
    );
  }
}
