// API til Ocab Alpha: hent og gem sager og materiel. Alt kræver login.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";

const NR = "^[0-9]{4}-[0-9]{4}(-[0-9]{2})?$";
const STATUS = ["ny", "venter", "aktiv", "faktura", "afventer", "afsluttet", "faktureret"];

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
    const dok = await db.query("SELECT noegle, data, version FROM alpha_dokument WHERE noegle IN ('materiel', 'lister')");
    const mat = dok.rows.find((r) => r.noegle === "materiel");
    const lst = dok.rows.find((r) => r.noegle === "lister");
    rep.header("Cache-Control", "no-store");
    return {
      sager: sager.rows.map((r) => ({ version: r.version, s: r.alpha.s, d: r.alpha.d ?? null })),
      materiel: mat?.data ?? null,
      materielVersion: mat?.version ?? 0,
      lister: lst?.data ?? null,
      listerVersion: lst?.version ?? 0,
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

  // Gemmer et samlet dokument (materiel eller lister) med versionstjek.
  async function gemDok(noegle: string, data: unknown, version: number, af: string) {
    const r = version === 0
      ? await db.query(
          `INSERT INTO alpha_dokument (noegle, data, aendret_af) VALUES ($1, $2, $3)
           ON CONFLICT (noegle) DO NOTHING RETURNING version`, [noegle, data, af])
      : await db.query(
          `UPDATE alpha_dokument SET data = $2, version = version + 1, aendret = now(), aendret_af = $3
            WHERE noegle = $1 AND version = $4 RETURNING version`, [noegle, data, af, version]);
    return r.rows[0]?.version as number | undefined;
  }

  const liste = { type: "array", maxItems: 2000, items: { type: "string", maxLength: 120 } };
  app.put("/api/lister", {
    ...opt,
    schema: { body: { type: "object", required: ["version", "data"], properties: {
      version: { type: "integer", minimum: 0 },
      data: { type: "object", additionalProperties: false, properties: {
        kunder: liste, skader: liste, ejere: liste, drift: liste, mtyper: liste, rum: liste, fagl: liste,
        mig: { type: "object", additionalProperties: false, properties: { titel: { type: "string", maxLength: 120 }, tlf: { type: "string", maxLength: 60 }, mail: { type: "string", maxLength: 200 } } },
        kinfo: { type: "object", maxProperties: 2000, additionalProperties: { type: "object", additionalProperties: { type: "string", maxLength: 200 } } },
        driftleder: { type: "object", maxProperties: 50, additionalProperties: { type: "string", maxLength: 120 } },
        materialer: { type: "array", maxItems: 500, items: { type: "object", additionalProperties: false, required: ["navn"], properties: {
          navn: { type: "string", minLength: 1, maxLength: 80 }, enhed: { type: "string", maxLength: 20 }, kost: { type: "number", minimum: 0, maximum: 1000000 }, salg: { type: "number", minimum: 0, maximum: 1000000 } } } },
        kost: { type: "object", additionalProperties: false, properties: {
          timelon: { type: "object", maxProperties: 20, additionalProperties: { type: "number", minimum: 0, maximum: 100000 } },
          ot50: { type: "number", minimum: 1, maximum: 5 }, ot100: { type: "number", minimum: 1, maximum: 5 }, km: { type: "number", minimum: 0, maximum: 1000 } } },
        tillaeg: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["navn"], properties: {
          navn: { type: "string", minLength: 1, maxLength: 80 }, kost: { type: "number", minimum: 0, maximum: 100000 }, salg: { type: "number", minimum: 0, maximum: 100000 } } } },
      } } } } },
  }, async (req, rep) => {
    const { version, data } = req.body as { version: number; data: unknown };
    const v = await gemDok("lister", data, version, req.bruger!.id);
    return v ? { version: v } : rep.code(409).send({ fejl: "Listerne er ændret et andet sted" });
  });

  app.put("/api/materiel", {
    ...opt,
    schema: { body: { type: "object", required: ["version", "mat", "retur"], properties: {
      version: { type: "integer", minimum: 0 }, mat: { type: "array", maxItems: 5000 }, retur: { type: "array", maxItems: 20000 } } } },
  }, async (req, rep) => {
    const { version, mat, retur } = req.body as { version: number; mat: unknown[]; retur: unknown[] };
    const v = await gemDok("materiel", { mat, retur }, version, req.bruger!.id);
    return v ? { version: v } : rep.code(409).send({ fejl: "Materiel er ændret et andet sted" });
  });
}
