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
