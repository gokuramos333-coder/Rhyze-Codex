import { requireArea } from '@/lib/auth/session';
import { prisma } from '@/lib/db/prisma';
import { ClaimGiftForm } from '@/components/holiday-offers/ClaimGiftForm';
import { giftPackageName } from '@/lib/gift-certificates/redemption';
import { spendStudioCreditAction } from './actions';

export default async function AssistGiftRecipient({ searchParams }: { searchParams: Promise<{ notice?: string; email?: string }> }) {
  await requireArea('admin');
  const { notice, email } = await searchParams;
  const balances = email ? await prisma.giftCertificateOrder.findMany({ where: {
    status: 'PAID', studioCreditCents: { gt: 0 }, claimedBy: { email: email.trim().toLowerCase() },
  }, select: { id: true, packageId: true, studioCreditCents: true, claimedBy: { select: { id: true, name: true, email: true } } } }) : [];
  return <main className="grid gap-6">
    <h1 className="font-display text-5xl">Gift certificate assistance</h1>
    {notice && <p role="status" className="border-l-4 border-rhyze-gold p-3">{notice}</p>}
    <section className="bg-white p-5">
      <h2 className="font-display text-3xl">Help a recipient claim</h2>
      <p>Verify the intended recipient using the buyer’s or recipient’s contact details on the paid order. Confirm the account email with the recipient before activating.</p>
      <ClaimGiftForm staff />
    </section>
    <section className="bg-white p-5">
      <h2 className="font-display text-3xl">Apply studio credit to a sale</h2>
      <p>Find the recipient’s available dollar balance. Enter the amount applied and the receipt reference from the studio sale.</p>
      <form className="mt-4 flex flex-wrap gap-3"><label>Recipient account email <input type="email" name="email" required defaultValue={email} className="border p-2" /></label><button className="bg-rhyze-gold px-4 font-bold">Find balance</button></form>
      {email && balances.length === 0 && <p className="mt-3">No available dollar balance for that account.</p>}
      {balances.map(order => order.claimedBy && <form key={order.id} action={spendStudioCreditAction} className="mt-4 grid max-w-md gap-3 border-l-4 border-rhyze-gold p-4">
        <strong>{order.claimedBy.name || order.claimedBy.email} · {giftPackageName(order.packageId)} · ${(order.studioCreditCents / 100).toFixed(2)} available</strong>
        <input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="memberId" value={order.claimedBy.id} />
        <label>Amount to apply ($)<input className="block border p-2" name="amount" type="number" step=".01" min=".01" max={order.studioCreditCents / 100} required /></label>
        <label>Studio sale or receipt reference<input className="block border p-2" name="receipt" minLength={3} maxLength={80} required /></label>
        <button className="min-h-12 bg-rhyze-gold px-4 font-bold">Apply studio credit</button>
      </form>)}
    </section>
  </main>;
}
