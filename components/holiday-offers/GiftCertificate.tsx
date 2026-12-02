import Image from 'next/image';
import { STUDIO_TIME_ZONE } from '@/lib/config/studio';
import { localDateKey } from '@/lib/domain/schedule/public-calendar';
import { giftContents, type GiftPackage } from './packages';

const dateLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
});

export function certificateDates(purchasedAt: Date) {
  const day = localDateKey(purchasedAt, STUDIO_TIME_ZONE);
  const [year, month, date] = day.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year + 1, month, 0)).getUTCDate();
  const anniversary = new Date(Date.UTC(year + 1, month - 1, Math.min(date, lastDay)));
  return {
    purchase: dateLabel.format(new Date(day + 'T00:00:00Z')),
    anniversary: dateLabel.format(anniversary),
  };
}

export function GiftCertificate({ gift, recipient, purchasedAt }: {
  gift: GiftPackage;
  recipient: string;
  purchasedAt: Date;
}) {
  const dates = certificateDates(purchasedAt);
  return (
    <div className="gift-paper-frame">
      <div className="gift-paper">
        <div className="gift-paper-top">
          <Image className="certificate-logo" src="/brand/rhyze-logo-header.png" alt="Rhyze Fitness" width={135} height={96} />
          <div className="certificate-purchase"><span>Purchased</span><strong>{dates.purchase}</strong></div>
        </div>
        <div className="gift-paper-heading">Gift Certificate</div>
        <div className="certificate-recipient">For <span>{recipient}</span></div>
        <div className="gift-paper-details"><strong>{gift.name}</strong><span>{giftContents(gift)}</span></div>
        <div className="certificate-signoff">In Rhythm, We Rise!</div>
        <div className="gift-paper-bottom">
          <strong>Claim this package by {dates.anniversary}, one year from purchase.</strong>{' '}
          Use your visits within {gift.months} months after claiming. If unclaimed by the deadline, the amount paid remains available as studio credit.
        </div>
      </div>
    </div>
  );
}
