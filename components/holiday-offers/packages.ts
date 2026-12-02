export const giftPackages = [
  { id: 'full-studio', name: 'Full Studio Pass', classes: 8, events: 6, months: 3, price: 280, value: 380 },
  { id: 'event', name: 'Event Pass', classes: 0, events: 6, months: 3, price: 150, value: 180 },
  { id: 'studio-sampler', name: 'Studio Sampler', classes: 4, events: 2, months: 2, price: 120, value: 160 },
] as const;

export type GiftPackage = (typeof giftPackages)[number];

export function giftContents(gift: GiftPackage) {
  return [gift.classes && `${gift.classes} standard classes`, `${gift.events} studio events`].filter(Boolean).join(' + ');
}
