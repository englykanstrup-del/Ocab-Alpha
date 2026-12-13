// Send en mail fra en sag med dokumenter som bilag. Kræver login.
// Bilag skal være dokumenter, der ligger på samme sag. Der er et loft over antal mails pr. bruger pr. time.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import type { Lager } from "./lager.ts";
import type { SendSagsmail } from "./auth/mail.ts";

const NR = /^[0-9]{4}-[0-9]{4}(-[0-9]{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
export const MAKS_PR_TIME = 40;
const MAKS_BILAG_BYTES = 30 * 1024 * 1024;

const liste = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x ?? "").trim()).filter(Boolean);

export function sagsmailApi(app: FastifyInstance, db: pg.Pool, lager: Lager, send: SendSagsmail, kraevLogin: (req: FastifyRequest, rep: FastifyReply) => Promise<unknown>) {
  const sendt = new Map<string, number[]>();
  app.post("/api/sager/:nr/mails", { preHandler: kraevLogin, bodyLimit: 200_000 }, async (req, rep) => {
    const { nr } = req.params as { nr: string };
    if (!NR.test(nr)) return rep.code(400).send({ fejl: "Ugyldigt sagsnummer" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const til = liste(b.til), cc = liste(b.cc), bilagIds = liste(b.bilag);
    const emne = String(b.emne ?? "").replace(/[\r\n]+/g, " ").trim(), tekst = String(b.tekst ?? "");
    if (!til.length || til.length + cc.length > 10 || ![...til, ...cc].every((m) => m.length <= 200 && MAIL.test(m)))
      return rep.code(400).send({ fejl: "Tjek modtagerne (højst 10 gyldige mailadresser)" });
    if (!emne || emne.length > 200 || tekst.length > 20_000) return rep.code(400).send({ fejl: "Emne mangler, eller teksten er for lang" });
    if (bilagIds.length > 10 || !bilagIds.every((id) => UUID.test(id))) return rep.code(400).send({ fejl: "Ugyldige bilag" });

    const sag = await db.query("SELECT id FROM sag WHERE sagsnummer = $1 AND arkiveret_tid IS NULL", [nr]);
    if (!sag.rows[0]) return rep.code(404).send({ fejl: "Sagen findes ikke" });
    const filer = bilagIds.length
      ? (await db.query("SELECT id, navn, lager_noegle, stoerrelse_bytes FROM fil WHERE id = ANY($1::uuid[]) AND sag_id = $2 AND arkiveret_tid IS NULL", [bilagIds, sag.rows[0].id])).rows
      : [];
    if (filer.length !== new Set(bilagIds).size) return rep.code(400).send({ fejl: "Et bilag findes ikke på sagen" });
    if (filer.reduce((a, f) => a + Number(f.stoerrelse_bytes ?? 0), 0) > MAKS_BILAG_BYTES) return rep.code(413).send({ fejl: "Bilagene fylder over 30 MB" });

    const bruger = req.bruger!;
    const nu = Date.now(), tider = (sendt.get(bruger.id) ?? []).filter((t) => nu - t < 3_600_000);
    if (tider.length >= MAKS_PR_TIME) return rep.code(429).send({ fejl: "Du har sendt mange mails den sidste time. Prøv igen senere." });

    const bilag = [];
    for (const f of filer) {
      const fil = await lager.hent(f.lager_noegle);
      if (!fil) return rep.code(400).send({ fejl: `Bilaget ${f.navn} kunne ikke findes` });
      bilag.push({ navn: String(f.navn), data: fil.data });
    }
    try {
      const id = await send({ til, cc, svarTil: String(bruger.email ?? ""), emne, tekst, bilag });
      tider.push(nu); sendt.set(bruger.id, tider);
      await db.query("INSERT INTO sagslog (sag_id, medarbejder_id, haendelse, tekst, data) VALUES ($1, $2, 'mail_sendt', $3, $4)",
        [sag.rows[0].id, bruger.id, emne, JSON.stringify({ til, cc, bilag: filer.map((f) => f.navn) })]);
      return { ok: true, id };
    } catch (e) {
      req.log.warn({ err: (e as Error).message }, "sagsmail fejlede");
      return rep.code(502).send({ fejl: "Mailen kunne ikke sendes. Prøv igen om lidt." });
    }
  });
}
