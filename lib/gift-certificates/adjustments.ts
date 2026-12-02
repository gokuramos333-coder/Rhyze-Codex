import type {
  PaymentRecord,
  PaymentRecordStatus,
  Prisma,
} from '@prisma/client';
import type Stripe from 'stripe';
import { retainedIntentWhere } from '@/lib/payments/event-capture-evidence';

export const extraGiftAdjustmentTypes = [
  'refund.failed',
  'charge.dispute.funds_reinstated',
  'charge.dispute.funds_withdrawn',
];

type Adjustment = { id: string; type: string; payload: Prisma.JsonValue };
type Observation = {
  terminal: boolean;
  time: number;
  status: string;
  amount: number;
};

function latest(map: Map<string, Observation>, id: string, next: Observation) {
  const prev = map.get(id);
  // For one provider object terminal evidence wins over an older pending event
  // even if delivered last or created during the same one-second timestamp.
  if (
    !prev ||
    (next.terminal && !prev.terminal) ||
    (next.terminal === prev.terminal && next.time >= prev.time)
  )
    map.set(id, next);
}

type ProviderAdjustment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  payment_intent: string;
};
type ProviderReceipt = {
  reconciledAt: string;
  data: {
    object: {
      id: string;
      paid: boolean;
      captured: boolean;
      amount: number;
      currency: string;
      amount_refunded: number;
      payment_intent: string;
      refunds: { data: ProviderAdjustment[] };
      disputes: { data: ProviderAdjustment[] };
    };
  };
};

function fromReceipt(
  row: Adjustment,
  intent: string,
  amount: number,
): Adjustment[] {
  const receipt = row.payload as unknown as ProviderReceipt;
  const charge = receipt.data?.object;
  if (
    !charge?.paid ||
    !charge.captured ||
    charge.amount !== amount ||
    charge.currency !== 'usd' ||
    charge.payment_intent !== intent
  )
    return [];
  const objects = [
    { ...charge, object: 'charge' },
    ...charge.refunds.data
      .filter((item) => item.payment_intent === intent)
      .map((r) => ({ ...r, object: 'refund' })),
    ...charge.disputes.data
      .filter((item) => item.payment_intent === intent)
      .map((d) => ({ ...d, object: 'dispute' })),
  ];
  return objects.map((object) => ({
    id: object.id,
    type: object.object,
    payload: {
      created: new Date(receipt.reconciledAt).getTime() / 1000,
      data: { object },
    },
  }));
}

export function giftAdjustmentBalance(
  adjustments: Adjustment[],
  amountCents: number,
  payment: Pick<PaymentRecord, 'status' | 'refundedAmountCents'> | null,
) {
  let cumulative = payment?.refundedAmountCents || 0;
  const refunds = new Map<string, Observation>();
  const disputes = new Map<string, Observation>();
  for (const row of adjustments) {
    const event = row.payload as unknown as Stripe.Event;
    const object = event.data.object as
      | Stripe.Refund
      | Stripe.Dispute
      | Stripe.Charge;
    if (object.currency !== 'usd') continue;
    if (
      object.object === 'charge' &&
      object.amount === amountCents &&
      Number.isSafeInteger(object.amount_refunded)
    ) {
      cumulative = Math.max(cumulative, object.amount_refunded);
    }
    if (object.object === 'refund' && Number.isSafeInteger(object.amount)) {
      const status = object.status || 'pending';
      latest(refunds, object.id, {
        time: event.created,
        terminal: ['failed', 'canceled', 'succeeded'].includes(status),
        amount: object.amount,
        status,
      });
    }
    if (object.object === 'dispute') {
      const status = object.status || 'needs_response';
      latest(disputes, object.id, {
        time: event.created,
        terminal: ['lost', 'won', 'warning_closed', 'prevented'].includes(
          status,
        ),
        amount: object.amount,
        status,
      });
    }
  }
  let settledRefunds = 0;
  let pendingRefund = false;
  for (const refund of refunds.values()) {
    if (refund.status === 'succeeded') settledRefunds += refund.amount;
    if (!refund.terminal) pendingRefund = true;
  }
  const refundedAmountCents = Math.max(cumulative, settledRefunds);
  if (refundedAmountCents > amountCents)
    throw Error('Gift refund exceeds original purchase.');
  const disputed = disputes.size
    ? Array.from(disputes.values()).some(
        (d) => !['won', 'warning_closed', 'prevented'].includes(d.status),
      )
    : payment?.status === 'DISPUTED';
  let status: PaymentRecordStatus = 'SUCCEEDED';
  if (disputed) status = 'DISPUTED';
  else if (refundedAmountCents)
    status =
      refundedAmountCents === amountCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
  else if (payment?.status === 'FAILED') status = 'FAILED';
  return {
    status,
    refundedAmountCents,
    held: pendingRefund || status !== 'SUCCEEDED',
  };
}

export async function loadGiftAdjustments(
  tx: Prisma.TransactionClient,
  intent: string,
  amountCents: number,
  payment: Pick<PaymentRecord, 'status' | 'refundedAmountCents'> | null,
) {
  const events = await tx.stripeEvent.findMany({
    where: {
      OR: [
        retainedIntentWhere(intent, extraGiftAdjustmentTypes),
        {
          type: 'rhyze.payment.reconciled',
          error: null,
          payload: {
            path: ['data', 'object', 'payment_intent'],
            equals: intent,
          },
        },
      ],
    },
    select: { id: true, type: true, payload: true },
  });
  const observations = events.flatMap((event) =>
    event.type === 'rhyze.payment.reconciled'
      ? fromReceipt(event, intent, amountCents)
      : [event],
  );
  return giftAdjustmentBalance(observations, amountCents, payment);
}
