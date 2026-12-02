import Link from 'next/link';
import { auth } from '@/auth';
import { prisma } from '@/lib/db/prisma';
import { BirthdayFields } from '@/components/domain/accounts/BirthdayFields';
import { enrollBirthday } from './actions';

export const metadata = { title: 'Birthday sign-up', alternates: { canonical: '/birthday' } };

export default async function BirthdaySignup({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const [session, params] = await Promise.all([auth(), searchParams]);
  const userId = session?.user?.id;
  const profile = userId ? await prisma.memberProfile.findUnique({
    where: { userId }, select: { dateOfBirth: true, birthdayGiftOptInAt: true },
  }) : null;
  const callback = '?callbackUrl=' + encodeURIComponent('/birthday');
  return <main className="mx-auto min-h-[50vh] max-w-2xl px-6 py-20">
    <h1 className="font-display text-6xl">Your Rhyze birthday</h1>
    <p className="mt-5 text-lg">Sign up for a birthday gift from the studio. Your free Rhyze account gives us a place to add your class credit.</p>
    {userId ? <form action={enrollBirthday} className="mt-8 space-y-4 rounded-lg bg-rhyze-cream p-6 text-rhyze-black">
      {profile?.birthdayGiftOptInAt && <p role="status">{params.saved ? 'Your birthday is saved.' : 'You’re signed up for the birthday gift.'}</p>}
      {params.error === 'date' && <p role="alert">Choose a valid month and day.</p>}
      <BirthdayFields value={profile?.dateOfBirth} />
      <p className="text-sm">By saving, you agree to receive an annual birthday gift email from Rhyze.</p>
      <button className="rounded bg-rhyze-black px-5 py-3 font-bold text-white" type="submit">Save my birthday</button>
    </form> : <>
      <p className="mt-3 text-rhyze-cream/80">Already on our email list? Use the same email address so we can match your subscription.</p>
      <div className="mt-8 flex flex-wrap items-center gap-5">
        <Link className="rounded bg-rhyze-gold px-5 py-3 font-bold text-rhyze-black" href={'/sign-up' + callback}>Create my free account</Link>
        <Link className="font-bold text-rhyze-gold underline" href={'/sign-in' + callback}>Sign in to my account</Link>
      </div>
    </>}
  </main>;
}
