import { giftDeliveryAvailable, giftDeliveryRetry } from '@/lib/gift-certificates/delivery';
import { maintainFinancialReviewTasks } from '@/lib/payments/refund-review-tasks';
import { bookingConfirmationIsDeliverable } from '@/lib/notifications/booking-confirmation-delivery';
import { waitlistEmailIsDeliverable } from '@/lib/domain/bookings/waitlist';
import { birthdayReminderExpired } from '@/lib/domain/birthdays/birthday-delivery';
import { NextResponse } from 'next/server';
import { Resend } from 'resend';
import { runNewsletterBatch } from '@/lib/newsletters/delivery';
import { prisma } from '@/lib/db/prisma';
import { renderTransactionalEmail } from '@/lib/notifications/email-content';
import { replyAddressForEmail } from '@/lib/notifications/email-archive';
import {
  emailDeliveryEnabled,
  emailDeliveryResumeAt,
} from '@/lib/notifications/email-delivery-config';
import { EMAIL_TEMPLATE_REVISION, isEmailTemplateKey } from '@/lib/notifications/email-templates';
import { classReminderIsDeliverable } from '@/lib/notifications/class-reminder-delivery';
import { accountTokenEmailIsDeliverable } from '@/lib/domain/accounts/account-token-delivery';
import { CALLBACK_EMAIL_PREFIX, callbackStaleLease, deliverCallbackEmail } from '@/lib/domain/contact/callback-email';

export async function POST(request: Request) {
  const authorization = request.headers.get('authorization');
  if (!process.env.JOB_SECRET || authorization !== `Bearer ${process.env.JOB_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // Financial tasks use existing in-app notifications even while email is paused.
  let financialTasks: { processed: number; moreMayRemain: boolean } | { blocked: true };
  try {
    financialTasks = await maintainFinancialReviewTasks(prisma);
  } catch {
    console.error('Financial task assignment/escalation blocked; inspect owner configuration and backlog.');
    financialTasks = { blocked: true };
  }
  if (!emailDeliveryEnabled()) {
    return NextResponse.json({ queued: 0, delivered: 0, failed: 0, paused: true, financialTasks });
  }
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    return NextResponse.json(
      { error: 'Transactional email is not configured. Set RESEND_API_KEY and EMAIL_FROM.' },
      { status: 503 },
    );
  }

  // Newsletter failures must not block essential transactional notifications.
  const newsletters = await runNewsletterBatch().catch(() => {
    console.error('Newsletter queue failed; transactional processing continues.');
    return { paused: false, accepted: 0, captured: 0, failed: true };
  });
  const resumeAt = emailDeliveryResumeAt();
  const due = await prisma.emailMessage.findMany({
    where: {
      // Legacy marketing queues need consent-aware review in Newsletters.
      template: { notIn: ['CAMPAIGN', 'NEWSLETTER_V1', 'NEWSLETTER_TEST'] },
      OR: [
        { status: 'QUEUED', scheduledFor: { lte: new Date() } },
        callbackStaleLease(new Date()),
        giftDeliveryRetry(),
      ],
      ...(resumeAt ? { createdAt: { gte: resumeAt } } : {}),
    },
    orderBy: { scheduledFor: 'asc' },
    take: 50,
    include: { attachments: true },
  });
  // A delayed birthday reminder's relative date is misleading. Expire before
  // approval filtering so unapproved notices cannot accumulate indefinitely.
  const expiredBirthdayIds = due.filter(message => birthdayReminderExpired(message)).map(message => message.id);
  const expired = expiredBirthdayIds.length ? await prisma.emailMessage.updateMany({
    where: { id: { in: expiredBirthdayIds }, status: 'QUEUED', providerId: null, sentAt: null },
    data: { status: 'CANCELLED', lastError: 'Birthday reminder expired after 24 hours; not sent.' },
  }) : { count: 0 };
  const reviewedTemplates = await prisma.emailTemplateReview.findMany({
    where: {
      revision: EMAIL_TEMPLATE_REVISION,
      template: { in: [...new Set(due.map((message) => message.template))] },
    },
    select: { template: true, copyOverride: true },
  });
  const approvedTemplates = new Set(reviewedTemplates.map((review) => review.template));
  const reviewByTemplate = new Map(reviewedTemplates.map((review) => [review.template, review]));
  const deliverable = due.filter((message) =>
    !birthdayReminderExpired(message) && isEmailTemplateKey(message.template) && approvedTemplates.has(message.template),
  );
  const resend = new Resend(apiKey);
  let delivered = 0;
  let failed = 0;
  let cancelled = expired.count;
  for (const message of deliverable) {
    if (message.dedupeKey?.startsWith(CALLBACK_EMAIL_PREFIX)) {
      const outcome = await deliverCallbackEmail(prisma, message.id).catch(() => 'failed' as const);
      if (outcome === 'sent') delivered += 1;
      if (outcome === 'failed') failed += 1;
      continue;
    }
    const claimed = await prisma.emailMessage.updateMany({
      where: { id: message.id, OR: [{status: 'QUEUED'}, giftDeliveryRetry()] },
      data: { status: 'PROCESSING', attempts: { increment: 1 } },
    });
    if (!claimed.count) continue;
    try {
      const stillDeliverable = await classReminderIsDeliverable(
        message,
        async (reference) => Boolean(await prisma.booking.findFirst({
          where: {
            ...(reference.bookingId ? { id: reference.bookingId } : {}),
            ...(reference.occurrenceId
              ? { occurrenceId: reference.occurrenceId }
              : {}),
            userId: reference.userId,
            status: 'CONFIRMED',
            occurrence: {
              status: 'SCHEDULED',
              ...(reference.classStartsAt
                ? { startAt: reference.classStartsAt }
                : {}),
              ...(reference.className
                ? { template: { name: reference.className } }
                : {}),
            },
          },
          select: { id: true },
        })),
      );
      if (!stillDeliverable || !await giftDeliveryAvailable(prisma,message) || !await bookingConfirmationIsDeliverable(prisma, message) || !await accountTokenEmailIsDeliverable(prisma, message) || !await waitlistEmailIsDeliverable(prisma, message)) {
        await prisma.emailMessage.updateMany({
          where: { id: message.id, status: 'PROCESSING' },
          data: { status: 'CANCELLED', lastError: null },
        });
        cancelled += 1;
        continue;
      }
      const review = reviewByTemplate.get(message.template);
      const content = renderTransactionalEmail({
        subject: message.subject,
        template: message.template,
        payload: message.payload as Record<string, unknown>,
        copyOverride: review ? review.copyOverride : undefined,
      });
      const archiveReplyTo = replyAddressForEmail(
        message.id,
        process.env.RESEND_INBOUND_DOMAIN || '',
      );
      const managementReplyTo = process.env.EMAIL_REPLY_TO?.trim();
      const replyTo = [...new Set([
        ...message.replyTo,
        ...(archiveReplyTo ? [archiveReplyTo] : []),
        ...(managementReplyTo ? [managementReplyTo] : []),
      ])];
      await prisma.emailMessage.update({
        where: { id: message.id },
        data: {
          from,
          subject: content.subject,
          toList: message.toList.length ? message.toList : [message.to],
          replyTo,
          textBody: content.text,
          htmlBody: content.html,
          threadId: message.threadId || message.id,
        },
      });
      const result = await resend.emails.send({
        from,
        to: message.toList.length ? message.toList : [message.to],
        cc: message.cc.length ? message.cc : undefined,
        bcc: message.bcc.length ? message.bcc : undefined,
        replyTo: replyTo.length ? replyTo : undefined,
        subject: content.subject,
        attachments: message.attachments.map((attachment) => ({
          filename: attachment.filename,
          contentType: attachment.contentType,
          contentId: attachment.contentId || undefined,
          content: Buffer.from(attachment.content),
        })),
        tags: [{ name: 'archive_id', value: message.id }],
        text: content.text,
        html: content.html,
      }, message.dedupeKey?.startsWith('gift-certificate:') ? {idempotencyKey: 'gift-delivery/' + message.id} : undefined);
      if (result.error) throw new Error(result.error.message);
      await prisma.emailMessage.update({
        where: { id: message.id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          providerId: result.data?.id,
          lastError: null,
        },
      });
      delivered += 1;
    } catch (error) {
      await prisma.emailMessage.update({
        where: { id: message.id },
        data: {
          status: 'FAILED',
          lastError: error instanceof Error ? error.message : 'Unknown delivery error',
        },
      });
      failed += 1;
    }
  }
  return NextResponse.json({
    financialTasks,
    queued: due.length,
    pendingApproval: due.length - expiredBirthdayIds.length - deliverable.length,
    newsletters,
    delivered,
    failed,
    cancelled,
  });
}
