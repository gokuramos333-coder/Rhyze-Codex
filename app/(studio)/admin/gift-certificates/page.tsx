import Link from 'next/link';
import { ShareGiftLinks } from '@/components/holiday-offers/ShareGiftLinks';
import { site } from '@/lib/site';
import { requireApprovedOwner } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { giftPackages } from '@/components/holiday-offers/packages';
import { markGiftMailed } from './actions';

export default async function AdminGiftCertificates() {
  await requireApprovedOwner();
  const [orders, recent] = await Promise.all([prisma.giftCertificateOrder.findMany({
    where: { status: 'PAID', delivery: { in: ['buyer', 'recipient'] }, mailedAt: null },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
    select: { id: true, paidAt: true, packageId: true, delivery: true, buyerName: true, recipientName: true, street: true, city: true, state: true, zip: true },
  }), prisma.giftCertificateOrder.findMany({
    where: { paidAt: { not: null } },
    orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
    take: 20,
    select: { id: true, buyerName: true, recipientName: true, amountCents: true, status: true, claimedAt: true },
  })]);
  return <main className="space-y-6">
    <h1 className="font-display text-5xl">Gift certificates</h1>
    <ShareGiftLinks baseUrl={process.env.NEXT_PUBLIC_APP_URL || site.url} />
    <Link className="text-rhyze-gold underline" href="/admin/gift-certificates/assist">Help someone redeem a gift</Link>
    <h2 className="font-display text-3xl">Ready to mail</h2>
    {orders.length === 0 && <p>All paid gift certificate mail requests have been fulfilled.</p>}
    {orders.map(order => <article key={order.id} className="space-y-3 rounded-xl border border-white/15 p-5">
      <h3 className="font-bold">{giftPackages.find(item => item.id === order.packageId)?.name || 'Gift certificate'} for {order.recipientName}</h3>
      <p>Purchased by {order.buyerName} on {order.paidAt?.toLocaleDateString('en-US', {timeZone: 'America/New_York'})}.</p>
      <address className="not-italic">Mail to {order.delivery === 'buyer' ? order.buyerName : order.recipientName}<br />
        {order.street}<br />{order.city}, {order.state} {order.zip}</address>
      <div className="flex flex-wrap items-center gap-5">
        <a className="text-rhyze-gold underline" href={`/api/admin/gift-certificates/${order.id}/certificate`}>Download printable certificate</a>
        <form action={markGiftMailed}><input type="hidden" name="orderId" value={order.id} />
          <button className="rounded border px-4 py-2" type="submit">Mark as mailed</button>
        </form>
      </div>
    </article>)}
    <h2 className="font-display text-3xl">Recent gift purchases</h2>
    {recent.length === 0 ? <p>No paid gifts yet.</p> : <ul className="divide-y divide-white/15">
      {recent.map(order => <li key={order.id} className="py-3">
        <strong>{order.buyerName}</strong> for {order.recipientName} · ${(order.amountCents / 100).toFixed(2)} ·{' '}
        {order.status === 'HOLD' ? 'On hold' : order.claimedAt ? 'Redeemed' : 'Paid'}
      </li>)}
    </ul>}
  </main>;
}
