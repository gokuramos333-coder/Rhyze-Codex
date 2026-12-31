import type { PrismaClient } from '@prisma/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import { updateClientProfile } from '@/lib/domain/accounts/admin-profile';
import { ClientProfileForm } from '@/components/admin/ClientProfileForm';
import { approvedOwnerEmails } from '@/lib/auth/owner-access';

const date = new Date('2026-12-26T12:00:00Z');
function fixture(profile: Record<string, unknown> | null = null) {
  const actor = {
    role: 'OWNER',
    status: 'ACTIVE',
    email: approvedOwnerEmails()[0],
  };
  const member = {
    role: 'MEMBER',
    status: 'ACTIVE',
    archivedAt: null,
    memberProfile: profile,
  };
  const tx = {
    $queryRaw: vi.fn(),
    user: {
      findUnique: vi.fn(({ where }) => (where.id === 'actor' ? actor : member)),
    },
    memberProfile: {
      updateMany: vi.fn(async () => ({ count: 1 })),
      create: vi.fn(),
    },
    auditLog: { create: vi.fn() },
  };
  const db = {
    ...tx,
    $transaction: async (f: (input: typeof tx) => Promise<unknown>) => f(tx),
  } as unknown as PrismaClient;
  const save = (
    values: Record<string, string>,
    version = profile ? date.toISOString() : 'new',
  ) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(values)) form.set(key, value);
    return updateClientProfile(db, 'actor', 'client', version, form);
  };
  return { tx, db, actor, member, save };
}
describe('client profile controls', () => {
  it('can save an address and phone without a birthday or touching consent and identity', async () => {
    const { save, tx } = fixture();
    expect(
      await save({
        addressLine1: ' 1 Test Ave ',
        phone: '201-555-0100',
        birthdayMonth: '',
        birthdayDay: '',
        email: 'invalid',
        birthdayGiftOptInAt: 'now',
        role: 'OWNER',
      }),
    ).toBeNull();
    expect(tx.memberProfile.create).toHaveBeenCalledWith({
      data: {
        userId: 'client',
        addressLine1: '1 Test Ave',
        phone: '201-555-0100',
      },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'actor',
        entityId: 'client',
        after: { fields: expect.arrayContaining(['phone', 'addressLine1']) },
      }),
    });
    expect(JSON.stringify(tx.auditLog.create.mock.calls)).not.toContain('555');
  });
  it('preserves existing unedited data and accepts February 29', async () => {
    const { save, tx } = fixture({ phone: 'legacy', updatedAt: date });
    expect(
      await save({ phone: 'legacy', birthdayMonth: '2', birthdayDay: '29' }),
    ).toBeNull();
    expect(tx.memberProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: 'client', updatedAt: date },
      data: { dateOfBirth: new Date('2000-02-29T12:00:00.000Z') },
    });
  });
  it('keeps the original year private and unchanged on month/day correction', async () => {
    const { save, tx } = fixture({ updatedAt: date, dateOfBirth: new Date('1987-01-15T12:00:00Z') });
    expect(await save({birthdayMonth:'2',birthdayDay:'29'})).toMatch(/birthday/);
    expect(tx.memberProfile.updateMany).not.toHaveBeenCalled();
    expect(await save({birthdayMonth:'2',birthdayDay:'13'})).toBeNull();
    expect(tx.memberProfile.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { dateOfBirth: new Date('1987-02-13T12:00:00.000Z') } }));
  });
  it('rejects stale or malformed changes before writing', async () => {
    const { tx, save } = fixture({ updatedAt: date });
    expect(await save({ city: 'Long Branch' }, 'new')).toMatch(/changed/);
    expect(await save({ birthdayMonth: '2', birthdayDay: '30' })).toMatch(
      /birthday/,
    );
    expect(await save({ phone: '123' })).toMatch(/phone/);
    expect(await save({ emergencyContactName: 'Example' })).toMatch(
      /emergency/,
    );
    expect(tx.memberProfile.updateMany).not.toHaveBeenCalled();
  });
  it('rejects an unauthorized actor', async () => {
    const { actor, save } = fixture();
    actor.role = 'INSTRUCTOR';
    await expect(save({ city: 'Test' })).rejects.toThrow();
  });
  it.each([
    ['OWNER', 'ACTIVE'],
    ['MEMBER', 'ARCHIVED'],
    ['MEMBER', 'SUSPENDED'],
  ])('rejects %s %s as target for both actions', async (role, status) => {
    const { member, save } = fixture();
    Object.assign(member, { role, status });
    await expect(save({ city: 'Test' })).rejects.toThrow();
  });
  it('exposes contact fields without collecting payment details', () => {
    const html = renderToStaticMarkup(
      <ClientProfileForm profile={null} save={vi.fn()} />,
    );
    for (const k of [
      'phone',
      'addressLine1',
      'addressLine2',
      'postalCode',
      'emergencyContactPhone',
      'birthdayMonth',
      'birthdayDay',
    ])
      expect(html).toContain('name="' + k + '"');
    expect(html).not.toMatch(/cardNumber|cvc|birthdayYear|birthdayGiftOptInAt/);
  });
});
