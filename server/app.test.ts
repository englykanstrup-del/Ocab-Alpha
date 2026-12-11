// Tester login, låsning og beskyttelse mod udefra kommende.
// Kræver TEST_DATABASE_URL til en tom testdatabase.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { migrer } from "./db/migrate.ts";
import { byggApp, MAKS_FORSOEG } from "./app.ts";
import { kodeForTrin, trinNu } from "./auth/totp.ts";

const url = process.env.TEST_DATABASE_URL;
const OPS = "en-lang-opsaetningskode-til-test-123";
const KODE = "korrekt-hest-batteri-haefteklamme";
let db: pg.Pool;
let app: Awaited<ReturnType<typeof byggApp>>;
let hemmelighed = "";
let ipNr = 1;
const ip = () => `10.0.0.${ipNr++}`;

const cookieFra = (res: { headers: Record<string, unknown> }) => {
  const c = res.headers["set-cookie"];
  const s = Array.isArray(c) ? c[0] : String(c ?? "");
  return s.split(";")[0];
};

async function login(email: string, kode: string, totp: string, remoteAddress = ip()) {
  return app.inject({
    method: "POST", url: "/login", remoteAddress,
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
    payload: new URLSearchParams({ email, kode, totp }).toString(),
  });
}

before(async () => {
  if (!url) throw new Error("Sæt TEST_DATABASE_URL");
  db = new pg.Pool({ connectionString: url });
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrer(url);
  app = await byggApp({ db, sikkerCookie: true, opsaetningKode: OPS });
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
    method: "POST", url: "/opsaetning", remoteAddress: ip(),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ ops: "forkert", navn: "X", email: "x@x.dk", kode: KODE, kode2: KODE }).toString(),
  });
  assert.equal(r.statusCode, 401);
});

test("første bruger oprettes med godkender-app, og derefter lukker opsætningen", async () => {
  const a = ip();
  const r = await app.inject({
    method: "POST", url: "/opsaetning", remoteAddress: a,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ ops: OPS, navn: "Test Leder", email: "Leder@Ocab.dk", kode: KODE, kode2: KODE }).toString(),
  });
  assert.equal(r.statusCode, 200);
  hemmelighed = /<code>([A-Z2-7 ]+)<\/code>/.exec(r.body)![1].replace(/ /g, "");
  const { rows } = await db.query("SELECT adgangskode_hash FROM login");
  assert.ok(rows[0].adgangskode_hash.startsWith("scrypt$"), "koden gemmes kun som hash");
  assert.ok(!rows[0].adgangskode_hash.includes(KODE));

  const b = await app.inject({
    method: "POST", url: "/opsaetning/bekraeft", remoteAddress: a,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ email: "leder@ocab.dk", totp: kodeForTrin(hemmelighed, trinNu()) }).toString(),
  });
  assert.equal(b.statusCode, 200);
  assert.equal((await app.inject({ url: "/opsaetning" })).statusCode, 404);
});

test("forkert adgangskode eller manglende engangskode giver ikke adgang", async () => {
  const r1 = await login("leder@ocab.dk", "forkert-forkert-forkert", kodeForTrin(hemmelighed, trinNu() + 1));
  assert.equal(r1.statusCode, 401);
  const r2 = await login("leder@ocab.dk", KODE, "000000");
  assert.equal(r2.statusCode, 401);
  const r3 = await login("findes@ikke.dk", KODE, "123456");
  assert.equal(r3.statusCode, 401);
  await db.query("UPDATE login SET fejl_i_traek = 0");
});

test("rigtigt login giver en sikker cookie, og samme engangskode kan ikke bruges igen", async () => {
  const totp = kodeForTrin(hemmelighed, trinNu() + 1);
  const r = await login("leder@ocab.dk", KODE, totp);
  assert.equal(r.statusCode, 303);
  const sc = String(r.headers["set-cookie"]);
  assert.match(sc, /__Host-ocab_session=/);
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /Secure/);
  assert.match(sc, /SameSite=Strict/);

  const side = await app.inject({ url: "/", headers: { cookie: cookieFra(r) } });
  assert.equal(side.statusCode, 200);
  assert.match(side.body, /<script nonce="[^"]+">/);
  assert.match(side.body, /const ME="Test Leder";/);
  const nonce = /<script nonce="([^"]+)">/.exec(side.body)![1];
  assert.match(String(side.headers["content-security-policy"]), new RegExp(`'nonce-${nonce.replace(/[+/=]/g, "\\$&")}'`));

  const mig = await app.inject({ url: "/api/mig", headers: { cookie: cookieFra(r) } });
  assert.equal(mig.json().email, "leder@ocab.dk");

  const igen = await login("leder@ocab.dk", KODE, totp);
  assert.equal(igen.statusCode, 401, "samme engangskode må ikke virke to gange");
  await db.query("UPDATE login SET fejl_i_traek = 0");
});

test("databasen kender kun en hash af sessionen", async () => {
  await db.query("UPDATE login SET sidste_totp_trin = NULL");
  const r = await login("leder@ocab.dk", KODE, kodeForTrin(hemmelighed, trinNu()));
  assert.equal(r.statusCode, 303);
  const token = decodeURIComponent(cookieFra(r).split("=")[1]);
  const { rows } = await db.query("SELECT token_hash FROM session");
  assert.ok(rows.length > 0);
  assert.ok(rows.every((x) => !Buffer.from(x.token_hash).toString("latin1").includes(token)));
});

test("log ud lukker sessionen på serveren", async () => {
  await db.query("UPDATE login SET sidste_totp_trin = NULL");
  const r = await login("leder@ocab.dk", KODE, kodeForTrin(hemmelighed, trinNu() - 1));
  assert.equal(r.statusCode, 303);
  const c = cookieFra(r);
  const ud = await app.inject({ method: "POST", url: "/logout", headers: { cookie: c, "sec-fetch-site": "same-origin" } });
  assert.equal(ud.statusCode, 303);
  assert.equal((await app.inject({ url: "/", headers: { cookie: c } })).statusCode, 303);
});

test(`kontoen låses efter ${MAKS_FORSOEG} forkerte forsøg`, async () => {
  await db.query("UPDATE login SET sidste_totp_trin = NULL, fejl_i_traek = 0, laast_til = NULL");
  for (let i = 0; i < MAKS_FORSOEG; i++) {
    assert.equal((await login("leder@ocab.dk", "forkert-forkert-forkert", "123456")).statusCode, 401);
  }
  const r = await login("leder@ocab.dk", KODE, kodeForTrin(hemmelighed, trinNu()));
  assert.equal(r.statusCode, 401, "selv rigtig kode afvises, mens kontoen er låst");
  const { rows } = await db.query("SELECT count(*)::int AS n FROM loginforsoeg WHERE resultat = 'laast'");
  assert.ok(rows[0].n >= 1);
  await db.query("UPDATE login SET laast_til = NULL, fejl_i_traek = 0");
});

test("for mange loginforsøg fra samme adresse bremses", async () => {
  const a = "10.9.9.9";
  let sidste = 0;
  for (let i = 0; i < 11; i++) sidste = (await login("x@y.dk", "a", "1", a)).statusCode;
  assert.equal(sidste, 429);
});

test("formularer fra andre hjemmesider afvises", async () => {
  const r1 = await app.inject({ method: "POST", url: "/logout", headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(r1.statusCode, 403);
  const r2 = await app.inject({ method: "POST", url: "/logout", headers: { origin: "https://ond.example", host: "ocab.dk" } });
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
  const a2 = await byggApp({ db, sikkerCookie: true, trustProxy: 1 });
  a2.get("/__ip", async (req) => req.ip);
  const r = await a2.inject({ url: "/__ip", remoteAddress: "10.1.1.1", headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.7" } });
  assert.equal(r.body, "203.0.113.7", "en forfalsket adresse forrest i listen må ikke bruges");
  await a2.close();
});
