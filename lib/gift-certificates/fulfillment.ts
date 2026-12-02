import type { GiftCertificateOrder, Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import {
  giftPackages,
  type GiftPackage,
} from '@/components/holiday-offers/packages';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { EMAIL_TEMPLATE_REVISION } from '@/lib/notifications/email-templates';
import { queueEmail } from '@/lib/notifications/email-queue';
import { loadGiftAdjustments } from './adjustments';
import { financialLock } from '@/lib/payments/refund-review';
import { site } from '@/lib/site';
import { endOfGiftWindow, giftDateLabel } from './dates';
import { issueGiftCredentials } from './secrets';

const giftTemplate = 'GIFT_CERTIFICATE_PURCHASED';
export const giftEmailKey = (orderId: string) => 'gift-certificate:' + orderId;

/** Called while retaining the signed adjustment, even if downstream reconciliation is unavailable. */
export async function holdGiftForAdjustment(
  tx: Prisma.TransactionClient,
  intent: string,
) {
  const [order] = await tx.$queryRaw<
    { id: string; claimedById: string | null }[]
  >`
    SELECT id, "claimedById" FROM "GiftCertificateOrder" WHERE "stripePaymentIntentId" = ${intent} FOR UPDATE`;
  if (!order) return;
  await tx.giftCertificateOrder.update({
    where: { id: order.id },
    data: { status: 'HOLD' },
  });
  if (order.claimedById) {
    await lockMembershipEntitlements(tx, order.claimedById);
    await tx.creditAccount.updateMany({
      where: {
        id: {
          in: ['CLASS', 'EVENT'].map(
            (kind) => 'gift-credit:' + kind + ':sold:' + order.id,
          ),
        },
        validUntil: { gt: new Date() },
      },
      data: { validUntil: new Date() },
    });
  }
  await tx.emailMessage.updateMany({
    where: {
      dedupeKey: giftEmailKey(order.id),
      status: { in: ['QUEUED', 'FAILED'] },
    },
    data: { status: 'CANCELLED' },
  });
}

export async function reconcileGiftAdjustment(
  tx: Prisma.TransactionClient,
  intent: string,
  allowRelease: boolean,
) {
  const [locked] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "GiftCertificateOrder" WHERE "stripePaymentIntentId"=${intent} FOR UPDATE`;
  if (!locked) return false;
  const order = await tx.giftCertificateOrder.findUniqueOrThrow({
    where: { id: locked.id },
  });
  const payment = await tx.paymentRecord.findUniqueOrThrow({
    where: { stripePaymentIntentId: intent },
  });
  const state = await loadGiftAdjustments(
    tx,
    intent,
    order.amountCents,
    payment,
  );
  if (state.held || allowRelease) {
    await tx.paymentRecord.update({
      where: { id: payment.id },
      data: {
        status: state.status,
        refundedAmountCents: state.refundedAmountCents,
      },
    });
  }
  if (state.held) {
    if (order.status !== 'HOLD') await holdGiftForAdjustment(tx, intent);
    return true;
  }
  if (
    !allowRelease ||
    order.status !== 'HOLD' ||
    !order.paidAt ||
    !order.claimBy
  )
    return true;
  if (!order.redeemCodeHash) {
    const gift = giftPackages.find((p) => p.id === order.packageId);
    if (!gift) throw Error('Unknown gift package.');
    await issueGift(tx, order, gift, order.paidAt, order.claimBy, intent);
    return true;
  }
  if (
    order.claimedById &&
    order.claimedAt &&
    order.claimedAt <= order.claimBy
  ) {
    await lockMembershipEntitlements(tx, order.claimedById);
    await tx.creditAccount.updateMany({
      where: {
        id: {
          in: ['CLASS', 'EVENT'].map(
            (kind) => 'gift-credit:' + kind + ':sold:' + order.id,
          ),
        },
      },
      data: {
        validUntil: new Date(
          endOfGiftWindow(order.claimedAt, order.months).getTime() + 1,
        ),
      },
    });
  }
  await tx.giftCertificateOrder.update({
    where: { id: order.id },
    data: { status: 'PAID' },
  });
  await tx.emailMessage.updateMany({
    where: {
      dedupeKey: giftEmailKey(order.id),
      status: 'CANCELLED',
      sentAt: null,
      providerId: null,
    },
    data: { status: 'QUEUED', scheduledFor: new Date() },
  });
  return true;
}

export async function fulfillGiftCheckout(
  tx: Prisma.TransactionClient,
  event: Stripe.Event,
) {
  if (
    event.type !== 'checkout.session.completed' &&
    event.type !== 'checkout.session.async_payment_succeeded'
  )
    return false;
  const session = event.data.object;
  const id = session.metadata?.giftCertificateOrderId;
  if (!id) return false;
  if (session.payment_status !== 'paid' || event.id.startsWith('stripe-sync-'))
    return true;
  const intent =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id;
  if (
    !intent ||
    !event.created ||
    session.mode !== 'payment' ||
    session.status !== 'complete' ||
    session.currency !== 'usd' ||
    session.client_reference_id !== id
  )
    throw Error('Unverified gift payment.');
  await financialLock(tx, null, intent);
  // Share the durable capture fence with retainSignedEvent. A serializable writer that
  // waited on an adjustment must retry with a snapshot containing the retained evidence.
  await tx.$executeRaw`SELECT bf_lock_checkout_evidence(NULL,${intent},NULL)`;
  await tx.$queryRaw`SELECT id FROM "GiftCertificateOrder" WHERE id=${id} FOR UPDATE`;
  const order = await tx.giftCertificateOrder.findUniqueOrThrow({
    where: { id },
  });
  if (
    order.stripeSessionId !== session.id ||
    order.amountCents !== session.amount_total ||
    (order.stripePaymentIntentId && order.stripePaymentIntentId !== intent)
  )
    throw Error('Gift order payment mismatch.');
  if (order.status !== 'PENDING') return true;

  const gift = giftPackages.find((item) => item.id === order.packageId);
  if (!gift) throw Error('Unknown gift package.');
  const paidAt = new Date(event.created * 1000);
  const claimBy = endOfGiftWindow(paidAt, 12);
  const existing = await tx.paymentRecord.findUnique({
    where: { stripePaymentIntentId: intent },
  });
  if (
    existing &&
    (existing.purchaseId ||
      existing.commerceOrderId ||
      existing.membershipId ||
      existing.bookingId ||
      existing.amountCents !== order.amountCents ||
      existing.currency !== 'usd' ||
      (existing.stripeCheckoutSessionId &&
        existing.stripeCheckoutSessionId !== session.id))
  ) {
    throw Error('Gift payment ownership mismatch.');
  }
  const {
    held,
    status,
    refundedAmountCents: refunded,
  } = await loadGiftAdjustments(tx, intent, order.amountCents, existing);
  await tx.paymentRecord.upsert({
    where: { stripePaymentIntentId: intent },
    update: {
      productName: 'Gift Certificate · ' + gift.name,
      stripeCheckoutSessionId: session.id,
      status,
      refundedAmountCents: refunded,
    },
    create: {
      kind: 'PRODUCT_PURCHASE',
      status,
      refundedAmountCents: refunded,
      amountCents: order.amountCents,
      currency: 'usd',
      customerName: order.buyerName,
      customerEmail: order.buyerEmail,
      productName: 'Gift Certificate · ' + gift.name,
      stripeEventId: event.id,
      stripeCheckoutSessionId: session.id,
      stripePaymentIntentId: intent,
      occurredAt: paidAt,
    },
  });
  const settled = { paidAt, claimBy, stripePaymentIntentId: intent };
  if (held) {
    await tx.giftCertificateOrder.update({
      where: { id },
      data: { ...settled, status: 'HOLD' },
    });
    return true;
  }
  await issueGift(tx, order, gift, paidAt, claimBy, intent);
  return true;
}

async function issueGift(
  tx: Prisma.TransactionClient,
  order: GiftCertificateOrder,
  gift: GiftPackage,
  paidAt: Date,
  claimBy: Date,
  intent: string,
) {
  const id = order.id;
  const settled = { paidAt, claimBy, stripePaymentIntentId: intent };
  const credentials = issueGiftCredentials();
  const { createGiftPdf } = await import('./pdf');
  const pdf = await createGiftPdf({
    ...order,
    packageName: gift.name,
    paidAt,
    claimBy,
    code: credentials.code,
    claimUrl: new URL(
      '/gift-certificates',
      process.env.NEXT_PUBLIC_APP_URL || site.url,
    ).href,
  });
  await tx.giftCertificateOrder.update({
    where: { id },
    data: {
      ...settled,
      status: 'PAID',
      redeemCodeHash: credentials.redeemCodeHash,
      downloadTokenHash: credentials.downloadTokenHash,
    },
  });
  const giftReview = await tx.emailTemplateReview.findUnique({
    where: { template: giftTemplate },
    select: { revision: true },
  });
  const reviewedGift = giftReview?.revision === EMAIL_TEMPLATE_REVISION;
  const downloadUrl = '/gift-certificates/download#' + credentials.token;
  const deliveryLabel =
    order.delivery === 'email'
      ? 'PDF attached'
      : 'PDF attached; printed copy requested by mail to ' +
        (order.delivery === 'buyer' ? 'buyer' : 'recipient');
  await queueEmail(tx, {
    to: order.buyerEmail,
    subject: reviewedGift
      ? 'Your Rhyze gift certificate'
      : 'Your Rhyze payment receipt',
    template: reviewedGift ? giftTemplate : 'PAYMENT_RECEIPT',
    dedupeKey: giftEmailKey(id),
    payload: {
      name: order.buyerName,
      packageName: gift.name,
      recipient: order.recipientName,
      amount: order.amountCents,
      delivery: order.delivery,
      claimBy: giftDateLabel(claimBy),
      downloadUrl,
      itemName:
        gift.name +
        ' gift certificate for ' +
        order.recipientName +
        ' (' +
        deliveryLabel +
        ')',
      paidAt: giftDateLabel(paidAt),
      paymentMethod: 'Stripe card payment',
      receiptUrl: downloadUrl,
    },
    attachments: [
      {
        filename: 'Rhyze-Gift-Certificate.pdf',
        contentType: 'application/pdf',
        content: pdf,
      },
    ],
  });
  return true;
}
