import {
  dollars,
  type JanuaryOffer,
} from '@/lib/domain/discounts/january-intro';

export function JanuaryIntroCredit({ offer }: { offer: JanuaryOffer }) {
  const { quote, reference, policy } = offer;
  const lastDay = new Date(Date.parse(quote.validUntil) - 1).toLocaleDateString(
    'en-US',
    {
      timeZone: 'America/New_York',
      month: 'long',
      day: 'numeric',
    },
  );
  return (
    <fieldset className="grid min-w-0 gap-3 border-t-4 border-rhyze-coral bg-rhyze-black p-4 text-sm text-rhyze-cream">
      <legend className="sr-only">January intro credit</legend>
      <input type="hidden" name="januaryOffer" value={reference} />
      <p className="text-xs font-black uppercase tracking-widest text-rhyze-gold">
        January intro credit
      </p>
      <p className="text-xl font-bold">
        {dollars(quote.amountCents)} for your first month
      </p>
      <p>
        {dollars(quote.priceCents)} monthly price −{' '}
        {dollars(quote.discountCents)} paid for your intro. Join by {lastDay} at
        11:59 p.m. Eastern.
      </p>
      <label className="flex cursor-pointer items-start gap-3 border-t border-white/25 pt-3">
        <input
          type="radio"
          name="januaryChoice"
          value="accept"
          required
          className="mt-1 size-5 shrink-0 accent-rhyze-gold"
        />
        <span>
          <strong className="block text-rhyze-gold">
            Use my {dollars(quote.discountCents)} credit
          </strong>
          {policy.terms}
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-3 border-t border-white/25 pt-3">
        <input
          type="radio"
          name="januaryChoice"
          value="standard"
          required
          className="mt-1 size-5 shrink-0 accent-rhyze-gold"
        />
        <span>
          Continue at {dollars(quote.priceCents)}/month without the intro credit
          or 3-month commitment.
        </span>
      </label>
    </fieldset>
  );
}
