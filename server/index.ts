// Starter serveren. Indstillinger kommer fra miljøvariabler (sættes i Railway).
import pg from "pg";
import { byggApp } from "./app.ts";
import { ryd } from "./auth/session.ts";
import { rydKoder } from "./auth/engangskode.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Sæt DATABASE_URL");
  process.exit(1);
}
const udvikling = process.env.NODE_ENV === "development";
const db = new pg.Pool({ connectionString: url, max: 10 });
const app = await byggApp({
  db,
  sikkerCookie: !udvikling,
  trustProxy: Number(process.env.TRUST_PROXY ?? 0) || undefined,
  opsaetningKode: process.env.OPSAETNING_KODE,
  logger: true,
});
setInterval(() => { ryd(db).catch(() => {}); rydKoder(db).catch(() => {}); }, 60 * 60 * 1000).unref();
await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? "0.0.0.0" });
