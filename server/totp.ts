import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Two-step sign-in with an authenticator app (RFC 6238: 6 digits, 30 seconds, SHA-1, which every app supports).
 * Codes one step either side are accepted, for clocks that drift. Recovery codes are kept only as hashes.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(randomBytes(20));

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, '0');
}

export function checkCode(secret: string, code: string, at = Date.now()): boolean {
  const given = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(given) || !secret) return false;
  const step = Math.floor(at / 30_000);
  return [-1, 0, 1].some((drift) => timingSafeEqual(Buffer.from(codeAt(secret, step + drift)), Buffer.from(given)));
}

export const otpauthUrl = (secret: string, account: string, issuer = 'ClaimsFlow') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

const hashCode = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

/** Ten one-time codes for when the phone is lost. Shown once; only their hashes are kept. */
export function recoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: 10 }, () => {
    const raw = base32Encode(randomBytes(6)).slice(0, 10);
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { codes, hashes: codes.map(hashCode) };
}

/** Uses up a recovery code. Returns the remaining hashes, or null when the code is not one of them. */
export function useRecoveryCode(hashes: string[], code: string): string[] | null {
  const hash = hashCode(code);
  return hashes.includes(hash) ? hashes.filter((item) => item !== hash) : null;
}
