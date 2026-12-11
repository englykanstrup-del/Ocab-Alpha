// Engangskoder (TOTP, RFC 6238) til godkender-apps som Microsoft Authenticator.
import { createHmac, randomBytes } from "node:crypto";

const ALFABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(buf: Buffer): string {
  let bits = 0, vaerdi = 0, ud = "";
  for (const b of buf) {
    vaerdi = (vaerdi << 8) | b; bits += 8;
    while (bits >= 5) { ud += ALFABET[(vaerdi >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) ud += ALFABET[(vaerdi << (5 - bits)) & 31];
  return ud;
}

export function fraBase32(s: string): Buffer {
  const ren = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, vaerdi = 0; const ud: number[] = [];
  for (const c of ren) {
    vaerdi = (vaerdi << 5) | ALFABET.indexOf(c); bits += 5;
    if (bits >= 8) { ud.push((vaerdi >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(ud);
}

export function nyHemmelighed(): string {
  return base32(randomBytes(20));
}

export function kodeForTrin(hemmelighed: string, trin: number): string {
  const t = Buffer.alloc(8);
  t.writeBigUInt64BE(BigInt(trin));
  const h = createHmac("sha1", fraBase32(hemmelighed)).update(t).digest();
  const o = h[h.length - 1] & 15;
  const tal = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(tal % 1_000_000).padStart(6, "0");
}

export const trinNu = (ms = Date.now()) => Math.floor(ms / 30_000);

/** Tjekker koden med 30 sekunders slør. Returnerer det trin, der passede, eller null. */
export function tjekTotp(hemmelighed: string, kode: string, ms = Date.now()): number | null {
  const ren = kode.replace(/\s/g, "");
  if (!/^\d{6}$/.test(ren)) return null;
  const nu = trinNu(ms);
  for (const d of [0, -1, 1]) if (kodeForTrin(hemmelighed, nu + d) === ren) return nu + d;
  return null;
}

export function otpauthUrl(hemmelighed: string, email: string): string {
  const navn = encodeURIComponent(`Ocab Alpha:${email}`);
  return `otpauth://totp/${navn}?secret=${hemmelighed}&issuer=Ocab%20Alpha&algorithm=SHA1&digits=6&period=30`;
}
