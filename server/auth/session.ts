// Sessioner: en tilfældig nøgle i en cookie. Databasen kender kun dens hash.
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

export const INAKTIV_MIN = 8 * 60;      // log ud efter 8 timer uden brug
export const MAKS_DAGE = 7;             // og senest efter 7 dage

const hash = (token: string) => createHash("sha256").update(token).digest();

export async function nySession(db: pg.Pool, medarbejderId: string, ip: string, enhed: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO session (token_hash, medarbejder_id, udloeber, ip, enhed)
     VALUES ($1, $2, now() + make_interval(days => $3), $4, $5)`,
    [hash(token), medarbejderId, MAKS_DAGE, ip, enhed.slice(0, 300)],
  );
  return token;
}

export type Bruger = { id: string; navn: string; rolle: string; email: string };

export async function hentSession(db: pg.Pool, token: string | undefined): Promise<Bruger | null> {
  if (!token || token.length > 100) return null;
  const { rows } = await db.query<Bruger>(
    `UPDATE session s SET sidst_brugt = now()
       FROM medarbejder m JOIN login l ON l.medarbejder_id = m.id
      WHERE s.token_hash = $1 AND m.id = s.medarbejder_id
        AND s.udloeber > now()
        AND s.sidst_brugt > now() - make_interval(mins => $2)
        AND m.aktiv AND m.arkiveret_tid IS NULL
      RETURNING m.id, m.navn, m.rolle, l.email`,
    [hash(token), INAKTIV_MIN],
  );
  return rows[0] ?? null;
}

export async function sletSession(db: pg.Pool, token: string | undefined) {
  if (token) await db.query("DELETE FROM session WHERE token_hash = $1", [hash(token)]);
}

export async function ryd(db: pg.Pool) {
  await db.query(
    "DELETE FROM session WHERE udloeber < now() OR sidst_brugt < now() - make_interval(mins => $1)",
    [INAKTIV_MIN],
  );
}
