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
import QRCode from "qrcode";
import { hashKode, tjekKode, kodeKrav } from "./auth/kode.ts";
import { nyHemmelighed, tjekTotp, otpauthUrl } from "./auth/totp.ts";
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
  logger?: boolean;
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
<label for="totp">Kode fra godkender-appen</label><input id="totp" name="totp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required>
<button type="submit">Log ind</button></form>
<p class="note">Kontoen låses i ${LAAS_MIN} minutter efter ${MAKS_FORSOEG} forkerte forsøg.</p>`);
}

const tekst = (v: unknown, maks = 300) => (typeof v === "string" ? v.trim().slice(0, maks) : "");

export async function byggApp(ind: Indstillinger) {
  const { db } = ind;
  const sikker = ind.sikkerCookie ?? true;
  const COOKIE = sikker ? "__Host-ocab_session" : "ocab_session";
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
        "img-src 'self' data: blob:",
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

  app.get("/login", async (req, rep) => {
    if (req.bruger) return rep.redirect("/", 303);
    return rep.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(loginSide());
  });

  const loginGraense = { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } };

  app.post("/login", loginGraense, async (req, rep) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const email = tekst(b.email, 200).toLowerCase();
    const kode = tekst(b.kode, 200), totp = tekst(b.totp, 10);
    const ip = req.ip, enhed = tekst(req.headers["user-agent"], 300);
    const log = (resultat: string) =>
      db.query("INSERT INTO loginforsoeg (email, ip, enhed, resultat) VALUES ($1, $2, $3, $4)", [email, ip, enhed, resultat]);
    const nej = () =>
      rep.code(401).type("text/html; charset=utf-8").header("Cache-Control", "no-store")
        .send(loginSide("Forkert e-mail, adgangskode eller kode. Kontoen kan også være låst i et kvarter.", email));

    const { rows } = await db.query(
      `SELECT l.medarbejder_id, l.adgangskode_hash, l.totp_hemmelighed, l.totp_bekraeftet, l.sidste_totp_trin,
              l.laast_til > now() AS laast
         FROM login l JOIN medarbejder m ON m.id = l.medarbejder_id
        WHERE lower(l.email) = $1 AND m.aktiv AND m.arkiveret_tid IS NULL`,
      [email],
    );
    const l = rows[0];
    if (!l) { await tjekKode(kode, null); await log("ukendt"); return nej(); }
    if (l.laast) { await tjekKode(kode, null); await log("laast"); return nej(); }

    const kodeOk = await tjekKode(kode, l.adgangskode_hash);
    const trin = l.totp_hemmelighed && l.totp_bekraeftet ? tjekTotp(l.totp_hemmelighed, totp) : null;
    const totpOk = trin !== null && (l.sidste_totp_trin == null || trin > Number(l.sidste_totp_trin));

    if (!kodeOk || !totpOk) {
      await db.query(
        `UPDATE login SET
           fejl_i_traek = CASE WHEN fejl_i_traek + 1 >= $2 THEN 0 ELSE fejl_i_traek + 1 END,
           laast_til    = CASE WHEN fejl_i_traek + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE laast_til END
         WHERE medarbejder_id = $1`,
        [l.medarbejder_id, MAKS_FORSOEG, LAAS_MIN],
      );
      await log("forkert");
      return nej();
    }
    await db.query(
      `UPDATE login SET fejl_i_traek = 0, laast_til = NULL, sidst_logget_ind = now(), sidste_totp_trin = $2
        WHERE medarbejder_id = $1`,
      [l.medarbejder_id, trin],
    );
    await log("ok");
    saetCookie(rep, await nySession(db, l.medarbejder_id, ip, enhed));
    return rep.redirect("/", 303);
  });

  app.post("/logout", async (req, rep) => {
    await sletSession(db, req.cookies[COOKIE]);
    rep.clearCookie(COOKIE, { path: "/", secure: sikker, httpOnly: true, sameSite: "strict" });
    return rep.redirect("/login", 303);
  });

  // ---------- Første opsætning (kun mens der ikke findes en bruger) ----------
  const opsKode = ind.opsaetningKode && ind.opsaetningKode.length >= 20 ? ind.opsaetningKode : null;
  const harBruger = async () =>
    (await db.query("SELECT 1 FROM login WHERE totp_bekraeftet LIMIT 1")).rowCount! > 0;
  const lige = (a: string, b: string) => {
    const x = createHash("sha256").update(a).digest(), y = createHash("sha256").update(b).digest();
    return timingSafeEqual(x, y);
  };
  const opsForm = (fejl = "") => side("Opsætning", `<h1>Opret din bruger</h1>${fejl ? `<p class="fejl" role="alert">${esc(fejl)}</p>` : ""}
<form method="post" action="/opsaetning">
<label for="ops">Opsætningskode (fra Railway)</label><input id="ops" name="ops" type="password" required>
<label for="navn">Dit navn</label><input id="navn" name="navn" required autocomplete="name">
<label for="email">E-mail</label><input id="email" name="email" type="email" required autocomplete="username">
<label for="kode">Ny adgangskode (mindst 14 tegn)</label><input id="kode" name="kode" type="password" minlength="14" required autocomplete="new-password">
<label for="kode2">Gentag adgangskode</label><input id="kode2" name="kode2" type="password" minlength="14" required autocomplete="new-password">
<button type="submit">Fortsæt</button></form>`);

  app.get("/opsaetning", async (_req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    return rep.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(opsForm());
  });

  app.post("/opsaetning", loginGraense, async (req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const html = (s: string, c = 400) => rep.code(c).type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(s);
    if (!lige(tekst(b.ops, 200), opsKode)) {
      await db.query("INSERT INTO loginforsoeg (email, ip, resultat) VALUES ('opsaetning', $1, 'forkert')", [req.ip]);
      return html(opsForm("Forkert opsætningskode."), 401);
    }
    const navn = tekst(b.navn, 100), email = tekst(b.email, 200).toLowerCase(), kode = tekst(b.kode, 200);
    if (!navn || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return html(opsForm("Skriv navn og en gyldig e-mail."));
    const krav = kodeKrav(kode);
    if (krav) return html(opsForm(krav));
    if (kode !== tekst(b.kode2, 200)) return html(opsForm("De to adgangskoder er ikke ens."));

    const hemmelighed = nyHemmelighed();
    const hash = await hashKode(kode);
    const k = await db.connect();
    try {
      await k.query("BEGIN");
      // Fjern en tidligere, ikke færdiggjort opsætning
      const gl = await k.query("DELETE FROM login WHERE NOT totp_bekraeftet RETURNING medarbejder_id");
      for (const r of gl.rows) await k.query("DELETE FROM medarbejder WHERE id = $1", [r.medarbejder_id]);
      const m = await k.query("INSERT INTO medarbejder (navn, email, rolle) VALUES ($1, $2, 'admin') RETURNING id", [navn, email]);
      await k.query(
        "INSERT INTO login (medarbejder_id, email, adgangskode_hash, totp_hemmelighed) VALUES ($1, $2, $3, $4)",
        [m.rows[0].id, email, hash, hemmelighed],
      );
      await k.query("COMMIT");
    } catch (e) { await k.query("ROLLBACK"); throw e; } finally { k.release(); }

    const url = otpauthUrl(hemmelighed, email);
    const qr = await QRCode.toDataURL(url, { margin: 1, width: 400 });
    return html(side("Godkender-app", `<h1>Sæt godkender-appen op</h1>
<p>Scan koden med Microsoft Authenticator eller Google Authenticator på din telefon.</p>
<img class="qr" src="${qr}" alt="QR-kode til godkender-appen">
<p class="note">Kan du ikke scanne, så tast denne nøgle i appen:<br><code>${esc(hemmelighed.match(/.{1,4}/g)!.join(" "))}</code></p>
<form method="post" action="/opsaetning/bekraeft"><input type="hidden" name="email" value="${esc(email)}">
<label for="totp">Skriv den 6-cifrede kode fra appen</label><input id="totp" name="totp" inputmode="numeric" autocomplete="one-time-code" required>
<button type="submit">Bekræft og afslut</button></form>`), 200);
  });

  app.post("/opsaetning/bekraeft", loginGraense, async (req, rep) => {
    if (!opsKode || (await harBruger())) return rep.callNotFound();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const email = tekst(b.email, 200).toLowerCase();
    const { rows } = await db.query("SELECT medarbejder_id, totp_hemmelighed FROM login WHERE lower(email) = $1 AND NOT totp_bekraeftet", [email]);
    const trin = rows[0] ? tjekTotp(rows[0].totp_hemmelighed, tekst(b.totp, 10)) : null;
    if (trin === null) {
      return rep.code(400).type("text/html; charset=utf-8").send(side("Opsætning", `<h1>Koden passede ikke</h1>
<p>Start forfra, og scan den nye QR-kode. Slet den gamle linje i godkender-appen.</p><p><a href="/opsaetning">Start forfra</a></p>`));
    }
    await db.query("UPDATE login SET totp_bekraeftet = true, sidste_totp_trin = $2 WHERE medarbejder_id = $1", [rows[0].medarbejder_id, trin]);
    return rep.type("text/html; charset=utf-8").send(side("Klar", `<h1>Din bruger er klar</h1>
<p>Opsætningssiden er nu lukket for altid. Fjern variablen OPSAETNING_KODE i Railway.</p><p><a href="/login">Gå til log ind</a></p>`));
  });

  // ---------- Kun for brugere, der er logget ind ----------
  app.get("/", { preHandler: kraevLogin }, async (req, rep) => {
    const html = ALPHA_HTML
      .replaceAll("<script>", `<script nonce="${req.nonce}">`)
      .replace('const ME="Mr. Kanstrup";', `const ME=${JSON.stringify(req.bruger!.navn).replace(/</g, "\\u003c")};`);
    return rep.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(html);
  });

  app.get("/api/mig", { preHandler: kraevLogin }, async (req) => {
    const { id, navn, rolle, email } = req.bruger!;
    return { id, navn, rolle, email };
  });

  return app;
}
