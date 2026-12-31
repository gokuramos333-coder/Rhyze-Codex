import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('loads the exact active pack and exposes its paid form outside the no-membership gate', () => {
  const s = readFileSync('app/(studio)/admin/members/[userId]/page.tsx', 'utf8');
  expect(s).toContain(
    "isApprovedOwner({ ...actor, status: 'ACTIVE' }) && membershipProducts.some(isAdminEightPack)",
  );
  expect(s).toContain('id: ADMIN_EIGHT_PACK_ID');
  expect(s).toContain('action={createAdminPackLinkAction}');
  const start = s.indexOf('<AdminClassPackCheckoutForm');
  expect(start).toBeGreaterThan(s.indexOf('title="MEMBERSHIPS"'));
  expect(start).toBeLessThan(s.indexOf('{!hasQualifyingMembership && ('));
  expect(s).toContain(
    'products={membershipProducts.filter(product => product.id !== ADMIN_EIGHT_PACK_ID)}',
  );
});
