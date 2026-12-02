import Link from 'next/link';
import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { ClaimGiftForm } from '@/components/holiday-offers/ClaimGiftForm';
import { GiftCreditList } from '@/components/member/GiftCreditList';
import { isPurchasedGiftAccount } from '@/lib/domain/credits/gift-credit';
import { giftPackageName } from '@/lib/gift-certificates/redemption';

export default async function MyGiftCertificates() {
  const user = await requireArea('member');
  const [accounts, orders] = await Promise.all([
    prisma.creditAccount.findMany({ where: { userId: user.id, id: { startsWith: 'gift-credit:' } }, include: { entries: { select: { quantity: true, type: true, reason: true } } } }),
    prisma.giftCertificateOrder.findMany({ where: { claimedById: user.id, studioCreditCents: { gt: 0 }, status: 'PAID' }, select: { id: true, packageId: true, studioCreditCents: true } }),
  ]);
  return <>
    <h1 className="font-display text-5xl tracking-wide">Redeem a gift certificate</h1>
    <section className="mt-6 border-t-4 border-rhyze-gold bg-white p-6">
      <p>Enter the code from your certificate. The cell number on <Link href="/member/profile" className="underline">your profile</Link> should match the number the buyer provided. The studio can help if your number has changed.</p>
      <ClaimGiftForm />
    </section>
    <GiftCreditList accounts={accounts.filter(isPurchasedGiftAccount)} now={new Date()} />
    {orders.length > 0 && <section className="mt-5 bg-white p-5"><h2 className="font-display text-3xl">Your studio credit</h2>
      {orders.map(order => <p key={order.id}>{giftPackageName(order.packageId)} · ${(order.studioCreditCents / 100).toFixed(2)} available</p>)}
      <p className="mt-2 text-sm">Ask the front desk to apply this balance to a studio purchase. Your studio credit has no expiration.</p>
    </section>}
    <Link href="/schedule" className="mt-5 inline-block font-bold underline">Find a class or event</Link>
  </>;
}
