import { expect, it, vi } from 'vitest';
import { startAdminMembershipCheckout } from '@/lib/domain/memberships/admin-membership-checkout';
const product = {
  id: 'product-eight-class-pack-2026',
  name: '8-Class Pack',
  kind: 'CLASS_PACK' as const,
  billingInterval: 'ONE_TIME' as const,
  isActive: true,
  stripePriceId: 'stale_recurring_price',
  priceCents: 17900,
  includedCredits: 8,
  isUnlimited: false,
};
const input = { clientId: 'fictional', productId: product.id, origin: 'https://example.test' };
function deps() {
  const createCheckoutSession = vi
    .fn()
    .mockResolvedValue({ id: 'cs_fictional', url: 'https://checkout.stripe.com/fictional' });
  const retrieveCheckoutSession = vi.fn(async (id: string) => {
    const params = createCheckoutSession.mock.calls[0][0];
    return {
      ...params,
      id,
      url: 'https://checkout.stripe.com/fictional',
      status: 'open',
      payment_status: 'unpaid',
      amount_total: params.line_items[0].price_data.unit_amount,
      currency: 'usd',
    };
  });
  return {
    findClient: vi
      .fn()
      .mockResolvedValue({
        id: 'fictional',
        name: 'Fictional Client',
        email: 'fictional@example.test',
        stripeCustomerId: null,
      }),
    findProduct: vi.fn().mockResolvedValue(product),
    hasCurrentMembership: vi.fn().mockResolvedValue(true),
    createPurchase: vi.fn().mockResolvedValue({ id: 'purchase' }),
    createCheckoutSession,
    retrieveCheckoutSession,
    saveCheckoutSession: vi.fn(),
    failPurchase: vi.fn(),
  };
}
it('offers an independent full-price one-time pack despite a current membership, ignoring stale recurring prices', async () => {
  const d = deps();
  await startAdminMembershipCheckout(input, d);
  const payload = d.createCheckoutSession.mock.calls[0][0];
  expect(payload).toMatchObject({
    mode: 'payment',
    line_items: [
      {
        quantity: 1,
        price_data: { currency: 'usd', unit_amount: 17900, product_data: { name: '8-Class Pack' } },
      },
    ],
  });
  expect(payload).not.toHaveProperty('subscription_data');
  expect(payload).not.toHaveProperty('discounts');
  expect(d.createPurchase).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 17900 }));
});
it('records a personal 20 percent offer without changing the public product', async () => {
  const d = deps();
  await startAdminMembershipCheckout(
    {
      ...input,
      packDiscountType: 'percent',
      packDiscountValue: '20',
      discountReason: 'Fictional special offer',
    },
    d,
  );
  expect(d.createPurchase).toHaveBeenCalledWith(
    expect.objectContaining({
      amountCents: 14320,
      policyAcceptance: expect.objectContaining({
        adminPackQuote: expect.objectContaining({
          listCents: 17900,
          amountCents: 14320,
          discountCents: 3580,
          reason: 'Fictional special offer',
          credits: 8,
        }),
      }),
    }),
  );
  expect(d.createCheckoutSession.mock.calls[0][0]).toMatchObject({
    line_items: [{ quantity: 1, price_data: { unit_amount: 14320 } }],
  });
  expect(product.priceCents).toBe(17900);
});
it.each(['-1', '0', '100', 'abc', '20.123'])(
  'rejects unsafe discount percent %s before purchase',
  async (value) => {
    const d = deps();
    await expect(
      startAdminMembershipCheckout(
        { ...input, packDiscountType: 'percent', packDiscountValue: value, discountReason: 'Offer' },
        d,
      ),
    ).rejects.toThrow();
    expect(d.createPurchase).not.toHaveBeenCalled();
  },
);
it('requires a reason for discount and rejects recurring pricing on packs', async () => {
  for (const extra of [
    { packDiscountType: 'amount', packDiscountValue: '35.80' },
    { monthlyPrice: '143.20' },
  ]) {
    const d = deps();
    await expect(startAdminMembershipCheckout({ ...input, ...extra }, d)).rejects.toThrow();
    expect(d.createPurchase).not.toHaveBeenCalled();
  }
});
it('retains unknown provider attempts instead of marking failed', async () => {
  const d = deps();
  d.createCheckoutSession.mockRejectedValue(Error('timeout'));
  await expect(startAdminMembershipCheckout(input, d)).rejects.toThrow('could not be verified');
  expect(d.failPurchase).not.toHaveBeenCalled();
});
