// Dokumenter på sager (PDF, Word, Excel, Outlook-mails): upload, hent og slet. Alt kræver login.
// Billeder hører under Billeder og afvises her. Filtypen tjekkes på indholdet, ikke kun på navnet.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { randomUUID } from "node:crypto";
import type { Lager } from "./lager.ts";

export const MAKS_DOKUMENT = 20 * 1024 * 1024;
const NR = /^[0-9]{4}-[0-9]{4}(-[0-9]{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Tilladte endelser, hvilken "familie" indholdet skal have, og hvilken type der sendes tilbage.
const TYPER: Record<string, { fam: "pdf" | "zip" | "ole"; mime: string }> = {
  pdf: { fam: "pdf", mime: "application/pdf" },
  docx: { fam: "zip", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { fam: "zip", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { fam: "zip", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  doc: { fam: "ole", mime: "application/msword" },
  xls: { fam: "ole", mime: "application/vnd.ms-excel" },
  msg: { fam: "ole", mime: "application/vnd.ms-outlook" },
};

function familie(b: Buffer): "pdf" | "zip" | "ole" | null {
  if (b.length < 8) return null;
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return "zip";
  if (b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return "ole";
  return null;
}

// Rens filnavnet: ingen stier, ingen styretegn, højst 150 tegn.
export function renNavn(n: string): string {
  const navn = String(n ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").trim().slice(-150);
  return navn || "dokument";
}

export function dokumentApi(app: FastifyInstance, db: pg.Pool, lager: Lager, kraevLogin: (req: FastifyRequest, rep: FastifyReply) => Promise<unknown>) {
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAKS_DOKUMENT }, (_req, body, done) => done(null, body));
  const opt = { preHandler: kraevLogin };

  app.post("/api/sager/:nr/dokumenter", { ...opt, bodyLimit: MAKS_DOKUMENT }, async (req, rep) => {
    const { nr } = req.params as { nr: string };
    if (!NR.test(nr)) return rep.code(400).send({ fejl: "Ugyldigt sagsnummer" });
    const navn = renNavn((req.query as { navn?: string }).navn ?? "");
    const ext = (navn.match(/\.([a-z0-9]+)$/i)?.[1] ?? "").toLowerCase();
    const t = TYPER[ext];
    const body = req.body;
    if (!t || !Buffer.isBuffer(body) || familie(body) !== t.fam)
      return rep.code(415).send({ fejl: "Kun PDF, Word, Excel, PowerPoint og Outlook-mails" });
    const sag = await db.query("SELECT id FROM sag WHERE sagsnummer = $1 AND arkiveret_tid IS NULL", [nr]);
    if (!sag.rows[0]) return rep.code(404).send({ fejl: "Sagen findes ikke" });
    const id = randomUUID();
    const noegle = `sager/${nr}/dok/${id}.${ext}`;
    await lager.gem(noegle, body, t.mime);
    await db.query(
      "INSERT INTO fil (id, sag_id, type, navn, lager_noegle, mime_type, stoerrelse_bytes, oprettet_af) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [id, sag.rows[0].id, ext === "pdf" ? "pdf" : "dokument", navn, noegle, t.mime, body.length, req.bruger!.id]);
    return rep.code(201).send({ id, navn });
  });

  app.get("/api/dokumenter/:id", opt, async (req, rep) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return rep.code(404).send();
    const f = await db.query("SELECT navn, lager_noegle, mime_type FROM fil WHERE id = $1 AND arkiveret_tid IS NULL", [id]);
    if (!f.rows[0]) return rep.code(404).send();
    const fil = await lager.hent(f.rows[0].lager_noegle);
    if (!fil) return rep.code(404).send();
    const mime = String(f.rows[0].mime_type);
    const navn = String(f.rows[0].navn);
    const ascii = navn.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    rep.header("Content-Type", mime);
    rep.header("Cache-Control", "private, no-store");
    rep.header("Content-Disposition", `${mime === "application/pdf" ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(navn)}`);
    return rep.send(fil.data);
  });

  app.delete("/api/dokumenter/:id", opt, async (req, rep) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return rep.code(404).send();
    const f = await db.query("UPDATE fil SET arkiveret_tid = now() WHERE id = $1 AND arkiveret_tid IS NULL RETURNING lager_noegle", [id]);
    if (!f.rows[0]) return rep.code(404).send();
    await lager.slet(f.rows[0].lager_noegle);
    return { ok: true };
  });
}
