// Billeder på sager: upload fra telefon/pc, hent og slet. Alt kræver login.
// Browseren gør billedet mindre og laver det om til JPEG før upload; serveren tager kun imod JPEG.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import type { Lager } from "./lager.ts";

export const MAKS_BILLEDE = 8 * 1024 * 1024;
export const MAKS_MINI = 512 * 1024;
const NR = /^[0-9]{4}-[0-9]{4}(-[0-9]{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const erJpeg = (b: unknown): b is Buffer => Buffer.isBuffer(b) && b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

export function billedApi(app: FastifyInstance, db: pg.Pool, lager: Lager, kraevLogin: (req: FastifyRequest, rep: FastifyReply) => Promise<unknown>) {
  app.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAKS_BILLEDE }, (_req, body, done) => done(null, body));
  const opt = { preHandler: kraevLogin };

  app.post("/api/sager/:nr/billeder", { ...opt, bodyLimit: MAKS_BILLEDE }, async (req, rep) => {
    const { nr } = req.params as { nr: string };
    if (!NR.test(nr)) return rep.code(400).send({ fejl: "Ugyldigt sagsnummer" });
    if (!erJpeg(req.body)) return rep.code(415).send({ fejl: "Kun JPEG-billeder" });
    const sag = await db.query("SELECT id FROM sag WHERE sagsnummer = $1 AND arkiveret_tid IS NULL", [nr]);
    if (!sag.rows[0]) return rep.code(404).send({ fejl: "Sagen findes ikke" });
    const id = randomUUID();
    const noegle = `sager/${nr}/${id}.jpg`;
    await lager.gem(noegle, req.body, "image/jpeg");
    await db.query(
      "INSERT INTO billede (id, sag_id, lager_noegle, taget_af, taget_tid) VALUES ($1, $2, $3, $4, now())",
      [id, sag.rows[0].id, noegle, req.bruger!.id]);
    return rep.code(201).send({ id });
  });

  app.put("/api/billeder/:id/lille", { ...opt, bodyLimit: MAKS_MINI }, async (req, rep) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return rep.code(404).send();
    if (!erJpeg(req.body)) return rep.code(415).send({ fejl: "Kun JPEG-billeder" });
    const b = await db.query("SELECT lager_noegle FROM billede WHERE id = $1 AND arkiveret_tid IS NULL", [id]);
    if (!b.rows[0]) return rep.code(404).send();
    const noegle = String(b.rows[0].lager_noegle).replace(/\.jpg$/, "-lille.jpg");
    await lager.gem(noegle, req.body, "image/jpeg");
    await db.query("UPDATE billede SET miniature_noegle = $2 WHERE id = $1", [id, noegle]);
    return { ok: true };
  });

  app.get("/api/billeder/:id", opt, async (req, rep) => {
    const { id } = req.params as { id: string };
    const lille = (req.query as { lille?: string }).lille === "1";
    if (!UUID.test(id)) return rep.code(404).send();
    const b = await db.query("SELECT lager_noegle, miniature_noegle FROM billede WHERE id = $1 AND arkiveret_tid IS NULL", [id]);
    if (!b.rows[0]) return rep.code(404).send();
    const fil = await lager.hent(lille && b.rows[0].miniature_noegle ? b.rows[0].miniature_noegle : b.rows[0].lager_noegle);
    if (!fil) return rep.code(404).send();
    rep.header("Content-Type", "image/jpeg");
    rep.header("Cache-Control", "private, max-age=31536000, immutable");
    rep.header("Content-Disposition", "inline");
    return rep.send(fil.data);
  });

  app.delete("/api/billeder/:id", opt, async (req, rep) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return rep.code(404).send();
    const b = await db.query("UPDATE billede SET arkiveret_tid = now() WHERE id = $1 AND arkiveret_tid IS NULL RETURNING lager_noegle, miniature_noegle", [id]);
    if (!b.rows[0]) return rep.code(404).send();
    await lager.slet(b.rows[0].lager_noegle);
    if (b.rows[0].miniature_noegle) await lager.slet(b.rows[0].miniature_noegle);
    return { ok: true };
  });
}
