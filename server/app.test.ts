// Tester login (adgangskode + kode på mail), låsning og beskyttelse mod udefra kommende.
// Kræver TEST_DATABASE_URL til en tom testdatabase.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { migrer } from "./db/migrate.ts";
import { byggApp, MAKS_FORSOEG } from "./app.ts";
import { KODE_FORSOEG, MAKS_MAILS } from "./auth/engangskode.ts";

const url = process.env.TEST_DATABASE_URL;
const OPS = "en-lang-opsaetningskode-til-test-123";
const KODE = "korrekt-hest-batteri-haefteklamme";
const EMAIL = "leder@ocab.dk";
let db: pg.Pool;
let app: Awaited<ReturnType<typeof byggApp>>;
const sagsmails: { til: string[]; cc: string[]; svarTil: string; emne: string; tekst: string; bilag: { navn: string; data: Buffer }[] }[] = [];
const mails: { til: string; emne: string; tekst: string }[] = [];
let ipNr = 1;
const ip = () => `10.0.0.${ipNr++}`;
const sidsteKode = () => /(\d{6})/.exec(mails.at(-1)!.tekst)![1];

const cookie = (res: { headers: Record<string, unknown> }, navn: string) => {
  const c = res.headers["set-cookie"];
  const l = (Array.isArray(c) ? c : [String(c ?? "")]).find((x) => x.startsWith(navn + "="));
  return l ? l.split(";")[0] : "";
};
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const H = { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" };

async function trin1(email: string, kode: string, remoteAddress = ip()) {
  return app.inject({ method: "POST", url: "/login", remoteAddress, headers: H, payload: form({ email, kode }) });
}
async function trin2(trinCookie: string, kode: string, remoteAddress = ip()) {
  return app.inject({ method: "POST", url: "/login/kode", remoteAddress, headers: { ...H, cookie: trinCookie }, payload: form({ kode }) });
}
async function logInd() {
  const a = await trin1(EMAIL, KODE);
  assert.equal(a.statusCode, 200);
  const b = await trin2(cookie(a, "__Host-ocab_trin"), sidsteKode());
  assert.equal(b.statusCode, 303);
  return b;
}
const nulstil = () => db.query("UPDATE login SET fejl_i_traek = 0, laast_til = NULL; DELETE FROM loginforsoeg; DELETE FROM login_kode;");

before(async () => {
  if (!url) throw new Error("Sæt TEST_DATABASE_URL");
  db = new pg.Pool({ connectionString: url });
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrer(url);
  app = await byggApp({ db, sikkerCookie: true, opsaetningKode: OPS, sendMail: async (til, emne, tekst) => { mails.push({ til, emne, tekst }); }, sendSagsmail: async (m) => { sagsmails.push(m); return "x1"; } });
});
after(async () => { await app.close(); await db.end(); });

test("uden login sendes man til login-siden", async () => {
  const r = await app.inject({ url: "/" });
  assert.equal(r.statusCode, 303);
  assert.equal(r.headers.location, "/login");
  assert.equal((await app.inject({ url: "/api/mig" })).statusCode, 401);
});

test("sikkerhedsheadere er sat", async () => {
  const r = await app.inject({ url: "/login" });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers["content-security-policy"]), /default-src 'none'/);
  assert.match(String(r.headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.equal(r.headers["x-frame-options"], "DENY");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(String(r.headers["strict-transport-security"]), /max-age=31536000/);
  assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
});

test("opsætning kræver den rigtige opsætningskode", async () => {
  const r = await app.inject({
    method: "POST", url: "/opsaetning", remoteAddress: ip(), headers: H,
    payload: form({ ops: "forkert", navn: "X", email: "x@x.dk", kode: KODE, kode2: KODE }),
  });
  assert.equal(r.statusCode, 401);
  assert.equal(mails.length, 0);
});

test("første bruger oprettes og bekræfter sin mail, og derefter lukker opsætningen", async () => {
  const a = ip();
  const r = await app.inject({
    method: "POST", url: "/opsaetning", remoteAddress: a, headers: H,
    payload: form({ ops: OPS, navn: "Test Leder", email: "Leder@Ocab.dk", kode: KODE, kode2: KODE }),
  });
  assert.equal(r.statusCode, 200);
  assert.equal(mails.at(-1)!.til, EMAIL);
  const { rows } = await db.query("SELECT adgangskode_hash, bekraeftet FROM login");
  assert.ok(rows[0].adgangskode_hash.startsWith("scrypt$"), "koden gemmes kun som hash");
  assert.ok(!rows[0].adgangskode_hash.includes(KODE));
  assert.equal(rows[0].bekraeftet, false);

  // Ikke bekræftet endnu: kan ikke logge ind
  assert.equal((await trin1(EMAIL, KODE)).statusCode, 401);

  const b = await app.inject({
    method: "POST", url: "/opsaetning/bekraeft", remoteAddress: a,
    headers: { ...H, cookie: cookie(r, "__Host-ocab_trin") }, payload: form({ kode: sidsteKode() }),
  });
  assert.equal(b.statusCode, 200);
  assert.equal((await app.inject({ url: "/opsaetning" })).statusCode, 404);
  await nulstil();
});

test("forkert adgangskode sender ingen mail", async () => {
  const før = mails.length;
  assert.equal((await trin1(EMAIL, "forkert-forkert-forkert")).statusCode, 401);
  assert.equal((await trin1("findes@ikke.dk", KODE)).statusCode, 401);
  assert.equal(mails.length, før);
  await nulstil();
});

test("rigtig adgangskode giver en kode på mail, og først koden giver adgang", async () => {
  const a = await trin1(EMAIL, KODE);
  assert.equal(a.statusCode, 200);
  assert.match(a.body, /le\*+@ocab\.dk/, "mailadressen vises kun delvist");
  assert.equal((await app.inject({ url: "/", headers: { cookie: cookie(a, "__Host-ocab_trin") } })).statusCode, 303,
    "trin 1 alene giver ikke adgang");

  const b = await trin2(cookie(a, "__Host-ocab_trin"), sidsteKode());
  assert.equal(b.statusCode, 303);
  const sc = String(b.headers["set-cookie"]);
  assert.match(sc, /__Host-ocab_session=/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Strict/);

  const side = await app.inject({ url: "/", headers: { cookie: cookie(b, "__Host-ocab_session") } });
  assert.equal(side.statusCode, 200);
  assert.match(side.body, /const ME="Test Leder";/);
  const nonce = /<script nonce="([^"]+)">/.exec(side.body)![1];
  assert.ok(String(side.headers["content-security-policy"]).includes(`'nonce-${nonce}'`));
  assert.equal((await app.inject({ url: "/api/mig", headers: { cookie: cookie(b, "__Host-ocab_session") } })).json().email, EMAIL);
  await nulstil();
});

test("samme kode kan ikke bruges to gange", async () => {
  const a = await trin1(EMAIL, KODE);
  const c = cookie(a, "__Host-ocab_trin"), k = sidsteKode();
  assert.equal((await trin2(c, k)).statusCode, 303);
  assert.equal((await trin2(c, k)).statusCode, 401);
  await nulstil();
});

test(`koden er brugt op efter ${KODE_FORSOEG} forkerte gæt`, async () => {
  const a = await trin1(EMAIL, KODE);
  const c = cookie(a, "__Host-ocab_trin"), rigtig = sidsteKode();
  const forkert = rigtig === "000000" ? "111111" : "000000";
  for (let i = 0; i < KODE_FORSOEG; i++) assert.equal((await trin2(c, forkert)).statusCode, 401);
  assert.equal((await trin2(c, rigtig)).statusCode, 401, "selv den rigtige kode virker ikke længere");
  await nulstil();
});

test("en udløbet kode virker ikke", async () => {
  const a = await trin1(EMAIL, KODE);
  await db.query("UPDATE login_kode SET udloeber = now() - interval '1 second'");
  assert.equal((await trin2(cookie(a, "__Host-ocab_trin"), sidsteKode())).statusCode, 401);
  await nulstil();
});

test("databasen kender kun en hash af kode og session", async () => {
  const a = await trin1(EMAIL, KODE);
  const k = sidsteKode();
  const { rows } = await db.query("SELECT kode_hash FROM login_kode");
  assert.ok(!Buffer.from(rows[0].kode_hash).toString("latin1").includes(k));
  const b = await trin2(cookie(a, "__Host-ocab_trin"), k);
  const token = decodeURIComponent(cookie(b, "__Host-ocab_session").split("=")[1]);
  const s = await db.query("SELECT token_hash FROM session");
  assert.ok(s.rows.every((x) => !Buffer.from(x.token_hash).toString("latin1").includes(token)));
  await nulstil();
});

test("log ud lukker sessionen på serveren", async () => {
  const c = cookie(await logInd(), "__Host-ocab_session");
  const ud = await app.inject({ method: "POST", url: "/logout", headers: { cookie: c, "sec-fetch-site": "same-origin" } });
  assert.equal(ud.statusCode, 303);
  assert.equal((await app.inject({ url: "/", headers: { cookie: c } })).statusCode, 303);
  await nulstil();
});

test(`kontoen låses efter ${MAKS_FORSOEG} forkerte forsøg`, async () => {
  for (let i = 0; i < MAKS_FORSOEG; i++) assert.equal((await trin1(EMAIL, "forkert-forkert-forkert")).statusCode, 401);
  const før = mails.length;
  assert.equal((await trin1(EMAIL, KODE)).statusCode, 401, "selv rigtig kode afvises, mens kontoen er låst");
  assert.equal(mails.length, før, "ingen mail, mens kontoen er låst");
  const { rows } = await db.query("SELECT count(*)::int AS n FROM loginforsoeg WHERE resultat = 'laast'");
  assert.equal(rows[0].n, 1);
  await nulstil();
});

test(`højst ${MAKS_MAILS} koder pr. kvarter`, async () => {
  for (let i = 0; i < MAKS_MAILS; i++) assert.equal((await trin1(EMAIL, KODE)).statusCode, 200);
  assert.equal((await trin1(EMAIL, KODE)).statusCode, 429);
  await nulstil();
});

test("hvis mailen ikke kan sendes, kommer man ikke ind", async () => {
  const a2 = await byggApp({ db, sikkerCookie: true, sendMail: async () => { throw new Error("nede"); } });
  const r = await a2.inject({ method: "POST", url: "/login", headers: H, payload: form({ email: EMAIL, kode: KODE }) });
  assert.equal(r.statusCode, 503);
  assert.equal(cookie(r, "__Host-ocab_session"), "");
  await a2.close();
  await nulstil();
});

test("for mange loginforsøg fra samme adresse bremses", async () => {
  let sidste = 0;
  for (let i = 0; i < 11; i++) sidste = (await trin1("x@y.dk", "a", "10.9.9.9")).statusCode;
  assert.equal(sidste, 429);
  await nulstil();
});

test("formularer fra andre hjemmesider afvises", async () => {
  const r1 = await app.inject({ method: "POST", url: "/logout", headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(r1.statusCode, 403);
  const r2 = await app.inject({ method: "POST", url: "/login", headers: { origin: "https://ond.example", host: "ocab.dk" } });
  assert.equal(r2.statusCode, 403);
});

test("ukendte adresser og skjulte filer afvises", async () => {
  assert.equal((await app.inject({ url: "/admin" })).statusCode, 404);
  for (const u of ["/assets/../app.ts", "/assets/%2e%2e/app.ts", "/assets/.env"]) {
    const r = await app.inject({ url: u });
    assert.ok([403, 404].includes(r.statusCode), `${u} gav ${r.statusCode}`);
    assert.ok(!r.body.includes("byggApp"));
  }
});

test("bag Railways proxy bruges kun den adresse, proxyen selv har sat", async () => {
  const a2 = await byggApp({ db, sikkerCookie: true, trustProxy: 1, sendMail: async () => {} });
  a2.get("/__ip", async (req) => req.ip);
  const r = await a2.inject({ url: "/__ip", remoteAddress: "10.1.1.1", headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.7" } });
  assert.equal(r.body, "203.0.113.7", "en forfalsket adresse forrest i listen må ikke bruges");
  await a2.close();
});

test("sager og materiel gemmes i databasen, kun efter login", async () => {
  const c = cookie(await logInd(), "__Host-ocab_session");
  const J = { cookie: c, "content-type": "application/json", "sec-fetch-site": "same-origin" };
  const api = (method: "GET" | "POST" | "PUT", u: string, body?: unknown, headers: Record<string, string> = J) =>
    app.inject({ method, url: u, headers, payload: body === undefined ? undefined : JSON.stringify(body) });

  assert.equal((await api("GET", "/api/data", undefined, {})).statusCode, 401);
  assert.equal((await api("POST", "/api/sager", { s: { nr: "2026-0001" } }, { "content-type": "application/json", "sec-fetch-site": "same-origin" })).statusCode, 401);
  assert.equal((await api("POST", "/api/sager", { s: { nr: "2026-0001" } }, { ...J, "sec-fetch-site": "cross-site" })).statusCode, 403);

  const tom = await api("GET", "/api/data");
  assert.equal(tom.statusCode, 200);
  assert.deepEqual(tom.json(), { sager: [], materiel: null, materielVersion: 0, lister: null, listerVersion: 0 });

  assert.equal((await api("POST", "/api/sager", { s: { nr: "26-1" }, d: null })).statusCode, 400, "ugyldigt sagsnummer");
  const ny = await api("POST", "/api/sager", { s: { nr: "2026-0001", adr: "Vej 1", status: "ny" }, d: { noter: ["a"] } });
  assert.equal(ny.statusCode, 201);
  assert.equal(ny.json().version, 1);
  assert.equal((await api("POST", "/api/sager", { s: { nr: "2026-0001" }, d: null })).statusCode, 409, "dobbelt sagsnummer");
  assert.equal((await api("POST", "/api/sager", { s: { nr: "2026-0002-01", parent: "2026-9999" }, d: null })).statusCode, 400, "ukendt hovedsag");
  assert.equal((await api("POST", "/api/sager", { s: { nr: "2026-0001-01", parent: "2026-0001" }, d: null })).statusCode, 201);

  const ret = await api("PUT", "/api/sager/2026-0001", { version: 1, s: { nr: "2026-0001", adr: "Vej 2", status: "aktiv" }, d: { noter: ["a", "b"] } });
  assert.equal(ret.statusCode, 200);
  assert.equal(ret.json().version, 2);
  assert.equal((await api("PUT", "/api/sager/2026-0001", { version: 1, s: { nr: "2026-0001" }, d: null })).statusCode, 409, "gammel version");
  assert.equal((await api("PUT", "/api/sager/2026-0777", { version: 1, s: { nr: "2026-0777" }, d: null })).statusCode, 404);
  assert.equal((await api("PUT", "/api/sager/2026-0001", { version: 2, s: { nr: "2026-0002" }, d: null })).statusCode, 400);

  assert.equal((await api("PUT", "/api/materiel", { version: 0, mat: [{ nr: "R1" }], retur: [] })).json().version, 1);
  assert.equal((await api("PUT", "/api/materiel", { version: 0, mat: [], retur: [] })).statusCode, 409);
  assert.equal((await api("PUT", "/api/materiel", { version: 1, mat: [{ nr: "R1" }, { nr: "T2" }], retur: [] })).json().version, 2);

  const lister = { kunder: ["Tryg", "Ny Kunde"], kinfo: { "Ny Kunde": { debnr: "123" } }, skader: ["Vandskade", "Rottesag"], driftleder: { Storskade: "A. B." } };
  assert.equal((await api("PUT", "/api/lister", { version: 0, data: lister })).json().version, 1);
  assert.equal((await api("PUT", "/api/lister", { version: 0, data: lister })).statusCode, 409);
  assert.equal((await api("PUT", "/api/lister", { version: 1, data: { kunder: ["x".repeat(500)] } })).statusCode, 400, "for lange navne afvises");
  assert.equal((await api("PUT", "/api/lister", { version: 1, data: { tillaeg: [{ navn: "Asbest", kost: -5 }] } })).statusCode, 400, "negativ pris på tillæg afvises");
  assert.equal((await api("PUT", "/api/lister", { version: 1, data: { kost: { ot50: 9 } } })).statusCode, 400, "urimelig overtidsfaktor afvises");
  assert.equal((await api("PUT", "/api/lister", { version: 1, data: { kost: { timelon: { san: -1 } } } })).statusCode, 400, "negativ timeløn afvises");
  assert.equal((await api("PUT", "/api/lister", { version: 1, data: { materialer: [{ navn: "Plast", enhed: "x".repeat(21) }] } })).statusCode, 400, "for lang enhed på materiale afvises");

  const data = (await api("GET", "/api/data")).json();
  assert.deepEqual(data.lister, lister);
  assert.equal(data.listerVersion, 1);
  assert.equal(data.sager.length, 2);
  const s1 = data.sager.find((x: { s: { nr: string } }) => x.s.nr === "2026-0001");
  assert.equal(s1.version, 2);
  assert.equal(s1.s.adr, "Vej 2");
  assert.deepEqual(s1.d, { noter: ["a", "b"] });
  assert.equal(data.materiel.mat.length, 2);
  assert.equal(data.materielVersion, 2);
  const { rows } = await db.query("SELECT p.sagsnummer FROM sag s JOIN sag p ON p.id = s.parent_id WHERE s.sagsnummer = '2026-0001-01'");
  assert.equal(rows[0].sagsnummer, "2026-0001");
  await nulstil();
});

test("billeder kan kun uploades som JPEG og hentes efter login", async () => {
  const c = cookie(await logInd(), "__Host-ocab_session");
  const H2 = { cookie: c, "sec-fetch-site": "same-origin" };
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const op = (url: string, method: "POST" | "PUT", payload: Buffer, type = "image/jpeg", h: Record<string, string> = H2) =>
    app.inject({ method, url, headers: { ...h, "content-type": type }, payload });

  assert.equal((await op("/api/sager/2026-0001/billeder", "POST", jpeg, "image/jpeg", { "sec-fetch-site": "same-origin" })).statusCode, 401);
  assert.equal((await op("/api/sager/2026-0001/billeder", "POST", Buffer.from("<svg onload=x>"), "image/jpeg")).statusCode, 415, "ikke et JPEG");
  assert.equal((await op("/api/sager/2026-0001/billeder", "POST", Buffer.from("<svg/>"), "image/svg+xml")).statusCode, 415, "svg afvises");
  assert.equal((await op("/api/sager/2026-0999/billeder", "POST", jpeg)).statusCode, 404);
  const ny = await op("/api/sager/2026-0001/billeder", "POST", jpeg);
  assert.equal(ny.statusCode, 201);
  const { id } = ny.json();
  assert.equal((await op(`/api/billeder/${id}/lille`, "PUT", jpeg.subarray(0, 500))).statusCode, 200);

  assert.equal((await app.inject({ url: `/api/billeder/${id}` })).statusCode, 401, "kræver login");
  const hent = await app.inject({ url: `/api/billeder/${id}`, headers: { cookie: c } });
  assert.equal(hent.statusCode, 200);
  assert.equal(hent.headers["content-type"], "image/jpeg");
  assert.equal(hent.rawPayload.length, jpeg.length);
  assert.equal((await app.inject({ url: `/api/billeder/${id}?lille=1`, headers: { cookie: c } })).rawPayload.length, 500);
  assert.equal((await app.inject({ url: "/api/billeder/../../etc", headers: { cookie: c } })).statusCode, 404);

  const del = await app.inject({ method: "DELETE", url: `/api/billeder/${id}`, headers: H2 });
  assert.equal(del.statusCode, 200);
  assert.equal((await app.inject({ url: `/api/billeder/${id}`, headers: { cookie: c } })).statusCode, 404);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM billede_fil");
  assert.equal(rows[0].n, 0, "filerne er slettet");
  await nulstil();
});

test("dokumenter: kun PDF/Office, ingen billeder, kræver login", async () => {
  const c = cookie(await logInd(), "__Host-ocab_session");
  const H2 = { cookie: c, "sec-fetch-site": "same-origin" };
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(3000, 32)]);
  const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(500, 1)]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
  const op = (navn: string, payload: Buffer, h: Record<string, string> = H2, nr = "2026-0001") =>
    app.inject({ method: "POST", url: `/api/sager/${nr}/dokumenter?navn=${encodeURIComponent(navn)}`, headers: { ...h, "content-type": "application/octet-stream" }, payload });

  assert.equal((await op("a.pdf", pdf, { "sec-fetch-site": "same-origin" })).statusCode, 401);
  assert.equal((await op("foto.jpg", jpeg)).statusCode, 415, "billeder afvises");
  assert.equal((await op("falsk.pdf", jpeg)).statusCode, 415, "indholdet skal passe til navnet");
  assert.equal((await op("x.html", Buffer.from("<html><script>alert(1)</script>"))).statusCode, 415);
  assert.equal((await op("a.pdf", pdf, H2, "2026-0999")).statusCode, 404);
  const ny = await op("../../Analyse æ.pdf", pdf);
  assert.equal(ny.statusCode, 201);
  const { id, navn } = ny.json();
  assert.equal(navn, "Analyse æ.pdf", "stien er fjernet");
  assert.equal((await op("Tilbud.docx", docx)).statusCode, 201);

  assert.equal((await app.inject({ url: `/api/dokumenter/${id}` })).statusCode, 401, "kræver login");
  const hent = await app.inject({ url: `/api/dokumenter/${id}`, headers: { cookie: c } });
  assert.equal(hent.statusCode, 200);
  assert.equal(hent.headers["content-type"], "application/pdf");
  assert.match(String(hent.headers["content-disposition"]), /^inline; filename="Analyse _.pdf"; filename\*=UTF-8''Analyse%20%C3%A6\.pdf$/);
  assert.equal(hent.headers["x-content-type-options"], "nosniff");
  assert.equal(hent.rawPayload.length, pdf.length);

  const del = await app.inject({ method: "DELETE", url: `/api/dokumenter/${id}`, headers: H2 });
  assert.equal(del.statusCode, 200);
  assert.equal((await app.inject({ url: `/api/dokumenter/${id}`, headers: { cookie: c } })).statusCode, 404);
  await db.query("DELETE FROM fil; DELETE FROM billede_fil;");
  await nulstil();
});

test("sagsmails: gyldige modtagere, bilag kun fra samme sag, kræver login", async () => {
  const c = cookie(await logInd(), "__Host-ocab_session");
  const H2 = { cookie: c, "sec-fetch-site": "same-origin" };
  const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(1000, 32)]);
  const up = await app.inject({ method: "POST", url: "/api/sager/2026-0001/dokumenter?navn=Rapport.pdf", headers: { ...H2, "content-type": "application/octet-stream" }, payload: pdf });
  const { id } = up.json();
  const send = (body: unknown, h: Record<string, string> = H2, nr = "2026-0001") => app.inject({ method: "POST", url: `/api/sager/${nr}/mails`, headers: h, payload: body as object });
  const ok = { til: ["a@eksempel.dk"], cc: [], emne: "Sag 2026-0001", tekst: "Hej", bilag: [id] };

  assert.equal((await send(ok, { "sec-fetch-site": "same-origin" })).statusCode, 401);
  assert.equal((await send({ ...ok, til: ["ikke en mail"] })).statusCode, 400);
  assert.equal((await send({ ...ok, til: ["a@b.dk\r\nBcc: x@y.dk"] })).statusCode, 400, "ingen header-injektion");
  assert.equal((await send({ ...ok, emne: "" })).statusCode, 400);
  assert.equal((await send({ ...ok, bilag: ["00000000-0000-4000-8000-000000000000"] })).statusCode, 400, "ukendt bilag");
  assert.equal((await send(ok, H2, "2026-0999")).statusCode, 404);
  const r = await send(ok);
  assert.equal(r.statusCode, 200);
  assert.equal(sagsmails.length, 1);
  assert.deepEqual(sagsmails[0].til, ["a@eksempel.dk"]);
  assert.equal(sagsmails[0].bilag[0].navn, "Rapport.pdf");
  assert.equal(sagsmails[0].bilag[0].data.length, pdf.length);
  assert.ok(sagsmails[0].svarTil.includes("@"), "svar går til brugeren");
  const { rows } = await db.query("SELECT haendelse FROM sagslog WHERE haendelse = 'mail_sendt'");
  assert.equal(rows.length, 1);
  await db.query("DELETE FROM sagslog; DELETE FROM fil; DELETE FROM billede_fil;");
  await nulstil();
});
