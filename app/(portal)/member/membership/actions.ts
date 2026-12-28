'use server';
import { discountCodeIsAmbiguous } from '@/lib/domain/discounts/namespace';
import { startIntroCheckout } from '@/lib/payments/two-week-intro-checkout';
import { isNewIntro, isSevenDayFlyer } from '@/lib/domain/bookings/two-week-intro';
import { parseTrialPolicyConsent } from '@/lib/domain/memberships/trial-policy-consent';
import { runDiscountCheckout, DiscountCheckoutExpiryError } from '@/lib/domain/discounts/admission';
import { withFinancialRelease, assertFinancialSubmission } from '@/lib/payments/financial-release';
import { providerLimits, inProgress } from '@/lib/domain/discounts/tier-checkout';
import { januaryIntro, januaryOffer, januaryTier } from '@/lib/domain/discounts/january-intro';
import type Stripe from 'stripe';
import { campaignCheckout, campaignValueQuote, ensureCampaignCoupon } from '@/lib/domain/discounts/campaign';
import { reconcileVipRenewalBookings } from '@/lib/domain/bookings/vip-renewal-continuity';
import { lockMembershipEntitlements } from '@/lib/domain/credits/entitlement-lock';
import { buildCheckoutWalletParameters } from '@/lib/payments/checkout-config';

import { attributionMetadata, sourceAttributionSelect } from '@/lib/attribution/first-touch';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { getStripe, stripeIsConfigured } from '@/lib/payments/stripe';
import {
  isReferralEligibleProduct,
  referralDiscountCents,
} from '@/lib/domain/referrals/referral-service';
import {
  isProductActiveInWindow,
  isProductAvailable,
} from '@/lib/catalog/product-availability';
import { canAccessPrivateMembership } from '@/lib/catalog/private-membership';
import {
  buildCheckoutCustomerParameters,
  buildProductCheckoutLineItem,
  buildSubscriptionData,
} from '@/lib/payments/checkout-config';
import {
  RHYZE_2026_PROMO_DURATION_MONTHS,
  RHYZE_2026_PROMO_PERCENT_OFF,
  isRhyze2026PromoCode,
  isRhyze2026PromoEligibleProduct,
  isRhyze2026PromoWindow,
  normalizeRhyzePromoCode,
  rhyze2026PromoDiscountCents,
} from '@/lib/domain/memberships/rhyze-2026-promo';
import { parseMembershipChangeRequest } from '@/lib/domain/memberships/change-request';
import { queueEmail } from '@/lib/notifications/email-queue';
import { membershipWaiverDestination } from '@/lib/domain/waivers/acceptance';
import { checkoutPlanValue } from '@/lib/payments/checkout-attribution';
import { recoveryForUser } from '@/lib/domain/memberships/somble-billing-recovery';
import { startSombleRecoveryCheckout } from '@/lib/payments/somble-recovery-checkout';

export async function startSombleRecoveryAction(formData: FormData) {
  const user = await requireArea('member');
  const recovery = recoveryForUser(user.id);
  if (!recovery || recovery.membershipId !== formData.get('membershipId')) redirect('/member/membership?result=recovery-unavailable');
  const activeWaiver = await prisma.waiverVersion.findFirst({ where: { isActive: true, requiresSign: true }, select: { id: true }, orderBy: { effectiveAt: 'desc' } });
  const acceptance = activeWaiver ? await prisma.waiverAcceptance.findUnique({ where: { waiverVersionId_userId: { waiverVersionId: activeWaiver.id, userId: user.id } }, select: { id: true } }) : null;
  if (!activeWaiver || !acceptance) redirect(membershipWaiverDestination());
  let url: string;
  try {
    url = await startSombleRecoveryCheckout(prisma, getStripe(), { userId: user.id, consent: formData.get('recurringConsent') === 'on', retryExpired: formData.get('retryExpired') === 'on', origin: (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/$/, '') });
  } catch (error) {
    console.error('Somble recovery checkout requires attention', { userId: user.id, message: error instanceof Error ? error.message : 'Unknown error' });
    redirect('/member/membership?result=recovery-review');
  }
  redirect(url);
}

export async function requestMembershipChangeAction(formData: FormData) {
  const user = await requireArea('member');
  let request: ReturnType<typeof parseMembershipChangeRequest>;
  try {
    request = parseMembershipChangeRequest({
      membershipId: String(formData.get('membershipId') || ''),
      type: String(formData.get('type') || ''),
      requestedProductId: String(formData.get('requestedProductId') || ''),
      memberNote: String(formData.get('memberNote') || ''),
    });
  } catch {
    redirect('/member/membership?result=request-invalid');
  }

  const membership = await prisma.membership.findFirst({
    where: {
      id: request.membershipId,
      userId: user.id,
      status: { in: ['ACTIVE', 'TRIALING', 'PAUSED', 'PAST_DUE'] },
    },
    select: { id: true, product: { select: { name: true } } },
  });
  if (!membership) redirect('/member/membership?result=request-invalid');

  if (request.requestedProductId) {
    const product = await prisma.product.findFirst({
      where: {
        id: request.requestedProductId,
        isActive: true,
        billingInterval: { in: ['MONTHLY', 'YEARLY'] },
      },
      select: { id: true },
    });
    if (!product) redirect('/member/membership?result=request-invalid');
  }

  const existing = await prisma.membershipChangeRequest.findFirst({
    where: { membershipId: membership.id, status: 'PENDING' },
    select: { id: true },
  });
  if (existing) redirect('/member/membership?result=request-pending');

  await prisma.$transaction(async (tx) => {
    await lockMembershipEntitlements(tx, user.id);
    const created = await tx.membershipChangeRequest.create({
      data: {
        userId: user.id,
        membershipId: membership.id,
        type: request.type,
        requestedProductId: request.requestedProductId,
        memberNote: request.memberNote,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: user.id,
        action: 'membership.change-requested',
        entityType: 'MembershipChangeRequest',
        entityId: created.id,
        after: { type: request.type, requestedProductId: request.requestedProductId },
      },
    });
    await queueEmail(tx, {
      userId: user.id,
      to: user.email,
      subject: 'We received your membership request',
      template: 'MEMBERSHIP_CHANGE_REQUEST_RECEIVED',
      payload: {
        name: user.name || 'Rhyzer',
        requestType: request.type.toLowerCase(),
        planName: membership.product.name,
        membershipUrl: '/member/membership',
      },
      dedupeKey: `membership-change-request-received:${created.id}`,
    });
  });
  revalidatePath('/member');
  await reconcileVipRenewalBookings(prisma, { userId: user.id });
  revalidatePath('/member/profile');
  revalidatePath('/member/membership');
  redirect('/member/membership?result=requested');
}

export async function startCheckoutAction(formData: FormData) {
  const user = await requireArea('member');
  const productId = String(formData.get('productId') || '');
  const privatePlan = String(formData.get('privatePlan') || '');
  const referralCodeInput = normalizeRhyzePromoCode(String(formData.get('referralCode') || ''));
  const usesRhyze2026Promo = isRhyze2026PromoCode(referralCodeInput);
  const [product, customer] = await Promise.all([
    prisma.product.findFirst({ where: { id: productId, isActive: true } }),
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        stripeCustomerId: true,
        ...sourceAttributionSelect,
        memberships: {
          where: { status: { in: ['ACTIVE', 'TRIALING', 'PAUSED', 'PAST_DUE'] } },
          select: { id: true, purchaseId: true, stripeSubscriptionId: true },
        },
      },
    }),
  ]);
  const productIsAvailable = product && (
    isProductAvailable(product) ||
    (
      !product.isPublic &&
      canAccessPrivateMembership(product.slug, privatePlan) &&
      isProductActiveInWindow(product)
    )
  );
  if (!product || !productIsAvailable || isSevenDayFlyer(product)) {
    redirect('/member/membership?result=unavailable');
  }
  const recovery = recoveryForUser(user.id);
  if (product.billingInterval !== 'ONE_TIME' && recovery && customer?.memberships.some((m) => m.id === recovery.membershipId && !m.purchaseId && !m.stripeSubscriptionId)) {
    redirect('/member/membership?result=recovery-required#billing-recovery');
  }

  const activeWaiver = await prisma.waiverVersion.findFirst({
    where: { isActive: true, requiresSign: true },
    select: { id: true },
    orderBy: { effectiveAt: 'desc' },
  });
  const waiverAcceptance = activeWaiver
    ? await prisma.waiverAcceptance.findUnique({
        where: {
          waiverVersionId_userId: {
            waiverVersionId: activeWaiver.id,
            userId: user.id,
          },
        },
        select: { id: true },
      })
    : null;
  if (!activeWaiver || !waiverAcceptance) {
    redirect(membershipWaiverDestination());
  }

  const twoWeekIntro = isNewIntro(product.id);
  let trialPolicyConsent: ReturnType<typeof parseTrialPolicyConsent> | undefined;
  if (product.kind === 'INTRO_TRIAL') {
    try {
      trialPolicyConsent = parseTrialPolicyConsent(formData.get('trialPolicyAccepted'));
    } catch {
      redirect('/member/membership?result=trial-policy');
    }
    const previousTrial = await prisma.membership.findFirst({
      where: { userId: user.id, product: { kind: 'INTRO_TRIAL' } },
      select: { id: true },
    });
    if (previousTrial) redirect('/member/membership?result=trial-ineligible');
  }
  if (twoWeekIntro && referralCodeInput) redirect('/member/membership?result=referral-ineligible');
  if (!stripeIsConfigured() || (product.billingInterval !== 'ONE_TIME' && !product.stripePriceId)) redirect('/member/membership?result=stripe');

  const tier = januaryTier(product);
  const offer = tier ? januaryOffer(await januaryIntro(prisma, user.id), product) : null;
  const choice = formData.get('januaryChoice');
  if (offer || formData.has('januaryOffer') || formData.has('januaryChoice')) {
    if (!offer || formData.get('januaryOffer') !== offer.reference || formData.getAll('januaryChoice').length !== 1 ||
        (choice !== 'accept' && choice !== 'standard') || (choice === 'accept' && referralCodeInput)) {
      redirect('/member/membership?result=january-review');
    }
  }
  const january = choice === 'accept' ? offer : null;

  if (referralCodeInput && await discountCodeIsAmbiguous(referralCodeInput)) redirect('/member/membership?result=referral-invalid');
  const referralEligible = isReferralEligibleProduct(product.kind);
  const campaign = referralCodeInput && !usesRhyze2026Promo
    ? await prisma.discountCampaign.findUnique({ where: { code: referralCodeInput } })
    : null;
  let campaignQuote: ReturnType<typeof campaignCheckout> | null = null;
  if (campaign) {
    try { campaignQuote = { discountCents: campaignValueQuote(campaign, product).discountCents, expiresAt: 0 }; }
    catch { /* Existing committed checkout recovery precedes fresh quote validation in admission. */ }
  }
  if (usesRhyze2026Promo) {
    if (!isRhyze2026PromoWindow()) redirect('/member/membership?result=rhyze2026-expired');
    if (!isRhyze2026PromoEligibleProduct(product)) redirect('/member/membership?result=rhyze2026-ineligible');
    if (customer?.memberships?.length) redirect('/member/membership?result=rhyze2026-current-member');
  }
  const [redeemedDiscount, previousDiscountedPurchase] = referralCodeInput && !campaign
    ? await Promise.all([
        prisma.discountRedemption.findFirst({ where: { userId: user.id }, select: { id: true } }),
        prisma.purchase.findFirst({
          where: {
            userId: user.id,
            discountCents: { gt: 0 },
            status: { in: ['PAID', 'PARTIALLY_REFUNDED'] },
          },
          select: { id: true },
        }),
      ])
    : [null, null];
  if (redeemedDiscount || previousDiscountedPurchase) redirect('/member/membership?result=referral-used');
  if (referralCodeInput && !usesRhyze2026Promo && !campaign && !referralEligible) {
    redirect('/member/membership?result=referral-ineligible');
  }
  const referral = referralCodeInput && !usesRhyze2026Promo && !campaign
    ? await prisma.referralCode.findFirst({
        where: {
          code: referralCodeInput,
          isActive: true,
          instructorId: { not: user.id },
        },
      })
    : null;
  if (referralCodeInput && !usesRhyze2026Promo && !campaign && !referral) {
    redirect('/member/membership?result=referral-invalid');
  }
  const attribution = referral
    ? await prisma.referralAttribution.upsert({
        where: { referredUserId: user.id },
        update: { referralCodeId: referral.id },
        create: { referredUserId: user.id, referralCodeId: referral.id },
      })
    : null;
  const discountCents = january ? january.quote.discountCents : campaignQuote ? campaignQuote.discountCents : usesRhyze2026Promo
    ? rhyze2026PromoDiscountCents(product)
    : referral && referralEligible
      ? referralDiscountCents(product.priceCents)
      : 0;
  const purchaseData = {
      ...trialPolicyConsent,
      ...(january ? { policyAcceptedAt: new Date(), policyAcceptance: january.policy, discountQuote: january.quote } : {}),
      userId: user.id,
      productId: product.id,
      amountCents: product.priceCents - discountCents,
      discountCents,
      ...(campaign ? { discountCampaignId: campaign.id } : {}),
  };
  const stripe = getStripe();
  const origin = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3001';
  const trackingPlan = encodeURIComponent(checkoutPlanValue(product.slug));
  let authorizeTier = async (): Promise<void> => { throw Error('Tier checkout outside payment window.'); };
  async function submitTier<T>(work: () => Promise<T>) {
    await authorizeTier();
    return work();
  }
  const buildParams = async (purchaseId: string): Promise<Stripe.Checkout.SessionCreateParams> => {
    const purchase = { id: purchaseId };
    const createCoupon = (params: Stripe.CouponCreateParams, options: Stripe.RequestOptions) => tier
      ? submitTier(() => stripe.coupons.create(params, { ...providerLimits, ...options }))
      : stripe.coupons.create(params, options);
    const coupon = january ? await createCoupon({
      amount_off: january.quote.discountCents, currency: 'usd', duration: 'once', max_redemptions: 1,
      redeem_by: Math.floor(Date.parse(january.quote.validUntil) / 1000),
      name: 'Rhyze January intro credit', metadata: { purchaseId, introPurchaseId: january.quote.introPurchaseId },
    }, { idempotencyKey: 'january-intro-' + purchaseId }) : campaign ? await ensureCampaignCoupon(stripe, campaign, tier ? createCoupon : undefined) : usesRhyze2026Promo
      ? await createCoupon(
          {
            percent_off: RHYZE_2026_PROMO_PERCENT_OFF,
            duration: 'repeating',
            duration_in_months: RHYZE_2026_PROMO_DURATION_MONTHS,
            name: 'RHYZE2026 20% off 2 months',
          },
          { idempotencyKey: `rhyze2026-coupon-${purchase.id}` },
        )
      : discountCents
        ? await createCoupon(
            { amount_off: discountCents, currency: 'usd', duration: 'once', name: 'Rhyze referral welcome discount' },
            { idempotencyKey: `referral-coupon-${purchase.id}` },
          )
        : null;
    // Recheck after provider coupon work: slow calls must not extend the lease
    // or issue a checkout after a disable/window boundary observed here.
    if (campaign) {
      const current = await prisma.discountCampaign.findUnique({ where: { id: campaign.id } });
      if (!current) throw Error('Campaign unavailable.');
      campaignQuote = campaignCheckout(current, product);
    }
    return {
      ...(campaignQuote ? { expires_at: campaignQuote.expiresAt } : {}),
      ...(january ? { custom_text: { submit: { message: january.policy.terms } } } : {}),
      mode: product.billingInterval === 'ONE_TIME' ? 'payment' as const : 'subscription' as const,
      ...buildCheckoutWalletParameters(),
      ...buildCheckoutCustomerParameters({
        customerId: customer?.stripeCustomerId || null,
        email: user.email,
        mode: product.billingInterval === 'ONE_TIME' ? 'payment' : 'subscription',
      }),
      line_items: [buildProductCheckoutLineItem(product)],
      billing_address_collection: 'required',
      payment_intent_data: product.billingInterval === 'ONE_TIME'
        ? {
            ...(twoWeekIntro ? {} : { setup_future_usage: 'off_session' as const }),
            metadata: {
              purchaseId: purchase.id,
              productId: product.id,
              userId: user.id,
              customerName: user.name || '',
              customerEmail: user.email,
            },
          }
        : undefined,
      client_reference_id: purchase.id,
      metadata: {
        purchaseId: purchase.id,
        productId: product.id,
        userId: user.id,
        referralCodeId: attribution?.referralCodeId || '',
        ...(january ? { introPurchaseId: january.quote.introPurchaseId, termsVersion: january.policy.version } : {}),
        ...(campaign ? { discountCampaignId: campaign.id, discountCampaignCode: campaign.code } : {}),
        ...attributionMetadata(customer),
        customerName: user.name || '',
        customerEmail: user.email,
      },
      subscription_data: product.billingInterval === 'ONE_TIME'
        ? undefined
        : buildSubscriptionData({
            purchaseId: purchase.id,
            productId: product.id,
            userId: user.id,
          }),
      discounts: coupon ? [{ coupon: coupon.id }] : undefined,
      success_url: product.kind === 'INTRO_TRIAL'
        ? `${origin}/api/checkout/membership/success?session_id={CHECKOUT_SESSION_ID}&plan=${trackingPlan}`
        : `${origin}/member/membership?result=success&plan=${trackingPlan}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/member/membership?result=cancelled&plan=${trackingPlan}`,
    };
  };
  if (twoWeekIntro) {
    const outcome = await startIntroCheckout({ stripe, userId: user.id, productId: product.id, amountCents: product.priceCents, build: buildParams })
      .catch(() => ({ result: 'checkout-error' as const }));
    redirect('url' in outcome ? outcome.url : '/member/membership?result=' + outcome.result);
  }
  if (discountCents > 0 || campaign || tier) {
    let url: string;
    try {
      if (january) {
        const price = await stripe.prices.retrieve(january.quote.stripePriceId);
        if (!price.active || price.currency !== 'usd' || price.unit_amount !== january.quote.priceCents ||
            price.recurring?.interval !== 'month' || price.recurring.interval_count !== 1) throw Error('Monthly price mismatch.');
      }
      const execute = async () => {
        const link = await runDiscountCheckout({
          beforePayload: tier ? () => authorizeTier() : undefined,
          userId: user.id, productId: product.id, purchaseData, build: buildParams,
          tier, code: referralCodeInput || (offer ? choice + ':' + offer.reference : 'standard-tier:' + product.id + ':' + product.stripePriceId + ':' + product.priceCents),
          januaryOffer: offer ?? undefined,
          create: (params, options) => tier
            ? submitTier(() => stripe.checkout.sessions.create(params, { ...options, ...providerLimits }))
            : stripe.checkout.sessions.create(params, options),
          retrieve: id => tier ? stripe.checkout.sessions.retrieve(id, {}, providerLimits) : stripe.checkout.sessions.retrieve(id),
          expire: id => submitTier(() => stripe.checkout.sessions.expire(id, {}, { ...providerLimits, idempotencyKey: 'intro-expire-' + id })),
        });
        if (tier) await authorizeTier();
        return link;
      };
      // Cover new reservations, retries and returning an existing link.
      url = tier ? await withFinancialRelease(prisma, async (lock, deadline) => {
        authorizeTier = () => assertFinancialSubmission(lock, deadline);
        await authorizeTier();
        return execute();
      }) : await execute();
    } catch (error) {
      if (tier && error instanceof Error && error.message === inProgress) redirect('/member/membership?result=january-pending');
      if (error instanceof DiscountCheckoutExpiryError) redirect('/member/membership?result=campaign-checkout-expiry');
      redirect('/member/membership?result=checkout-error');
    }
    redirect(url);
  }
  const purchase = await prisma.purchase.create({ data: purchaseData });
  let checkout;
  try {
    checkout = await stripe.checkout.sessions.create(await buildParams(purchase.id), { idempotencyKey: `checkout-${purchase.id}` });
  } catch (error) {
    console.error('Stripe membership checkout failed', {
      purchaseId: purchase.id,
      productId: product.id,
      message: error instanceof Error ? error.message : 'Unknown Stripe error',
    });
    await prisma.purchase.update({
      where: { id: purchase.id },
      data: { status: 'FAILED', failedAt: new Date() },
    });
    redirect('/member/membership?result=checkout-error');
  }
  if (!checkout.url) {
    await prisma.purchase.update({
      where: { id: purchase.id },
      data: { status: 'FAILED', failedAt: new Date() },
    });
    redirect('/member/membership?result=checkout-error');
  }
  await prisma.purchase.update({ where: { id: purchase.id }, data: { stripeCheckoutSessionId: checkout.id } });
  redirect(checkout.url);
}
