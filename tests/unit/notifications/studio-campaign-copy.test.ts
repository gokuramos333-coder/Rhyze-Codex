import { expect, it } from 'vitest';
import { studioCampaignDraft, studioEmailPreviews } from '@/lib/domain/engagement/campaign-previews';
import { renderNewsletter } from '@/lib/newsletters/render';

const useBy = 'December 31, 2026';
const mantra = '“In Rhythm, We Rise”';

it.each([
  ['weekly-check-in', 'There’s a spot for you on the floor!', 'Hey Jordan!'],
  ['birthday-class', 'Your birthday class is on us!', 'pick a class that takes place by December 31, 2026.'],
] as const)('renders the approved %s copy for owners and recipients', (id, heading, personalizedCopy) => {
  const draft = studioCampaignDraft(id, useBy);
  const preview = studioEmailPreviews('Jordan', useBy).find(item => item.id === id)!;
  const delivery = renderNewsletter({
    ...draft, firstName: 'Jordan', schedule: [], campaignId: 'sample',
    origin: 'https://example.test', unsubscribeUrl: 'https://example.test/unsubscribe', postalAddress: 'Test studio',
  });

  expect(delivery.subject).toBe(preview.subject);
  for (const html of [preview.html, delivery.html]) {
    expect(html.split(mantra)).toHaveLength(3);
    expect(html).toContain("font-family:'Georgia','Times New Roman',serif");
  }
  for (const output of [preview.html, delivery.html, delivery.text]) {
    expect(output).toContain(heading);
    expect(output).toContain(personalizedCopy);
    expect(output).toContain(mantra);
    expect(output).not.toContain('{{first_name}}');
  }
});
