import { requireApprovedOwner } from '@/lib/auth/session';
import { studioEmailPreviews } from '@/lib/domain/engagement/campaign-previews';

export default async function StudioEmailPreviewsPage() {
  await requireApprovedOwner();
  const drafts = studioEmailPreviews('Jordan', 'December 31, 2026');
  return <main className="space-y-8">
    <h1 className="font-display text-5xl">Studio email drafts</h1>
    <p>Sample recipient Jordan has a December 2 birthday. These previews use sample data.</p>
    {drafts.map(draft => <section key={draft.id} className="space-y-3"><h2 className="font-display text-3xl">{draft.label}</h2>
      <p>Subject: {draft.subject}</p>
      <iframe title={draft.label} srcDoc={draft.html} sandbox="" className="h-[800px] w-full max-w-3xl rounded-lg bg-white" />
    </section>)}
  </main>;
}
