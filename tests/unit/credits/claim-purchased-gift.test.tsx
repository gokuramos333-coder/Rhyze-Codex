// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ claim: vi.fn() }));
vi.mock('@/app/(portal)/member/gift-certificates/actions', () => ({ memberGiftClaim: mock.claim, staffGiftClaim: mock.claim }));
import { ClaimGiftForm } from '@/components/holiday-offers/ClaimGiftForm';
afterEach(cleanup);
it('retains the private certificate code until dates are reviewed and confirmed', async () => {
  mock.claim.mockResolvedValueOnce({ preview: { packageName: 'Studio Sampler', classes: 4, events: 2, dollars: '120.00', endLabel: 'February 2, 2027', confirmation: 'fixture' } }).mockResolvedValueOnce({ done: true });
  render(<ClaimGiftForm />);
  fireEvent.change(screen.getByLabelText('Certificate code'), { target: { value: 'RZ-test-code' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review my gift' }));
  await screen.findByText(/February 2, 2027/);
  expect((screen.getByLabelText('Certificate code') as HTMLInputElement).value).toBe('RZ-test-code');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and claim gift' }));
  await screen.findByRole('status');
  const form = mock.claim.mock.calls[1][1] as FormData;
  expect(form.get('code')).toBe('RZ-test-code');
  expect(form.get('confirmation')).toBe('fixture');
});
