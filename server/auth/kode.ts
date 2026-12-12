// Adgangskoder gemmes som scrypt-hash med tilfældigt salt. Selve koden gemmes aldrig.
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const N = 2 ** 15, R = 8, P = 1, LAENGDE = 64;
const MAXMEM = 128 * N * R * 2;

function scryptAsync(kode: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((ok, fejl) =>
    scrypt(kode.normalize("NFKC"), salt, LAENGDE, { N: n, r, p, maxmem: MAXMEM }, (e, k) => (e ? fejl(e) : ok(k))),
  );
}

export async function hashKode(kode: string): Promise<string> {
  const salt = randomBytes(16);
  const k = await scryptAsync(kode, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${k.toString("base64")}`;
}

export async function tjekKode(kode: string, gemt: string | null): Promise<boolean> {
  const dele = (gemt ?? "").split("$");
  if (dele.length !== 6 || dele[0] !== "scrypt") {
    // Brug samme tid som et rigtigt tjek, så man ikke kan måle, om brugeren findes.
    await scryptAsync(kode, randomBytes(16), N, R, P);
    return false;
  }
  const [, n, r, p, salt, hash] = dele;
  const forventet = Buffer.from(hash, "base64");
  const k = await scryptAsync(kode, Buffer.from(salt, "base64"), +n, +r, +p);
  return k.length === forventet.length && timingSafeEqual(k, forventet);
}

/** Krav til adgangskoden. Returnerer en fejltekst eller null. */
export function kodeKrav(kode: string): string | null {
  if (kode.length < 14) return "Adgangskoden skal være mindst 14 tegn.";
  if (kode.length > 200) return "Adgangskoden er for lang.";
  return null;
}
