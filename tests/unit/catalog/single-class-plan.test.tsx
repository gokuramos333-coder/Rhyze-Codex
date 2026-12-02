// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PricingCards } from '@/components/sections/PricingCards';
import SignUpPage from '@/app/(auth)/sign-up/page';
import MemberMembershipPage from '@/app/(portal)/member/membership/page';
import { startCheckoutAction } from '@/app/(portal)/member/membership/actions';

const { auth, requireArea, createSession, db } = vi.hoisted(() => ({
  auth: vi.fn(),
  requireArea: vi.fn(),
  createSession: vi.fn(),
  db: {
    product: { findMany: vi.fn(), findFirst: vi.fn() },
    membership: { findMany: vi.fn() },
    creditAccount: { findMany: vi.fn() },
    booking: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    waiverVersion: { findFirst: vi.fn() },
    waiverAcceptance: { findUnique: vi.fn() },
    purchase: { create: vi.fn(), update: vi.fn() },
  },
}));
vi.mock('@/auth', () => ({ auth }));
vi.mock('@/lib/auth/session', () => ({ requireArea }));
vi.mock('@/lib/db/prisma', () => ({ prisma: db }));
vi.mock('@/lib/payments/stripe', () => ({
  stripeIsConfigured: () => true,
  getStripe: () => ({ checkout: { sessions: { create: createSession } } }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw Error('redirect:' + url); },
}));

const product = {
  id: 'standard-single', slug: 'drop-in', name: 'Single Class', kind: 'DROP_IN',
  priceCents: 2500, billingInterval: 'ONE_TIME', includedCredits: 1, isUnlimited: false,
  description: 'One standard class credit for any eligible Rhyze class.', cancellationPolicy: null,
  isActive: true, isPublic: true, alwaysAvailable: true, availabilityStart: null, availabilityEnd: null,
  displayOrder: 40, stripePriceId: null,
};
const member = { id: 'single-class-member', email: 'member@example.test' };
const destination = '/member/membership?plan=drop-in#available-plans';

beforeEach(() => {
  db.product.findMany.mockImplementation(async ({ where }) =>
    where.kind?.not === 'DROP_IN' ? [] : [product]);
  db.product.findFirst.mockImplementation(async ({ where }) => where.id === product.id ? product : null);
  requireArea.mockResolvedValue(member);
  db.membership.findMany.mockResolvedValue([]);
  db.creditAccount.findMany.mockResolvedValue([]);
  db.booking.findFirst.mockResolvedValue(null);
  db.user.findUnique.mockResolvedValue({ stripeCustomerId: null, memberships: [] });
  db.waiverVersion.findFirst.mockResolvedValue({ id: 'waiver' });
  db.waiverAcceptance.findUnique.mockResolvedValue({ id: 'accepted' });
  db.purchase.create.mockResolvedValue({ id: 'purchase' });
  createSession.mockResolvedValue({ id: 'session', url: 'https://checkout.example.test/single' });
});
afterEach(cleanup);

it('shows the remaining single credit and its inclusive New York date among historic purchases', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-30T20:00:00Z'));
  const paidAt = new Date('2026-02-01T02:00:00Z'); // January 31 in New York.
  const purchase = { product, status: 'PAID', paidAt, refundedAmountCents: 0 };
  const credit = { label: 'Single Class', validFrom: paidAt, validUntil: null, isUnlimited: false,
    sourcePurchase: purchase, entries: [{ quantity: 1 }] };
  db.creditAccount.findMany.mockResolvedValue([
    { id: 'current', ...credit },
    { id: 'expired', ...credit, sourcePurchase: { ...purchase, paidAt: new Date('2026-01-29T18:00Z') } },
    { id: 'spent', ...credit, entries: [{ quantity: 1 }, { quantity: -1 }] },
    { id: 'refunded', ...credit, sourcePurchase: { ...purchase, status: 'REFUNDED', refundedAmountCents: 2500 } },
  ]);
  try {
    render(await MemberMembershipPage({ searchParams: Promise.resolve({}) }));
    const balance = screen.getByText('Available class credits').parentElement!;
    expect(within(balance).getByText('1')).toBeTruthy();
    expect(within(balance).getAllByText(/Apr 30, 2026/)).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

describe('public single-class purchase', () => {
  it('carries the $25 single-class selection through guest signup', async () => {
    auth.mockResolvedValue(null);
    const comparison = render(await PricingCards());
    const card = within(screen.getByRole('article'));
    expect(card.getByText('$25')).toBeTruthy();
    expect(card.getByText(/one.time/i)).toBeTruthy();
    expect(card.getByText(/expires 3 months from the date of purchase/i)).toBeTruthy();
    const href = new URL(card.getByRole('link', { name: /buy a single class/i }).getAttribute('href')!, 'https://example.test');
    expect(href.pathname).toBe('/sign-up');
    expect(href.searchParams.get('plan')).toBe('drop-in');
    expect(href.searchParams.get('callbackUrl')).toBe(destination);
    comparison.unmount();
    render(await SignUpPage({ searchParams: Promise.resolve(Object.fromEntries(href.searchParams)) }));
    const form = screen.getByRole('button', { name: /Create My Rhyze/ }).closest('form')!;
    expect(new FormData(form).get('callbackUrl')).toBe(destination);
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
      '/sign-in?callbackUrl=' + encodeURIComponent(destination),
    );
  });

  it('takes a signed-in intro comparison visitor to a one-time $25 checkout for a class they choose later', async () => {
    auth.mockResolvedValue({ user: member });
    const comparison = render(await PricingCards({ variant: 'intro-page' }));
    const link = screen.getByRole('link', { name: /buy a single class/i });
    expect(link.getAttribute('href')).toBe(destination);
    const selected = new URL(link.getAttribute('href')!, 'https://example.test').searchParams.get('plan')!;
    comparison.unmount();
    render(await MemberMembershipPage({ searchParams: Promise.resolve({ plan: selected }) }));
    const card = within(screen.getByRole('article'));
    expect(card.getByText(/expires 3 months from the date of purchase/i)).toBeTruthy();
    const form = card.getByRole('button', { name: /buy securely/i }).closest('form')!;
    await expect(startCheckoutAction(new FormData(form))).rejects.toThrow('redirect:https://checkout.example.test/single');
    expect(db.purchase.create).toHaveBeenCalledWith({ data: {
      userId: member.id, productId: product.id, amountCents: 2500, discountCents: 0,
    } });
    const checkout = createSession.mock.calls[0][0];
    expect(checkout.mode).toBe('payment');
    expect(checkout.line_items).toMatchObject([{ quantity: 1, price_data: { currency: 'usd', unit_amount: 2500, product_data: { description: expect.stringMatching(/expires 3 months from the date of purchase/i) } } }]);
    expect(checkout.subscription_data).toBeUndefined();
    expect(checkout.metadata).not.toHaveProperty('occurrenceId');
  });
});
