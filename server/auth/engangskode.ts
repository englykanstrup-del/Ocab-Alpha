// 6-cifrede engangskoder, der sendes på mail. Gælder i 10 minutter og højst 5 forsøg.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type pg from "pg";

export const KODE_MIN = 10;
export const KODE_FORSOEG = 5;
export const MAKS_MAILS = 5;   // højst så mange koder pr. bruger pr. 15 minutter

const h = (s: string) => createHash("sha256").update(s).digest();

export async function nyKode(db: pg.Pool, medarbejderId: string, formaal: "login" | "opsaetning") {
  const kode = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const noegle = randomBytes(32).toString("base64url");
  // Kun den nyeste kode gælder
  await db.query("DELETE FROM login_kode WHERE medarbejder_id = $1 AND formaal = $2", [medarbejderId, formaal]);
  await db.query(
    `INSERT INTO login_kode (noegle_hash, medarbejder_id, kode_hash, formaal, udloeber)
     VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
    [h(noegle), medarbejderId, h(noegle + ":" + kode), formaal, KODE_MIN],
  );
  return { kode, noegle };
}

/** Antal koder sendt til brugeren de sidste 15 minutter (mod mailbombning). */
export async function sendtFornylig(db: pg.Pool, medarbejderId: string): Promise<number> {
  const { rows } = await db.query(
    "SELECT count(*)::int AS n FROM loginforsoeg l JOIN login x ON lower(x.email) = l.email WHERE x.medarbejder_id = $1 AND l.resultat = 'kode_sendt' AND l.tid > now() - interval '15 minutes'",
    [medarbejderId],
  );
  return rows[0].n;
}

export type KodeSvar = { ok: true; medarbejderId: string } | { ok: false; medarbejderId?: string; slut: boolean };

/** Tjekker koden. En forkert kode tæller et forsøg; efter 5 forsøg er koden brugt op. */
export async function tjekKodeFraMail(db: pg.Pool, noegle: string | undefined, kode: string, formaal: string): Promise<KodeSvar> {
  if (!noegle || noegle.length > 100) return { ok: false, slut: true };
  const { rows } = await db.query(
    `SELECT medarbejder_id, kode_hash, forsoeg, udloeber > now() AS gyldig
       FROM login_kode WHERE noegle_hash = $1 AND formaal = $2`,
    [h(noegle), formaal],
  );
  const r = rows[0];
  if (!r) return { ok: false, slut: true };
  if (!r.gyldig || r.forsoeg >= KODE_FORSOEG) {
    await db.query("DELETE FROM login_kode WHERE noegle_hash = $1", [h(noegle)]);
    return { ok: false, medarbejderId: r.medarbejder_id, slut: true };
  }
  const ren = kode.replace(/\s/g, "");
  const ok = /^\d{6}$/.test(ren) && timingSafeEqual(h(noegle + ":" + ren), Buffer.from(r.kode_hash));
  if (ok) {
    await db.query("DELETE FROM login_kode WHERE noegle_hash = $1", [h(noegle)]);
    return { ok: true, medarbejderId: r.medarbejder_id };
  }
  const { rows: u } = await db.query(
    "UPDATE login_kode SET forsoeg = forsoeg + 1 WHERE noegle_hash = $1 RETURNING forsoeg", [h(noegle)]);
  return { ok: false, medarbejderId: r.medarbejder_id, slut: u[0].forsoeg >= KODE_FORSOEG };
}

export async function rydKoder(db: pg.Pool) {
  await db.query("DELETE FROM login_kode WHERE udloeber < now()");
}

/** Viser mailadressen delvist: le***@ocab.dk */
export function skjulMail(email: string) {
  const [navn, dom] = email.split("@");
  return `${navn.slice(0, 2)}${"*".repeat(Math.max(3, navn.length - 2))}@${dom}`;
}
