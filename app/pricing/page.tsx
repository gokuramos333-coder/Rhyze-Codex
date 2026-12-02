import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

export const metadata: Metadata = {
  title: 'Pricing & Memberships',
  description:
    'Explore Rhyze Fitness memberships and prices, or start with a two-week intro trial.',
};

export default function PricingPage() {
  redirect('/memberships');
}
