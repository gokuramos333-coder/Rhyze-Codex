// Reviewed copy shared by the owner previews and separately enabled campaigns.
import { documentSchema } from '@/lib/newsletters/domain';
import { renderNewsletter } from '@/lib/newsletters/render';
import { site } from '@/lib/site';

type StudioCampaignId = 'weekly-check-in' | 'birthday-class';
const studioMantra = '“In Rhythm, We Rise”';
export function studioCampaignDraft(id: StudioCampaignId, birthdayUseBy = '') {
  const drafts = [
    {
      id: 'weekly-check-in', label: 'Seven-day check-in',
      subject: 'We miss moving with you, {{first_name}} 💛',
      previewText: 'Find a class that fits your week.',
      heading: 'There’s a spot for you on the floor!',
      body: 'Hey {{first_name}}!\n\nIt’s been a little while since we’ve seen you at Rhyze. If your week has been full, we get it. Whenever you’re ready for a little time for yourself, we’d love to move with you again.\n\nNeed help picking a class? Hit reply and tell us what you’re in the mood for.',
      cta: 'Find my next class', href: '/schedule',
    },
    {
      id: 'birthday-class', label: 'Birthday class gift',
      subject: 'Happy birthday, {{first_name}}! Your next class is on us 🎉',
      previewText: 'One standard class credit, just for your birthday.',
      heading: 'Your birthday class is on us!',
      body: 'Happy birthday, {{first_name}}!\n\nWe’re so glad you’re part of the Rhyze community. To celebrate you, we’ve added one free standard class credit to your Rhyze account. Come dance, stretch, or sweat with us.\n\nChoose your birthday credit when you book. It’s yours for 30 days, so pick a class that takes place by ' + birthdayUseBy + '.',
      cta: 'Book my birthday class', href: '/schedule',
    },
  ];
  const draft = drafts.find(item => item.id === id)!;
  const letterStyle = {font: 'Georgia', padding: 20};
  const document = documentSchema.parse({
    version: 1, accent: '#f7a928',
    headerTagline: studioMantra,
    blocks: [
      {id: 'heading', type: 'heading', text: draft.heading, ...letterStyle, fontSize: 32},
      {id: 'body', type: 'text', text: draft.body, ...letterStyle, fontSize: 18},
      {id: 'button', type: 'button', text: draft.cta, url: draft.href, padding: 20},
      {id: 'signoff', type: 'text', text: studioMantra + '\nVanessa & Melissa\nRhyze Fitness', ...letterStyle},
    ],
  });
  return { ...draft, document };
}

export function studioEmailPreviews(firstName: string, birthdayUseBy: string) {
  return (['weekly-check-in', 'birthday-class'] as const).map(id => {
    const draft = studioCampaignDraft(id, birthdayUseBy);
    const rendered = renderNewsletter({
      ...draft, firstName, schedule: [], origin: site.url,
      unsubscribeUrl: '#preview', postalAddress: 'The Shoppes at Lafayette, 75 NJ-15, Building J, Lafayette Township, NJ 07848',
    });
    return {id: draft.id, label: draft.label, subject: draft.subject.replaceAll('{{first_name}}', firstName), html: rendered.html};
  });
}
