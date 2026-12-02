import { applySingleClassCreditWindows } from '@/lib/domain/credits/single-class-credit';
import { legacyTrialExpiry, type LegacyTrialExpiry } from './legacy-trial-access';
import type { Prisma } from '@prisma/client';
import { bookableCreditStart, introAccountAllows } from './two-week-intro';
import { evaluateIntroTrialBooking } from './intro-trial-rules';
import { giftCreditAllowsOccurrence, isSelectableGiftAccount } from '@/lib/domain/credits/gift-credit';
import { occurrenceDurationMinutes } from '@/lib/domain/schedule/occurrence-management';
import { currentCreditProduct } from '@/lib/domain/credits/current-credit-product';
import { availableMembershipCredits } from '@/lib/domain/credits/membership-renewal';
import { vipCreditAccountCanBook } from '@/lib/domain/credits/vip-access';
import { prioritizeMemberEventCredits } from './member-event-credits';
import { vipRenewalReservation, type RenewalMembership } from './vip-renewal-reservation';
import { complimentaryStandardAccessCanBook, creditAccountCanBook, creditKindAllowsOccurrence, standardSingleClassCreditCanBook } from './booking-rules';
import { singleEventCreditCovers } from '@/lib/payments/special-event-credit';

type Occurrence = { id: string; startAt: Date; endAt: Date; template: { isEvent: boolean; name: string; slug: string }; instructor: { name: string | null } | null };

export async function memberTrialForBooking(tx: Prisma.TransactionClient, userId: string, occurrence: Pick<Occurrence, 'startAt'> & { template: { isEvent: boolean } }, now: Date, expiry: LegacyTrialExpiry) {
  const trial = await tx.membership.findFirst({
    where: {
      userId,
      id: { notIn: [...expiry.memberships.keys()] },
      status: { in: ['TRIALING', 'ACTIVE'] },
      product: { kind: 'INTRO_TRIAL' },
    },
    orderBy: { createdAt: 'desc' },
  });
  const firstTrialBooking = trial && !trial.activatedAt
    ? await tx.booking.findFirst({
        where: {
          userId,
          status: { in: ['CONFIRMED', 'ATTENDED'] },
          occurrence: { template: { isEvent: false } },
          policySnapshot: { path: ['accessType'], equals: 'INTRO_TRIAL' },
        },
        include: { occurrence: { select: { startAt: true } } },
        orderBy: { occurrence: { startAt: 'asc' } },
      })
    : null;
  const trialActivationAt = trial?.activatedAt ?? firstTrialBooking?.occurrence.startAt ?? null;
  const trialAccess = trial
    ? evaluateIntroTrialBooking({
        activatedAt: trialActivationAt,
        occurrenceStartsAt: occurrence.startAt,
        now,
        isEvent: occurrence.template.isEvent,
      })
    : null;
  return { trial, trialAccess };
}

export async function memberBookingAccess(tx: Prisma.TransactionClient, userId: string, occurrence: Occurrence, now: Date,
  memberships: RenewalMembership[], specialEvent: boolean) {
  const accounts = await tx.creditAccount.findMany({
    where: {
      userId,
      AND: [bookableCreditStart(now)],
      OR: [{ validUntil: null }, { validUntil: { gt: now } }],
    },
    include: {
      entries: true,
      sourcePurchase: {
        include: {
          membership: { select: { id: true, status: true, product: true } },
          product: { select: { includedCredits: true, kind: true, customPlanType: true } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });
  const expiry = await legacyTrialExpiry(tx, userId, now, memberships, accounts, occurrence.startAt);
  const { trial, trialAccess } = await memberTrialForBooking(tx, userId, occurrence, now, expiry);
  const eligible = prioritizeMemberEventCredits(applySingleClassCreditWindows(accounts, now), occurrence.template).filter(
    (item) => {
      if (expiry.creditAccounts.has(item.id)) return false;
      if (specialEvent && !singleEventCreditCovers(item, now, occurrence.startAt)) return false;
      const productKind = currentCreditProduct(item)?.kind ?? null;
      const validEventAccess = creditKindAllowsOccurrence({
        label: item.label, isUnlimited: item.isUnlimited, slug: occurrence.template.slug,
        occurrenceStartsAt: occurrence.startAt, now, validFrom: item.validFrom, validUntil: item.validUntil,
        sourceProductKind: productKind,
        isEvent: occurrence.template.isEvent,
        className: occurrence.template.name,
        instructorName: occurrence.instructor?.name,
      });
      const isSingleClassCredit = productKind === 'DROP_IN';
      const validIntroTrialCredit = productKind !== 'INTRO_TRIAL' || (trialAccess?.allowed === true && item.sourcePurchaseId === trial?.purchaseId);
      const productAllowsOccurrence = complimentaryStandardAccessCanBook({
        customPlanType: currentCreditProduct(item)?.customPlanType,
        isEvent: occurrence.template.isEvent,
        durationMinutes: occurrenceDurationMinutes(occurrence),
      });
      const validSingleClassCredit = !isSingleClassCredit || standardSingleClassCreditCanBook({
        productKind,
        paidAt: item.sourcePurchase?.paidAt,
        purchasePolicy: item.sourcePurchase?.policyAcceptance,
        purchaseStatus: item.sourcePurchase?.status,
        refundedAmountCents: item.sourcePurchase?.refundedAmountCents,
        occurrenceId: occurrence.id,
        occurrenceStartsAt: occurrence.startAt,
        isEvent: occurrence.template.isEvent,
        validUntil: item.validUntil,
      });
      return (
        introAccountAllows(item, occurrence.startAt, occurrence.template.isEvent) &&
        giftCreditAllowsOccurrence(item, now, occurrence.startAt, occurrence.template) &&
        productAllowsOccurrence &&
        validEventAccess &&
        creditAccountCanBook({ membershipStatus: item.sourcePurchase?.membership?.status ?? null }) &&
        (vipCreditAccountCanBook({ account: item, memberships, now, occurrenceStartsAt: occurrence.startAt }) ||
          vipRenewalReservation({ account: item, memberships, now, occurrenceStartsAt: occurrence.startAt, isEvent: occurrence.template.isEvent })) &&
        validSingleClassCredit &&
        validIntroTrialCredit &&
        (item.isUnlimited ||
          availableMembershipCredits({
            entries: item.entries,
            includedCredits: currentCreditProduct(item)?.includedCredits ?? null,
          }) > 0)
      );
    },
  );
  if (eligible.some(isSelectableGiftAccount)) eligible.sort((a, b) => Number(b.isUnlimited) - Number(a.isUnlimited) ||
    (a.validUntil?.getTime() ?? Infinity) - (b.validUntil?.getTime() ?? Infinity));
  return { eligible, trial, trialAccess };
}
