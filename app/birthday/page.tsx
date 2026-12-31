import Link from 'next/link';
import { auth } from '@/auth';
import { prisma } from '@/lib/db/prisma';
import { BirthdayFields } from '@/components/domain/accounts/BirthdayFields';
import { enrollBirthday } from './actions';

export const metadata = { title: 'Birthday gift', alternates: { canonical: '/birthday' } };

export default async function BirthdaySignup({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const [session, params] = await Promise.all([auth(), searchParams]);
  const userId = session?.user?.id;
  const profile = userId ? await prisma.memberProfile.findUnique({
    where: { userId }, select: { dateOfBirth: true },
  }) : null;
  const callback = '?callbackUrl=' + encodeURIComponent('/birthday');
  return <main className="mx-auto min-h-[50vh] max-w-2xl px-6 py-20">
    <h1 className="font-display text-6xl">Your Rhyze birthday</h1>
    <p className="mt-5 text-lg">Save your birthday on your active Rhyze account and get one free standard class on your birthday. You have 30 days to use it. No paid membership required.</p>
    {userId ? <form action={enrollBirthday} className="mt-8 space-y-4 rounded-lg bg-rhyze-cream p-6 text-rhyze-black">
      {profile?.dateOfBirth && <p role="status">{params.saved ? 'Your birthday is saved.' : 'Your birthday is on file.'}</p>}
      {params.error === 'date' && <p role="alert">Choose a valid month and day.</p>}
      <BirthdayFields value={profile?.dateOfBirth} />
      <p className="text-sm">We’ll email you about your gift if your email preferences allow it. You’ll still get your credit if you’ve opted out.</p>
      <button className="rounded bg-rhyze-black px-5 py-3 font-bold text-white" type="submit">Save my birthday</button>
    </form> : <>
      <p className="mt-3 text-rhyze-cream/80">Sign in to your existing account or create a free one.</p>
      <div className="mt-8 flex flex-wrap items-center gap-5">
        <Link className="rounded bg-rhyze-gold px-5 py-3 font-bold text-rhyze-black" href={'/sign-up' + callback}>Create my free account</Link>
        <Link className="font-bold text-rhyze-gold underline" href={'/sign-in' + callback}>Sign in to my account</Link>
      </div>
    </>}
  </main>;
}
