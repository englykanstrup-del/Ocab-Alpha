// Ocab Alpha-serveren. Alt er lukket, medmindre man er logget ind.
// Kun /login, /opsaetning (første gang), /health og ikoner/skrifttyper kan nås uden login.
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import fastifyStatic from "@fastify/static";
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { hashKode, tjekKode, kodeKrav } from "./auth/kode.ts";
import { nyKode, tjekKodeFraMail, sendtFornylig, skjulMail, KODE_MIN, MAKS_MAILS } from "./auth/engangskode.ts";
import { lavMailSender, lavSagsmailSender, type SendMail, type SendSagsmail } from "./auth/mail.ts";
import { sagsmailApi } from "./sagsmails.ts";
import { alphaApi } from "./api.ts";
import { geoApi, type Hent } from "./geo.ts";
import { billedApi } from "./billeder.ts";
import { dokumentApi } from "./dokumenter.ts";
import { lavLager, type Lager } from "./lager.ts";
import { nySession, hentSession, sletSession, type Bruger, MAKS_DAGE } from "./auth/session.ts";

const rod = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALPHA_HTML = readFileSync(join(rod, "apps/alpha/index.html"), "utf8");

export const MAKS_FORSOEG = 5;       // forkerte forsøg i træk, før kontoen låses
export const LAAS_MIN = 15;          // så længe er den låst

export type Indstillinger = {
  db: pg.Pool;
  sikkerCookie?: boolean;    // false kun ved udvikling på egen PC uden https
  trustProxy?: number;       // antal proxyer foran serveren (1 på Railway). Ikke true: så kan IP forfalskes
  opsaetningKode?: string;   // engangskode til at oprette første bruger
  sendMail?: SendMail;       // sender koder på mail (Resend). Kan udskiftes i tests
  sendSagsmail?: SendSagsmail; // sender mails fra sager (Resend). Kan udskiftes i tests
  logger?: boolean;
  lager?: Lager;             // hvor billedfiler gemmes (bucket eller database)
  hent?: Hent;               // adresser og vejlængder til Kort. Kan udskiftes i tests
};

declare module "fastify" {
  interface FastifyRequest { bruger: Bruger | null; nonce: string }
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function side(titel: string, indhold: string) {
  return `<!DOCTYPE html><html lang="da"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>${esc(titel)} · Ocab Alpha</title><link rel="icon" href="/assets/icon-192.png"><link rel="apple-touch-icon" href="/assets/icon-180.png">
<style>
@font-face{font-family:Barlow;font-weight:400;src:url(/assets/fonts/barlow-latin-400-normal.woff2) format("woff2")}
@font-face{font-family:Barlow;font-weight:600;src:url(/assets/fonts/barlow-latin-600-normal.woff2) format("woff2")}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f5f7;color:#1c2b36;font:16px/1.5 Barlow,system-ui,sans-serif;padding:16px}
main{width:100%;max-width:380px;background:#fff;border:1px solid #dfe5ea;border-radius:4px;padding:28px 28px 24px}
img.logo{display:block;width:120px;margin:0 auto 6px}.sub{text-align:center;color:#64727d;font-size:13px;letter-spacing:.2em;margin:0 0 22px}
h1{font-size:19px;font-weight:600;margin:0 0 16px}label{display:block;font-size:13.5px;color:#64727d;margin:12px 0 4px}
input{width:100%;font:inherit;font-size:16px;padding:10px 12px;border:1px solid #cdd5db;border-radius:4px;background:#fff;color:inherit}
input:focus{outline:2px solid #0f2a3f;outline-offset:1px}
button{margin-top:20px;width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:4px;background:#0f2a3f;color:#fff;cursor:pointer}
.fejl{background:#fbf3e4;border:1px solid #e8cf9f;color:#7a5410;padding:9px 12px;border-radius:4px;font-size:14.5px;margin:0 0 6px}
.note{font-size:13.5px;color:#64727d;margin:14px 0 0}.qr{display:block;width:200px;height:200px;margin:8px auto}code{word-break:break-all;font-size:14px}
</style></head><body><main><img class="logo" src="/assets/logo.svg" alt="Ocab"><p class="sub">ALPHA</p>${indhold}</main></body></html>`;
}

function loginSide(fejl = "", email = "") {
  return side("Log ind", `<h1>Log ind</h1>${fejl ? `<p class="fejl" role="alert">${esc(fejl)}</p>` : ""}
<form method="post" action="/login">
<label for="email">E-mail</label><input id="email" name="email" type="email" autocomplete="username" required value="${esc(email)}">
<label for="kode">Adgangskode</label><input id="kode" name="kode" type="password" autocomplete="current-password" required>
<button type="submit">Fortsæt</button></form>
<p class="note">Derefter sender vi en kode til din mail. Kontoen låses i ${LAAS_MIN} minutter efter ${MAKS_FORSOEG} forkerte forsøg.</p>`);
}

function kodeSide(skjult: string, fejl = "") {
  return side("Kode fra mail", `<h1>Tjek din mail</h1>${fejl ? `<p class="fejl" role="alert">${esc(fejl)}</p>` : ""}
${skjult ? `<p>Vi har sendt en 6-cifret kode til ${esc(skjult)}.</p>` : ""}
<form method="post" action="/login/kode">
<label for="kode">Kode fra mailen</label><input id="kode" name="kode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required autofocus>
<button type="submit">Log ind</button></form>
<p class="note">Koden virker i ${KODE_MIN} minutter. Ingen mail? Kig i spam, eller <a href="/login">log ind igen</a> for at få en ny kode.</p>`);
}

const tekst = (v: unknown, maks = 300) => (typeof v === "string" ? v.trim().slice(0, maks) : "");

export async function byggApp(ind: Indstillinger) {
  const { db } = ind;
  const sikker = ind.sikkerCookie ?? true;
  const COOKIE = sikker ? "__Host-ocab_session" : "ocab_session";
  const TRIN = sikker ? "__Host-ocab_trin" : "ocab_trin";   // mellem adgangskode og kode fra mail
  const sendMail = ind.sendMail ?? lavMailSender(process.env);
  const app = Fastify({
    logger: ind.logger ?? false,
    // Stol kun på det antal proxyer, vi selv står bag. Resten af X-Forwarded-For kan være forfalsket.
    trustProxy: ind.trustProxy ? (_adr: string, i: number) => i < ind.trustProxy! : false,
    bodyLimit: 1024 * 1024,
    // Fejl vises aldrig med detaljer for brugeren
  });

  await app.register(helmet, {
    contentSecurityPolicy: false, // sættes herunder med en ny nonce pr. side
    crossOriginEmbedderPolicy: false,
    hsts: { maxAge: 31536000, includeSubDomains: true },
    referrerPolicy: { policy: "same-origin" }, // "no-referrer" får browseren til at sende Origin: null på formularer
    frameguard: { action: "deny" },
  });
  await app.register(cookie);
  await app.register(formbody, { bodyLimit: 20 * 1024 });
  await app.register(rateLimit, { max: 600, timeWindow: "1 minute" });
  await app.register(fastifyStatic, {
    root: join(rod, "apps/alpha/public"),
    prefix: "/assets/",
    index: false,
    dotfiles: "deny",
    maxAge: "7d",
  });

  app.decorateRequest("bruger", null);
  app.decorateRequest("nonce", "");

  app.addHook("onRequest", async (req, rep) => {
    req.nonce = randomBytes(16).toString("base64");
    rep.header("X-Robots-Tag", "noindex, nofollow");
    rep.header("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()");
    rep.header(
      "Content-Security-Policy",
      [
        "default-src 'none'",
        `script-src 'nonce-${req.nonce}'`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https://tile.openstreetmap.org",
        "font-src 'self'",
        "connect-src 'self'",
        "manifest-src 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join("; "),
    );
    // Ændringer må kun komme fra vores egne sider (beskytter mod falske formularer på andre sider).
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const site = req.headers["sec-fetch-site"];
      if (site && site !== "same-origin" && site !== "none") return afvis(rep);
      const origin = req.headers.origin;
      if (origin && origin !== "null") {
        let vaert = "";
        try { vaert = new URL(origin).host; } catch { /* ugyldig */ }
        if (vaert !== req.headers.host) return afvis(rep);
      } else if (origin === "null") return afvis(rep);
    }
    req.bruger = await hentSession(db, req.cookies[COOKIE]);
  });

  function afvis(rep: FastifyReply) {
    return rep.code(403).type("text/plain; charset=utf-8").send("Afvist.");
  }

  app.setErrorHandler((fejl: { statusCode?: number }, req, rep) => {
    const kode = fejl.statusCode && fejl.statusCode >= 400 && fejl.statusCode < 500 ? fejl.statusCode : 500;
    if (kode === 500) req.log.error(fejl);
    rep.code(kode).type("text/plain; charset=utf-8").send(kode === 429 ? "For mange forespørgsler. Vent lidt." : "Der skete en fejl.");
  });
  app.setNotFoundHandler((_req, rep) => rep.code(404).type("text/plain; charset=utf-8").send("Findes ikke."));

  const kraevLogin = async (req: FastifyRequest, rep: FastifyReply) => {
    if (!req.bruger) {
      if (req.url.startsWith("/api/")) return rep.code(401).send({ fejl: "Ikke logget ind" });
      return rep.redirect("/login", 303);
    }
  };

  const saetCookie = (rep: FastifyReply, token: string) =>
    rep.setCookie(COOKIE, token, {
      path: "/", httpOnly: true, secure: sikker, sameSite: "strict", maxAge: MAKS_DAGE * 86400,
    });

  // ---------- Åbne sider ----------
  app.get("/health", async () => ({ ok: true }));
  app.get("/robots.txt", async (_r, rep) => rep.type("text/plain").send("User-agent: *\nDisallow: /\n"));

  const html = (rep: FastifyReply, s: string, c = 200) =>
    rep.code(c).type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(s);
  const saetTrin = (rep: FastifyReply, noegle: string) =>
    rep.setCookie(TRIN, noegle, { path: "/", httpOnly: true, secure: sikker, sameSite: "strict", maxAge: KODE_MIN * 60 });
  const rydTrin = (rep: FastifyReply) =>
    rep.clearCookie(TRIN, { path: "/", httpOnly: true, secure: sikker, sameSite: "strict" });
  const log = (email: string, req: FastifyRequest, resultat: string) =>
    db.query("INSERT INTO loginforsoeg (email, ip, enhed, resultat) VALUES ($1, $2, $3, $4)",
      [email, req.ip, tekst(req.headers["user-agent"], 300), resultat]);
  const tælFejl = (id: string) =>
    db.query(
      `UPDATE login SET
         fejl_i_traek = CASE WHEN fejl_i_traek + 1 >= $2 THEN 0 ELSE fejl_i_traek + 1 END,
         laast_til    = CASE WHEN fejl_i_traek + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE laast_til END
       WHERE medarbejder_id = $1`,
      [id, MAKS_FORSOEG, LAAS_MIN],
    );
  const sendKode = (til: string, kode: string) =>
    sendMail(til, `Din kode til Ocab Alpha: ${kode}`,
      `Din kode til Ocab Alpha er: ${kode}\n\nKoden virker i ${KODE_MIN} minutter og kan kun bruges én gang.\n\n` +
      `Har du ikke selv prøvet at logge ind, så skift din adgangskode med det samme. Nogen kender den.`);

  app.get("/login", async (req, rep) => {
    if (req.bruger) return rep.redirect("/", 303);
    return html(rep, loginSide());
  });

  const loginGraense = { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } };
  const nejTekst = "Forkert e-mail eller adgangskode. Kontoen kan også være låst i et kvarter.";

  // Trin 1: e-mail og adgangskode. Er de rigtige, sendes en kode på mail.
  app.post("/login", loginGraense, async (req, rep) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const email = tekst(b.email, 200).toLowerCase(), kode = tekst(b.kode, 200);
    const { rows } = await db.query(
      `SELECT l.medarbejder_id, l.adgangskode_hash, l.email, l.laast_til > now() AS laast
         FROM login l JOIN medarbejder m ON m.id = l.medarbejder_id
        WHERE lower(l.email) = $1 AND l.bekraeftet AND m.aktiv AND m.arkiveret_tid IS NULL`,
      [email],
    );
    const l = rows[0];
    if (!l) { await tjekKode(kode, null); await log(email, req, "ukendt"); return html(rep, loginSide(nejTekst, email), 401); }
    if (l.laast) { await tjekKode(kode, null); await log(email, req, "laast"); return html(rep, loginSide(nejTekst, email), 401); }
    if (!(await tjekKode(kode, l.adgangskode_hash))) {
      await tælFejl(l.medarbejder_id); await log(email, req, "forkert");
      return html(rep, loginSide(nejTekst, email), 401);
    }
    if ((await sendtFornylig(db, l.medarbejder_id)) >= MAKS_MAILS) {
      await log(email, req, "for_mange_mails");
      return html(rep, loginSide("Der er sendt mange koder lige nu. Vent et kvarter, og prøv igen.", email), 429);
    }
    const ny = await nyKode(db, l.medarbejder_id, "login");
    try { await sendKode(l.email, ny.kode); } catch (e) {
      req.log.error(e);
      return html(rep, loginSide("Koden kunne ikke sendes på mail. Prøv igen om lidt.", email), 503);
    }
    await log(email, req, "kode_sendt");
    saetTrin(rep, ny.noegle);
    return html(rep, kodeSide(skjulMail(l.email)));
  });

  // Trin 2: koden fra mailen.
  app.post("/login/kode", loginGraense, async (req, rep) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const svar = await tjekKodeFraMail(db, req.cookies[TRIN], tekst(b.kode, 10), "login");
    if (!svar.ok) {
      if (svar.medarbejderId) await tælFejl(svar.medarbejderId);
      await log("", req, "forkert_kode");
      if (svar.slut) { rydTrin(rep); return html(rep, loginSide("Koden er udløbet eller brugt op. Log ind igen for at få en ny."), 401); }
      return html(rep, kodeSide("", "Koden passer ikke. Prøv igen."), 401);
    }
    const { rows } = await db.query(
      `UPDATE login SET fejl_i_traek = 0, laast_til = NULL, sidst_logget_ind = now()
        WHERE medarbejder_id = $1 AND (laast_til IS NULL OR laast_til < now()) RETURNING email`,
      [svar.medarbejderId],
    );
    rydTrin(rep);
    if (!rows[0]) return html(rep, loginSide(nejTekst), 401);
    await log(rows[0].email, req, "ok");
    saetCookie(rep, await nySession(db, svar.medarbejderId, req.ip, tekst(req.headers["user-agent"], 300)));
    return rep.redirect("/", 303);
  });

  app.post("/logout", async (req, rep) => {
    await sletSession(db, req.cookies[COOKIE]);
    rep.clearCookie(COOKIE, { path: "/", secure: sikker, httpOnly: true, sameSite: "strict" });
    return rep.redirect("/login", 303);
  });

  // ---------- Første opsætning (kun mens der ikke findes en bruger) ----------
  const opsKode = ind.opsaetningKode && ind.opsaetningKode.length >= 20 ? ind.opsaetningKode : null;
  const harBruger = async () => (await db.query("SELECT 1 FROM login WHERE bekraeftet LIMIT 1")).rowCount! > 0;
  const lige = (a: string, b: string) =>
    timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
  const opsForm = (fejl = "") => side("Opsætning", `<h1>Opret din bruger</h1>${fejl ? `<p class="fejl" role="alert">${esc(fejl)}</p>` : ""}
<form method="post" action="/opsaetning">
<label for="ops">Opsætningskode (fra Railway)</label><input id="ops" name="ops" type="password" required>
<label for="navn">Dit navn</label><input id="navn" name="navn" required autocomplete="name">
<label for="email">E-mail (her kommer dine koder)</label><input id="email" name="email" type="email" required autocomplete="username">
<label for="kode">Ny adgangskode (mindst 14 tegn)</label><input id="kode" name="kode" type="password" minlength="14" required autocomplete="new-password">
<label for="kode2">Gentag adgangskode</label><input id="kode2" name="kode2" type="password" minlength="14" required autocomplete="new-password">
<button type="submit">Fortsæt</button></form>`);

  app.get("/opsaetning", async (_req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    return html(rep, opsForm());
  });

  app.post("/opsaetning", loginGraense, async (req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (!lige(tekst(b.ops, 200), opsKode)) {
      await log("opsaetning", req, "forkert");
      return html(rep, opsForm("Forkert opsætningskode."), 401);
    }
    const navn = tekst(b.navn, 100), email = tekst(b.email, 200).toLowerCase(), kode = tekst(b.kode, 200);
    if (!navn || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return html(rep, opsForm("Skriv navn og en gyldig e-mail."), 400);
    const krav = kodeKrav(kode);
    if (krav) return html(rep, opsForm(krav), 400);
    if (kode !== tekst(b.kode2, 200)) return html(rep, opsForm("De to adgangskoder er ikke ens."), 400);

    const hash = await hashKode(kode);
    const k = await db.connect();
    let id = "";
    try {
      await k.query("BEGIN");
      // Fjern en tidligere, ikke færdiggjort opsætning
      const gl = await k.query("DELETE FROM login WHERE NOT bekraeftet RETURNING medarbejder_id");
      for (const r of gl.rows) {
        await k.query("DELETE FROM login_kode WHERE medarbejder_id = $1", [r.medarbejder_id]);
        await k.query("DELETE FROM medarbejder WHERE id = $1", [r.medarbejder_id]);
      }
      const m = await k.query("INSERT INTO medarbejder (navn, email, rolle) VALUES ($1, $2, 'admin') RETURNING id", [navn, email]);
      id = m.rows[0].id;
      await k.query("INSERT INTO login (medarbejder_id, email, adgangskode_hash) VALUES ($1, $2, $3)", [id, email, hash]);
      await k.query("COMMIT");
    } catch (e) { await k.query("ROLLBACK"); throw e; } finally { k.release(); }

    const ny = await nyKode(db, id, "opsaetning");
    try { await sendKode(email, ny.kode); } catch (e) {
      req.log.error(e);
      return html(rep, opsForm("Mailen kunne ikke sendes. Tjek RESEND_API_KEY og MAIL_FRA i Railway, og prøv igen."), 503);
    }
    saetTrin(rep, ny.noegle);
    return html(rep, side("Bekræft mail", `<h1>Tjek din mail</h1>
<p>Vi har sendt en 6-cifret kode til ${esc(skjulMail(email))}. Det er sådan, du logger ind fremover.</p>
<form method="post" action="/opsaetning/bekraeft">
<label for="kode">Kode fra mailen</label><input id="kode" name="kode" inputmode="numeric" autocomplete="one-time-code" required autofocus>
<button type="submit">Bekræft og afslut</button></form>`));
  });

  app.post("/opsaetning/bekraeft", loginGraense, async (req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const svar = await tjekKodeFraMail(db, req.cookies[TRIN], tekst(b.kode, 10), "opsaetning");
    if (!svar.ok) {
      if (svar.slut) rydTrin(rep);
      return html(rep, side("Opsætning", `<h1>Koden passede ikke</h1>
<p>${svar.slut ? "Koden er udløbet eller brugt op. Start forfra." : "Gå tilbage, og prøv igen."}</p><p><a href="/opsaetning">Start forfra</a></p>`), 400);
    }
    await db.query("UPDATE login SET bekraeftet = true WHERE medarbejder_id = $1", [svar.medarbejderId]);
    rydTrin(rep);
    return html(rep, side("Klar", `<h1>Din bruger er klar</h1>
<p>Opsætningssiden er nu lukket for altid. Fjern variablen OPSAETNING_KODE i Railway.</p><p><a href="/login">Gå til log ind</a></p>`));
  });

  // ---------- Kun for brugere, der er logget ind ----------
  app.get("/", { preHandler: kraevLogin }, async (req, rep) => {
    const html = ALPHA_HTML
      .replaceAll("<script>", `<script nonce="${req.nonce}">`)
      .replace('const ME="Mr. Kanstrup";', `const ME=${JSON.stringify(req.bruger!.navn).replace(/</g, "\\u003c")};`)
      .replace("const SERVER=false;", "const SERVER=true;");
    return rep.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(html);
  });

  alphaApi(app, db, kraevLogin);
  geoApi(app, kraevLogin, { hent: ind.hent });
  const lager = ind.lager ?? lavLager(process.env, db);
  billedApi(app, db, lager, kraevLogin);
  dokumentApi(app, db, lager, kraevLogin);
  sagsmailApi(app, db, lager, ind.sendSagsmail ?? lavSagsmailSender(process.env), kraevLogin);

  app.get("/api/mig", { preHandler: kraevLogin }, async (req) => {
    const { id, navn, rolle, email } = req.bruger!;
    return { id, navn, rolle, email };
  });

  return app;
}
