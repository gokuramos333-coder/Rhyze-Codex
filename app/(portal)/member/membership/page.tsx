import { applySingleClassCreditWindows } from '@/lib/domain/credits/single-class-credit';
import { Button } from '@/components/ui/Button';
import { planDisplayName } from '@/lib/catalog/public-plan-display';
import { legacyTrialExpiry } from '@/lib/domain/bookings/legacy-trial-access';
import { bookableCreditStart, isTwoWeekAccount } from '@/lib/domain/bookings/two-week-intro';
import { GiftCreditList } from '@/components/member/GiftCreditList';
import { requireArea } from '@/lib/auth/session';
import { currentCreditProduct } from '@/lib/domain/credits/current-credit-product';
import { prisma } from '@/lib/db/prisma';
import { isNewIntro } from '@/lib/domain/bookings/two-week-intro';
import { startCheckoutAction, startSombleRecoveryAction } from './actions';
import { eligibleRecovery, recoveryForUser } from '@/lib/domain/memberships/somble-billing-recovery';
import { SombleRecoveryPanel } from '@/components/memberships/SombleRecoveryPanel';
import {
  isProductActiveInWindow,
  isProductAvailable,
  productAvailabilityMessage,
} from '@/lib/catalog/product-availability';
import { isReferralEligibleProduct } from '@/lib/domain/referrals/referral-service';
import {
  introTrialCreditCountdownMessage,
  introTrialDaysRemaining,
  introTrialIsExpired,
} from '@/lib/domain/memberships/membership-display';
import { creditAccountCanBook, isStandaloneSingleClassPurchase } from '@/lib/domain/bookings/booking-rules';
import { vipCreditAccountCanBook, vipEntitlementInclude } from '@/lib/domain/credits/vip-access';
import { MembershipChangeRequestForm } from '@/components/memberships/MembershipChangeRequestForm';
import { availableMembershipCredits } from '@/lib/domain/credits/membership-renewal';
import {
  availableCreditSummary,
  classCreditDisplayLabel,
} from '@/lib/domain/credits/credit-balances';
import {
  PRIVATE_OG_RHYZE_SLUG,
  canAccessPrivateMembership,
} from '@/lib/catalog/private-membership';
import { giftedVipAccessNote } from '@/lib/domain/memberships/gifted-vip';
import { TrialPurchaseConfirmation } from '@/components/memberships/TrialPurchaseConfirmation';
import { TrialPolicyConsent } from '@/components/memberships/TrialPolicyConsent';
import { productCheckoutCadence } from '@/lib/catalog/product-cadence';
import { membershipDisplayDetails, membershipCheckoutTerms } from '@/lib/catalog/membership-copy';
import {
  membershipPromoCodeInputHelp,
  removeExpiredRhyze2026PromoCopy,
} from '@/lib/domain/memberships/rhyze-2026-promo';

const resultMessages: Record<string, string> = {
  'recovery-required': 'Please use the founding-member recovery setup below to reconnect your existing membership.',
  'recovery-unavailable': 'This recovery link is not available for your signed-in account. Sign in to the account that received the invitation, or contact the studio.',
  'recovery-review': 'Secure recovery checkout could not continue. If your previous unpaid checkout expired, confirm the replacement option below. Otherwise, contact the studio before attempting another payment; we will verify the billing state.',
  'recovery-cancelled': 'You left recovery checkout. Your membership setup is not complete. No access has been granted by this return page.',
  stripe: 'This plan is ready, but secure payments are not connected yet. Please contact the studio.',
  success: 'Thanks! Stripe is confirming your purchase now.',
  processing: 'Your payment is confirmed and your access is still syncing. Please refresh this page in a moment.',
  cancelled: 'Checkout cancelled—nothing was charged.',
  unavailable: 'That plan is no longer available.',
  'trial-ineligible': 'Each person may buy one of the new intro offers. You qualify if you are new, or if the $7 trial was your only paid studio plan and you have been away for at least 30 days.',
  'intro-checkout-pending': 'An intro checkout is already processing. Check your purchases or reopen your selected offer to continue.',
  'trial-policy': 'Review and accept the intro-trial cancellation and no-show policy before checkout.',
  'campaign-unavailable': 'That discount is disabled, not started, expired, or not valid for this product. New discounted checkouts must be authorized before the advertised sale end.',
  'campaign-checkout-expiry': 'This checkout could not open or resume within its original time limit. The deadline cannot be extended. Do not keep retrying; contact the studio to check any existing payment attempt.',
  'referral-invalid': 'That referral or discount code is not active. Check the code and try again.',
  'referral-used': 'A previous paid discount is already on this account. Codes cannot be combined or used for another discounted purchase.',
  'referral-ineligible': 'Referral codes apply to paid monthly memberships and the $25 single class, but not the $7 intro offer.',
  'rhyze2026-expired': 'RHYZE2026 is only available September 1–7, 2026.',
  'rhyze2026-ineligible': 'RHYZE2026 is valid only for paid memberships. It does not apply to class packs, single classes, events, or the 7-day trial.',
  'rhyze2026-current-member': 'RHYZE2026 is for members who do not already have an active membership.',
  requested: 'Your request was sent to Admin. Your current plan stays active until management reviews it.',
  'request-pending': 'This membership already has a request waiting for management review.',
  'request-invalid': 'Choose a valid plan change or cancellation request.',
  'checkout-error': 'Secure checkout could not be confirmed. If you already attempted payment, contact the studio to check its status before starting another checkout.',
};

function date(value: Date | null) {
  return value
    ? value.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'America/New_York' })
    : 'Ongoing';
}

export default async function MemberMembershipPage(props: { searchParams: Promise<{ result?: string; plan?: string; privatePlan?: string; recovery?: string; session_id?: string }> }) {
  const searchParams = await props.searchParams;
  const user = await requireArea('member');
  const now = new Date();
  // A URL success flag alone must not claim payment/activation succeeded.
  const checkoutTrial = searchParams.result === 'success' && searchParams.session_id
    ? await prisma.purchase.findFirst({
        where: { userId: user.id, stripeCheckoutSessionId: searchParams.session_id, status: 'PAID',
          product: { kind: 'INTRO_TRIAL' }, membership: { status: 'TRIALING' } },
        select: { membership: { select: { id: true } } },
      })
    : null;
  const [products, memberships, credits, firstTrialBooking] = await Promise.all([
    prisma.product.findMany({
      where: {
        isActive: true,
        OR: [
          { isPublic: true },
          ...(searchParams.privatePlan === PRIVATE_OG_RHYZE_SLUG
            ? [{ isPublic: false, slug: PRIVATE_OG_RHYZE_SLUG }]
            : []),
        ],
        AND: [{ OR: [
          { alwaysAvailable: true },
          { availabilityEnd: null },
          { availabilityEnd: { gte: now } },
        ] }],
      },
      orderBy: [{ displayOrder: 'asc' }, { priceCents: 'asc' }],
    }),
    prisma.membership.findMany({
      where: { userId: user.id },
      include: {
        ...vipEntitlementInclude,
        freezes: { where: { cancelledAt: null }, orderBy: { startAt: 'desc' }, take: 5 },
        changeRequests: {
          where: { status: 'PENDING' },
          include: { requestedProduct: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.creditAccount.findMany({
      where: {
        userId: user.id,
        AND: [bookableCreditStart(now)],
        OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      },
      include: {
        entries: true,
        sourcePurchase: {
          include: {
            membership: { select: { id: true, status: true, activatedAt: true, currentPeriodEnd: true, product: true } },
            product: { select: { includedCredits: true, kind: true } },
          },
        },
      },
    }),
    prisma.booking.findFirst({
      where: {
        userId: user.id,
        status: { in: ['CONFIRMED', 'ATTENDED'] },
        policySnapshot: { path: ['accessType'], equals: 'INTRO_TRIAL' },
        occurrence: { template: { isEvent: false } },
      },
      select: { occurrence: { select: { startAt: true } } },
      orderBy: { occurrence: { startAt: 'asc' } },
    }),
  ]);
  const expiry = await legacyTrialExpiry(prisma, user.id, now, memberships, credits);
  const confirmedTrial = checkoutTrial?.membership && !expiry.memberships.has(checkoutTrial.membership.id);
  const firstTrialClassAt = firstTrialBooking?.occurrence.startAt ?? null;
  const recovery = eligibleRecovery(user, memberships, now);
  const requestedRecoveryMatches = !searchParams.recovery || searchParams.recovery === recoveryForUser(user.id)?.membershipId;
  const displayMemberships = memberships.filter((membership) =>
    ['ACTIVE', 'TRIALING', 'PAUSED', 'PAST_DUE'].includes(membership.status) &&
    (membership.product.kind !== 'INTRO_TRIAL' ||
      (!expiry.memberships.has(membership.id) && !introTrialIsExpired({
        activatedAt: membership.activatedAt,
        currentPeriodEnd: membership.currentPeriodEnd,
        firstClassAt: firstTrialClassAt,
        now,
      }))),
  );
  const currentMembership = displayMemberships[0];
  const latestExpiredIntroTrial = memberships.find((membership) =>
    membership.product.kind === 'INTRO_TRIAL' &&
    (expiry.memberships.has(membership.id) || introTrialIsExpired({
      activatedAt: membership.activatedAt,
      currentPeriodEnd: membership.currentPeriodEnd,
      firstClassAt: firstTrialClassAt,
      now,
    })),
  );
  const balances = applySingleClassCreditWindows(credits, now)
    .filter((account) => {
      if (expiry.creditAccounts.has(account.id)) return false;
      if (isTwoWeekAccount(account) && (account.sourcePurchase?.status !== 'PAID' || account.sourcePurchase?.refundedAmountCents)) return false;
      const membership = account.sourcePurchase?.membership;
      if (
        account.sourcePurchase?.product.kind === 'INTRO_TRIAL' &&
        introTrialIsExpired({
          activatedAt: membership?.activatedAt ?? null,
          currentPeriodEnd: membership?.currentPeriodEnd ?? null,
          firstClassAt: firstTrialClassAt,
          now,
        })
      ) {
        return false;
      }
      return creditAccountCanBook({ membershipStatus: membership?.status ?? null }) &&
        vipCreditAccountCanBook({ account, memberships, now });
    })
    .map((account) => ({
      id: account.id,
      singleClassThrough: isStandaloneSingleClassPurchase(account.sourcePurchase?.product.kind, account.sourcePurchase?.policyAcceptance) && account.validUntil
        ? new Date(+account.validUntil - 1) : null,
      label: account.label,
      isUnlimited: account.isUnlimited,
      available: availableMembershipCredits({
          entries: account.entries,
          includedCredits: currentCreditProduct(account)?.includedCredits ?? null,
      }),
    }));
  const creditBalances = availableCreditSummary(balances);
  const classCreditLabel = classCreditDisplayLabel(
    creditBalances,
    currentMembership?.product.kind,
  );
  const trialDays = currentMembership?.product.kind === 'INTRO_TRIAL'
    ? introTrialDaysRemaining({
        activatedAt: currentMembership.activatedAt,
        currentPeriodEnd: currentMembership.currentPeriodEnd,
        firstClassAt: firstTrialClassAt,
        now,
      })
    : null;
  const trialCreditNote = currentMembership?.product.kind === 'INTRO_TRIAL'
    ? introTrialCreditCountdownMessage(trialDays)
    : latestExpiredIntroTrial && !currentMembership
      ? 'Trial expired'
      : null;
  const giftedVipNote = giftedVipAccessNote(currentMembership?.product.slug);
  const replacementProducts = products.filter(
    (product) => product.billingInterval !== 'ONE_TIME' && product.id !== currentMembership?.productId,
  );
  const selectedPlan = searchParams.privatePlan || searchParams.plan;
  const orderedProducts = [...products].sort((a, b) => {
    if (a.slug === selectedPlan) return -1;
    if (b.slug === selectedPlan) return 1;
    return a.displayOrder - b.displayOrder || a.priceCents - b.priceCents;
  });
  return (
    <>
      <p className="text-xs font-black uppercase tracking-[0.3em] text-rhyze-coral">Access & credits</p>
      <h1 className="mt-3 font-display text-6xl tracking-wider">MY MEMBERSHIP</h1>
      {confirmedTrial && <TrialPurchaseConfirmation />}
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        <div className="border-t-4 border-rhyze-gold bg-white p-6">
          <p className="text-xs font-black uppercase tracking-widest">Available class credits</p>
          <p className={`mt-2 font-display ${creditBalances.hasUnlimitedClassAccess ? 'text-3xl leading-tight' : 'text-6xl'}`}>{classCreditLabel}</p>
          {trialCreditNote && <p className="mt-3 text-sm font-black text-rhyze-coral">{trialCreditNote}</p>}
          {balances.map(credit => credit.singleClassThrough && credit.available > 0 && (
            <p key={credit.id} className="mt-2 text-sm">Single class valid through {date(credit.singleClassThrough)}</p>
          ))}
        </div>
        <div className="border-t-4 border-rhyze-orange bg-white p-6"><p className="text-xs font-black uppercase tracking-widest">Available event credits</p><p className="mt-2 font-display text-6xl">{creditBalances.eventCredits}</p></div>
        <div className="border-t-4 border-rhyze-coral bg-white p-6"><p className="text-xs font-black uppercase tracking-widest">Active plans</p><p className="mt-2 font-display text-6xl">{displayMemberships.filter((item) => ['ACTIVE','TRIALING'].includes(item.status)).length}</p></div>
      </div>
      <GiftCreditList accounts={credits} now={now} />
      {searchParams.result && !confirmedTrial && <p className="mt-6 border-l-4 border-rhyze-coral bg-white p-4 font-bold">{resultMessages[searchParams.result] || 'Membership updated.'}</p>}
      {!requestedRecoveryMatches && <p className="mt-6 bg-white p-4">Sign in to the account that received this recovery invitation, or contact the studio.</p>}
      {recovery && requestedRecoveryMatches && <SombleRecoveryPanel recovery={recovery} action={startSombleRecoveryAction} />}
      {!recovery && recoveryForUser(user.id) && memberships.some((m) => m.id === recoveryForUser(user.id)?.membershipId && !m.purchaseId) && <p id="billing-recovery" className="mt-6 bg-white p-4">Your founding-member billing recovery requires studio review. Do not start a replacement membership; contact us so your existing history and anniversary stay connected.</p>}
      <section className="mt-8 border-t-4 border-rhyze-coral bg-white p-6">
        <p className="text-xs font-black uppercase tracking-widest text-rhyze-coral">Current membership</p>
        {currentMembership ? (
          <>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="font-display text-5xl tracking-wider">{currentMembership.product.name}</h2>
                <p className="mt-2 text-sm font-bold text-rhyze-black/55">
                  {currentMembership.status.replaceAll('_', ' ')} · {date(currentMembership.currentPeriodStart)} – {date(currentMembership.currentPeriodEnd)}
                </p>
                {giftedVipNote && <p className="mt-2 text-sm font-black text-rhyze-coral">{giftedVipNote}</p>}
              </div>
              {trialDays !== null && (
                <div className="bg-orange-50 px-5 py-3 text-right">
                  <strong className="font-display text-4xl">{trialDays}</strong>
                  <span className="ml-2 text-xs font-black uppercase tracking-widest">days left</span>
                </div>
              )}
              {currentMembership.product.kind === 'INTRO_TRIAL' && trialDays === null && (
                <p className="max-w-sm bg-orange-50 p-4 text-sm font-bold">Your seven days begin when you book your first eligible class.</p>
              )}
            </div>
            {currentMembership.freezes.length > 0 && (
              <div className="mt-5 border-l-4 border-rhyze-orange bg-orange-50 p-4">
                <p className="text-xs font-black uppercase tracking-widest">Membership freeze schedule</p>
                {currentMembership.freezes.map((freeze) => (
                  <p key={freeze.id} className="mt-2 text-sm font-bold">{date(freeze.startAt)} → resume {date(freeze.endAt)} · {freeze.resumedAt ? 'Completed' : freeze.activatedAt ? 'Active' : 'Scheduled'}</p>
                ))}
              </div>
            )}
            {currentMembership.changeRequests[0] ? (
              <div className="mt-6 border-l-4 border-rhyze-gold bg-orange-50 p-4">
                <strong className="block text-xs uppercase tracking-widest">Management review pending</strong>
                <p className="mt-1 text-sm">
                  {currentMembership.changeRequests[0].type === 'CHANGE'
                    ? `Requested change to ${currentMembership.changeRequests[0].requestedProduct?.name || 'another plan'}.`
                    : 'Cancellation requested for the end of the paid billing period.'}
                  {' '}Your current access remains unchanged until management reviews it.
                </p>
              </div>
            ) : (
              <MembershipChangeRequestForm
                membershipId={currentMembership.id}
                replacementPlans={replacementProducts.map(({ id, name }) => ({ id, name }))}
                nextBillingDate={date(currentMembership.currentPeriodEnd)}
              />
            )}
          </>
        ) : (
          <p className="mt-3 text-sm font-bold text-rhyze-black/55">You do not currently have an active Rhyze membership.</p>
        )}
      </section>
      <h2 id="available-plans" className="mt-10 scroll-mt-52 font-display text-4xl tracking-wider">AVAILABLE PLANS</h2>
      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        {orderedProducts.map((product) => {
          const privateAccess = canAccessPrivateMembership(product.slug, searchParams.privatePlan);
          const available = product.isPublic
            ? isProductAvailable(product, now)
            : privateAccess && isProductActiveInWindow(product, now);
          const availabilityMessage = productAvailabilityMessage(product, now);
          const cadence = productCheckoutCadence(product);
          const copy = { ...product, description: removeExpiredRhyze2026PromoCopy(product.description, now) };
          const checkoutTerms = membershipCheckoutTerms(copy);
          const showTerms = checkoutTerms.length > 0 && product.slug === selectedPlan;
          return (
          <article key={product.id} className={product.slug === selectedPlan ? 'border-2 border-rhyze-orange bg-orange-50 p-6 shadow-lg' : 'bg-white p-6'}>
            <h3 className="font-display text-3xl tracking-wider">{planDisplayName(product)}</h3>
            <p className="mt-2 whitespace-pre-line text-sm text-rhyze-black/65">{membershipDisplayDetails(copy).join('\n')}</p>
            {showTerms && (
              <div className="mt-4 border-l-2 border-rhyze-gold pl-3 text-sm">
                <h4 className="font-bold">Before you pay</h4>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {checkoutTerms.map(term => <li key={term}>{term}</li>)}
                </ul>
              </div>
            )}
            <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <strong>${(product.priceCents/100).toFixed(2)} <span className="text-xs font-bold text-rhyze-black/50">{cadence.label}</span></strong>
              {available && checkoutTerms.length > 0 && !showTerms ? (
                <Button href={`/member/membership?plan=${encodeURIComponent(product.slug)}#available-plans`}>Choose Plan</Button>
              ) : available ? (
                <form action={startCheckoutAction} className="grid min-w-0 gap-2 sm:min-w-56">
                  <input type="hidden" name="productId" value={product.id}/>
                  {privateAccess && <input type="hidden" name="privatePlan" value={product.slug} />}
                  {(!isNewIntro(product.id) && (isReferralEligibleProduct(product.kind) || product.kind === 'CLASS_PACK')) && (
                    <label className="grid gap-1 text-[10px] font-black uppercase tracking-widest text-rhyze-black/55">
                      Instructor referral code or promo code <span className="normal-case tracking-normal">{membershipPromoCodeInputHelp(now)} Single-class referrals include a $5 instructor commission.</span>
                      <span className="normal-case tracking-normal">Sale codes: one use per customer per sale. New checkouts must be authorized before closing. Complete Checkout by 30 minutes after the sale closes or your original session expiry if earlier (at most 24 hours). Requests processed too late can fail; deadlines do not extend. Settlement and payment confirmations may arrive later.</span>
                      <input
                        name="referralCode"
                        autoComplete="off"
                        className="min-h-11 border border-rhyze-orange/35 bg-orange-50 px-3 text-sm font-normal uppercase tracking-normal text-rhyze-black"
                      />
                    </label>
                  )}
                  {product.kind === 'INTRO_TRIAL' && <TrialPolicyConsent />}
                  <button className="bg-rhyze-gradient px-4 py-3 text-xs font-black uppercase tracking-widest">Buy securely</button>
                </form>
              ) : (
                <button type="button" disabled className="border border-rhyze-orange/40 bg-rhyze-orange/10 px-4 py-3 text-xs font-black uppercase tracking-widest text-rhyze-coral">
                  {availabilityMessage || 'Currently unavailable'}
                </button>
              )}
            </div>
          </article>
        )})}
      </div>
    </>
  );
}
