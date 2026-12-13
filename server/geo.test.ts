// Tester Kort-tjenesterne med en falsk Photon og OSRM (ingen net).
import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { geoApi, type Hent } from "./geo.ts";

function lav(login = true) {
  const kald: string[] = [];
  const hent: Hent = async (u) => {
    const url = String(u); kald.push(url);
    if (url.includes("photon")) {
      if (url.includes("Ingenting")) return new Response(JSON.stringify({ features: [] }));
      return new Response(JSON.stringify({ features: [{ geometry: { coordinates: [12.5123456, 55.6654321] }, properties: { street: "Valby Langgade", housenumber: "77", postcode: "2500", city: "Valby" } }] }));
    }
    if (url.includes("/table/")) return new Response(JSON.stringify({ code: "Ok", distances: [[0, 12345], [12890, 0]] }));
    return new Response("", { status: 500 });
  };
  const app = Fastify();
  geoApi(app, async (_req, rep) => { if (!login) return rep.code(401).send({ fejl: "Log ind" }); }, { hent, stedUrl: "https://photon.test/api", osrmUrl: "https://osrm.test" });
  return { app, kald };
}

test("adresse slås op og gemmes, så samme adresse ikke slås op igen", async () => {
  const { app, kald } = lav();
  const a = await app.inject({ method: "GET", url: "/api/geo/sted?q=" + encodeURIComponent("Valby Langgade 77, 2500 Valby") });
  assert.equal(a.statusCode, 200);
  assert.deepEqual(a.json(), { lon: 12.51235, lat: 55.66543, navn: "Valby Langgade 77, 2500 Valby" });
  await app.inject({ method: "GET", url: "/api/geo/sted?q=" + encodeURIComponent("valby langgade 77,  2500 valby") });
  assert.equal(kald.length, 1);
  assert.match(kald[0], /bbox=7\.5,54\.4,15\.5,58/);
  assert.equal((await app.inject({ method: "GET", url: "/api/geo/sted?q=Ingenting" })).statusCode, 404);
});

test("vejlængder kommer i km fra OSRM", async () => {
  const { app, kald } = lav();
  const r = await app.inject({ method: "POST", url: "/api/geo/matrix", payload: { p: [[12.51, 55.66], [12.36, 55.81]] } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(r.json(), { km: [[0, 12.3], [12.9, 0]] });
  assert.match(kald[0], /^https:\/\/osrm\.test\/table\/v1\/driving\/12\.51,55\.66;12\.36,55\.81\?annotations=distance$/);
});

test("punkter uden for Danmark og forkerte data afvises", async () => {
  const { app } = lav();
  assert.equal((await app.inject({ method: "POST", url: "/api/geo/matrix", payload: { p: [[2.35, 48.85], [12.5, 55.6]] } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/geo/matrix", payload: { p: [[12.5]] } })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/geo/sted?q=a" })).statusCode, 400);
});

test("kræver login", async () => {
  const { app } = lav(false);
  assert.equal((await app.inject({ method: "GET", url: "/api/geo/sted?q=Valby" })).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/geo/matrix", payload: { p: [[12.5, 55.6], [12.4, 55.7]] } })).statusCode, 401);
});
