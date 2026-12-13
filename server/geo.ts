// Adresser og vejlængder til Kort (bemanding, samkørsel og km-rapport).
// Kun adresser, postnumre og koordinater sendes videre. Aldrig navne på medarbejdere eller skadelidte.
// Adresse -> koordinat: Photon (OpenStreetMap). Vejlængder: OSRM. Begge kan skiftes med GEO_URL og OSRM_URL.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export type Hent = typeof fetch;
type Punkt = [number, number];

const DK = { minLon: 7.5, maxLon: 15.5, minLat: 54.4, maxLat: 58 };
const iDK = ([lon, lat]: Punkt) => lon >= DK.minLon && lon <= DK.maxLon && lat >= DK.minLat && lat <= DK.maxLat;
const MAKS_CACHE = 2000;
function gemI<K, V>(m: Map<K, V>, k: K, v: V) { if (m.size >= MAKS_CACHE) m.delete(m.keys().next().value as K); m.set(k, v); }

export function geoApi(app: FastifyInstance, kraevLogin: (req: FastifyRequest, rep: FastifyReply) => Promise<unknown>,
  o: { hent?: Hent; stedUrl?: string; osrmUrl?: string } = {}) {
  const hent = o.hent ?? fetch;
  const STED = (o.stedUrl ?? process.env.GEO_URL ?? "https://photon.komoot.io/api/").replace(/\/?$/, "/");
  const OSRM = (o.osrmUrl ?? process.env.OSRM_URL ?? "https://router.project-osrm.org").replace(/\/$/, "");
  const H = { "User-Agent": "OcabAlpha/1.0 (sagsstyring)", Accept: "application/json" };
  const steder = new Map<string, { lon: number; lat: number; navn: string } | null>();
  const matricer = new Map<string, (number | null)[][]>();
  const opt = { preHandler: kraevLogin, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };

  app.get("/api/geo/sted", {
    ...opt,
    schema: { querystring: { type: "object", required: ["q"], properties: { q: { type: "string", minLength: 2, maxLength: 200 } } } },
  }, async (req, rep) => {
    const q = (req.query as { q: string }).q.replace(/\s+/g, " ").trim();
    const k = q.toLowerCase();
    if (!steder.has(k)) {
      const url = `${STED}?q=${encodeURIComponent(q)}&limit=1&bbox=${DK.minLon},${DK.minLat},${DK.maxLon},${DK.maxLat}`;
      let r: Response;
      try { r = await hent(url, { headers: H, signal: AbortSignal.timeout(8000) }); }
      catch { return rep.code(502).send({ fejl: "Adressesøgning svarer ikke" }); }
      if (!r.ok) return rep.code(502).send({ fejl: "Adressesøgning svarer ikke" });
      const j = await r.json() as { features?: { geometry?: { coordinates?: Punkt }; properties?: Record<string, string> }[] };
      const f = j.features?.[0], c = f?.geometry?.coordinates;
      if (!c || !iDK(c)) gemI(steder, k, null);
      else {
        const p = f!.properties ?? {};
        const navn = [[p.street, p.housenumber].filter(Boolean).join(" ") || p.name, [p.postcode, p.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
        gemI(steder, k, { lon: +c[0].toFixed(5), lat: +c[1].toFixed(5), navn });
      }
    }
    const s = steder.get(k);
    rep.header("Cache-Control", "private, max-age=86400");
    return s ? s : rep.code(404).send({ fejl: "Adressen blev ikke fundet" });
  });

  app.post("/api/geo/matrix", {
    ...opt,
    schema: { body: { type: "object", required: ["p"], properties: {
      p: { type: "array", minItems: 2, maxItems: 40, items: { type: "array", minItems: 2, maxItems: 2, items: { type: "number" } } } } } },
  }, async (req, rep) => {
    const p = (req.body as { p: Punkt[] }).p.map(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)] as Punkt);
    if (!p.every(iDK)) return rep.code(400).send({ fejl: "Punkterne skal ligge i Danmark" });
    const k = p.map((x) => x.join(",")).join(";");
    if (!matricer.has(k)) {
      let r: Response;
      try { r = await hent(`${OSRM}/table/v1/driving/${k}?annotations=distance`, { headers: H, signal: AbortSignal.timeout(12000) }); }
      catch { return rep.code(502).send({ fejl: "Rutetjenesten svarer ikke" }); }
      if (!r.ok) return rep.code(502).send({ fejl: "Rutetjenesten svarer ikke" });
      const j = await r.json() as { code?: string; distances?: (number | null)[][] };
      if (j.code !== "Ok" || !Array.isArray(j.distances)) return rep.code(502).send({ fejl: "Rutetjenesten gav ingen afstande" });
      gemI(matricer, k, j.distances.map((rk) => rk.map((m) => (m == null ? null : Math.round(m / 100) / 10))));
    }
    return { km: matricer.get(k) };
  });
}
