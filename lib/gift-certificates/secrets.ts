import { createHash, randomBytes } from 'node:crypto';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function downloadTokenHash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function giftCodeHash(code: string) {
  return downloadTokenHash(code.toUpperCase().replace(/[\s-]/g, ''));
}

export function issueGiftCredentials() {
  const chars = Array.from(randomBytes(20), (byte) => alphabet[byte & 31]).join(
    '',
  );
  const code = 'RZ-' + chars.match(/.{4}/g)!.join('-');
  const token = randomBytes(32).toString('base64url');
  return {
    code,
    token,
    redeemCodeHash: giftCodeHash(code),
    downloadTokenHash: downloadTokenHash(token),
  };
}
