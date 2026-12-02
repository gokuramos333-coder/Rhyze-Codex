import { PricingCards } from '@/components/sections/PricingCards';
import { auth } from '@/auth';
import { IntroOffers } from '@/components/holiday-offers/IntroOffers';

export const metadata = { title: 'Intro Offers' };

export default async function IntroOffersPage() {
  const session = await auth();
  return (
    <IntroOffers signedIn={Boolean(session?.user?.id)}>
      <div className="bg-rhyze-black py-10"><div className="offer-wrap"><PricingCards variant="intro-page" /></div></div>
    </IntroOffers>
  );
}
