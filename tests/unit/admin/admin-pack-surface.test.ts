import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('loads the exact active pack and shares its option with both paid selectors', () => {
  const s = readFileSync('app/(studio)/admin/members/[userId]/page.tsx', 'utf8');
  expect(s).toContain(
    "isApprovedOwner({ ...actor, status: 'ACTIVE' }) && membershipProducts.some(isAdminEightPack)",
  );
  expect(s).toContain('id: ADMIN_EIGHT_PACK_ID');
  expect(s).toContain('action: createAdminPackLinkAction');
  expect(s).not.toContain('<AdminClassPackCheckoutForm');
  expect(s).toContain('<AdminMembershipStartForm pack={packOption}');
  expect(s).toContain('<AdminMembershipChangeForm pack={packOption}');
  expect(s).toContain(
    'products={membershipProducts.filter(product => product.id !== ADMIN_EIGHT_PACK_ID)}',
  );
});
