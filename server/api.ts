// API til Ocab Alpha: hent og gem sager og materiel. Alt kræver login.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";

const NR = "^[0-9]{4}-[0-9]{4}(-[0-9]{2})?$";
const STATUS = ["ny", "aktiv", "faktura", "afventer", "afsluttet", "faktureret"];

const sagBody = {
  type: "object",
  required: ["s"],
  properties: {
    version: { type: "integer", minimum: 0 },
    s: {
      type: "object",
      required: ["nr"],
      properties: {
        nr: { type: "string", pattern: NR },
        parent: { type: "string", pattern: NR },
        adr: { type: "string", maxLength: 300 },
        status: { type: "string", maxLength: 30 },
      },
    },
    d: { type: ["object", "null"] },
  },
} as const;

type SagBody = { version?: number; s: Record<string, unknown> & { nr: string; parent?: string; adr?: string; status?: string }; d: unknown };

export function alphaApi(app: FastifyInstance, db: pg.Pool, kraevLogin: (req: FastifyRequest, rep: FastifyReply) => Promise<unknown>) {
  const opt = { preHandler: kraevLogin };
  const status = (s: SagBody["s"]) => (STATUS.includes(String(s.status)) ? String(s.status) : "aktiv");

  app.get("/api/data", opt, async (_req, rep) => {
    const sager = await db.query(
      "SELECT version, alpha FROM sag WHERE alpha IS NOT NULL AND arkiveret_tid IS NULL ORDER BY sagsnummer DESC");
    const mat = await db.query("SELECT data, version FROM alpha_dokument WHERE noegle = 'materiel'");
    rep.header("Cache-Control", "no-store");
    return {
      sager: sager.rows.map((r) => ({ version: r.version, s: r.alpha.s, d: r.alpha.d ?? null })),
      materiel: mat.rows[0]?.data ?? null,
      materielVersion: mat.rows[0]?.version ?? 0,
    };
  });

  app.post("/api/sager", { ...opt, schema: { body: sagBody } }, async (req, rep) => {
    const { s, d } = req.body as SagBody;
    let parentId: string | null = null;
    if (s.parent) {
      const p = await db.query("SELECT id FROM sag WHERE sagsnummer = $1", [s.parent]);
      if (!p.rows[0]) return rep.code(400).send({ fejl: "Hovedsagen findes ikke" });
      parentId = p.rows[0].id;
    }
    try {
      const r = await db.query(
        `INSERT INTO sag (sagsnummer, status, sagsejer_id, skadeadresse, parent_id, alpha, oprettet_af, aendret_af)
         VALUES ($1, $2, $3, $4, $5, $6, $3, $3) RETURNING version`,
        [s.nr, status(s), req.bruger!.id, String(s.adr ?? ""), parentId, { s, d }],
      );
      await db.query(
        "INSERT INTO sagslog (sag_id, medarbejder_id, haendelse, tekst) SELECT id, $2, 'sag_oprettet', 'Oprettet i Ocab Alpha' FROM sag WHERE sagsnummer = $1",
        [s.nr, req.bruger!.id]);
      return rep.code(201).send({ version: r.rows[0].version });
    } catch (e) {
      if ((e as { code?: string }).code === "23505") return rep.code(409).send({ fejl: "Sagsnummeret findes allerede" });
      throw e;
    }
  });

  app.put("/api/sager/:nr", { ...opt, schema: { body: sagBody } }, async (req, rep) => {
    const { nr } = req.params as { nr: string };
    const { s, d, version } = req.body as SagBody;
    if (s.nr !== nr) return rep.code(400).send({ fejl: "Sagsnummeret passer ikke" });
    const r = await db.query(
      `UPDATE sag SET alpha = $2, status = $3, skadeadresse = $4, version = version + 1, aendret_af = $5
        WHERE sagsnummer = $1 AND version = $6 AND arkiveret_tid IS NULL RETURNING version`,
      [nr, { s, d }, status(s), String(s.adr ?? ""), req.bruger!.id, version ?? -1],
    );
    if (r.rows[0]) return { version: r.rows[0].version };
    const findes = await db.query("SELECT 1 FROM sag WHERE sagsnummer = $1", [nr]);
    return findes.rowCount
      ? rep.code(409).send({ fejl: "Sagen er ændret et andet sted" })
      : rep.code(404).send({ fejl: "Sagen findes ikke" });
  });

  app.put("/api/materiel", {
    ...opt,
    schema: { body: { type: "object", required: ["version", "mat", "retur"], properties: {
      version: { type: "integer", minimum: 0 }, mat: { type: "array", maxItems: 5000 }, retur: { type: "array", maxItems: 20000 } } } },
  }, async (req, rep) => {
    const { version, mat, retur } = req.body as { version: number; mat: unknown[]; retur: unknown[] };
    const data = { mat, retur };
    const r = version === 0
      ? await db.query(
          `INSERT INTO alpha_dokument (noegle, data, aendret_af) VALUES ('materiel', $1, $2)
           ON CONFLICT (noegle) DO NOTHING RETURNING version`, [data, req.bruger!.id])
      : await db.query(
          `UPDATE alpha_dokument SET data = $1, version = version + 1, aendret = now(), aendret_af = $2
            WHERE noegle = 'materiel' AND version = $3 RETURNING version`, [data, req.bruger!.id, version]);
    if (!r.rows[0]) return rep.code(409).send({ fejl: "Materiel er ændret et andet sted" });
    return { version: r.rows[0].version };
  });
}
