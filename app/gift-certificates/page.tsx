import { auth } from '@/auth';
import { GiftOffers } from '@/components/holiday-offers/GiftOffers';

export const metadata = { title: 'Gift Certificates', alternates: { canonical: '/gift-certificates' } };

export default async function GiftCertificatesPage({ searchParams }: { searchParams: Promise<{ purchase?: string; gift?: string }> }) {
  const [session, params] = await Promise.all([auth(), searchParams]);
  return <GiftOffers signedIn={Boolean(session?.user)} purchase={params.purchase} requestedGift={params.gift} />;
}
