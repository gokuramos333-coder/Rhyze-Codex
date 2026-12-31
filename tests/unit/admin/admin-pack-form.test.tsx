// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AdminClassPackCheckoutForm } from '@/components/admin/AdminClassPackCheckoutForm';
afterEach(cleanup);
it('defaults to public price and shows an exact one-time personal quote with no monthly fields', () => {
  render(
    <AdminClassPackCheckoutForm userId="fictional" clientName="Fictional Client" action={vi.fn()} />,
  );
  expect(screen.getByText('Final one-time payment: $179.00')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Optional discount'), { target: { value: 'percent' } });
  fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '20' } });
  fireEvent.change(screen.getByLabelText('Discount reason'), { target: { value: 'Fictional offer' } });
  expect(screen.getByText('Final one-time payment: $143.20')).toBeTruthy();
  expect(screen.getByText(/Discount: \$35.80/)).toBeTruthy();
  expect(document.querySelector('[name="monthlyPrice"]')).toBeNull();
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
});
it('blocks invalid offers, clears offer on full-price selection and submits the exact product and client', () => {
  const { container } = render(
    <AdminClassPackCheckoutForm userId="fictional" clientName="Fictional Client" action={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText('Optional discount'), { target: { value: 'amount' } });
  fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '179' } });
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Optional discount'), { target: { value: 'none' } });
  expect(screen.getByText('Final one-time payment: $179.00')).toBeTruthy();
  const f = new FormData(container.querySelector('form')!);
  expect(f.get('productId')).toBe('product-eight-class-pack-2026');
  expect(f.get('userId')).toBe('fictional');
  expect(f.get('packDiscountValue')).toBeNull();
});
it('copies the verified link without submitting a second time', async () => {
  const url = 'https://checkout.stripe.com/fictional';
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const action = vi.fn().mockResolvedValue({ url });
  render(
    <AdminClassPackCheckoutForm userId="fictional" clientName="Fictional Client" action={action} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create payment link' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Copy payment link' }));
  await screen.findByText(/Copied/);
  expect(writeText).toHaveBeenCalledWith(url);
  expect(action).toHaveBeenCalledTimes(1);
  expect((screen.getByLabelText('Optional discount') as HTMLSelectElement).matches(':disabled')).toBe(
    true,
  );
});
import { AdminMembershipStartForm } from '@/components/admin/AdminMembershipStartForm';
import { AdminMembershipChangeForm } from '@/components/admin/AdminMembershipChangeForm';
import { ADMIN_EIGHT_PACK_ID } from '@/lib/domain/memberships/admin-pack-quote';
it.each([true, false])(
  'selects a one-time pack inside the existing paid selector (current plan %s)',
  async (active) => {
    const pack = {
      clientName: 'Test Client',
      action: vi.fn(async (_: FormData) => ({ url: 'https://checkout.stripe.com/example' })),
    };
    const products = [{ id: 'vip', name: 'VIP', priceCents: 22200, stripePriceId: 'price_test' }];
    const recurring = vi.fn();
    const { container } = render(
      active ? (
        <AdminMembershipChangeForm
          pack={pack}
          products={products}
          userId="test"
          membershipId="existing"
          currentProductId="vip"
          today="2026-12-30"
          renewalAt=""
          quoteAction={recurring}
          confirmAction={recurring}
        />
      ) : (
        <AdminMembershipStartForm
          pack={pack}
          products={products}
          userId="test"
          checkoutAction={recurring}
          assignmentAction={recurring}
          minimumEndDate="2027-01-01"
        />
      ),
    );
    if (active) container.querySelector('details')!.open = true;
    const select = () => container.querySelector('select[name=productId]')!;
    expect(container.querySelectorAll('option[value="' + ADMIN_EIGHT_PACK_ID + '"]')).toHaveLength(1);
    expect(screen.queryByText('Create payment link')).toBeNull();
    expect(select().textContent).toContain('VIP');
    fireEvent.change(select(), { target: { value: ADMIN_EIGHT_PACK_ID } });
    expect(select().textContent).toContain('VIP');
    fireEvent.change(screen.getByLabelText('Optional discount'), { target: { value: 'percent' } });
    fireEvent.change(screen.getByLabelText('Discount value'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Discount reason'), { target: { value: 'Special offer' } });
    expect(screen.getByText('Final one-time payment: $143.20')).toBeTruthy();
    fireEvent.click(screen.getByText('Create payment link'));
    await screen.findByText('Copy payment link');
    expect(pack.action.mock.calls[0][0].get('productId')).toBe(ADMIN_EIGHT_PACK_ID);
    expect(pack.action.mock.calls[0][0].get('membershipId')).toBeNull();
    expect(recurring).not.toHaveBeenCalled();
  },
);
