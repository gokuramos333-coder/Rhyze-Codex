import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Header } from '@/components/layout/Header';
import { Hero } from '@/components/sections/Hero';
import { FinalCTA } from '@/components/sections/FinalCTA';
import { GiftOffers } from '@/components/holiday-offers/GiftOffers';
import { IntroOffers } from '@/components/holiday-offers/IntroOffers';
import { usePathname } from './navigation';

window.fetch = async (input) => {
  if (input === '/api/auth/session') return Response.json(null);
  throw Error('This private preview is offline.');
};

function Review() {
  const path = usePathname();
  useEffect(() => {
    document.title = (path === '/' ? 'Home' : path === '/intro-offers' ? 'Intro Offers' : 'Gift Certificates') + ' · Rhyze Fitness · Private Preview';
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [path]);
  return <><Header /><div id="content" className={path === '/' ? '' : 'pt-44'}>
    {path === '/' ? <main><Hero /><FinalCTA /></main> : path === '/intro-offers' ? <IntroOffers preview /> : <GiftOffers preview />}
  </div><footer className="review-foot"><span>Rhyze Fitness · Private website preview</span><nav aria-label="Preview pages">
    <a href="#/">Home</a><a href="#/gift-certificates">Gift Certificates</a><a href="#/intro-offers">Intro offers</a>
  </nav></footer></>;
}

createRoot(document.getElementById('root')!).render(<Review />);
