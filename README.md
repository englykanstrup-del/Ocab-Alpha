# Ocab Alpha

Sagsstyring for Ocab i to dele, der deler samme data:

- **Ocab Alpha** – webapp til projektledere og ledere (PC og tablet): sager, økonomi, maskiner, biler, kort og rapporter.
- **Ocab Arbejdsordre** – mobilapp til sanitører og vagtledere: arbejdsordrer, timer, materialer, risikovurdering, billeder og rapporter. Virker uden net.

## Opbygning

Én Node.js-server ejer PostgreSQL-databasen og alle regler. De to apps taler kun med serveren.

```
server/          Node.js-server (TypeScript): login, sikkerhed og API
  auth/          Adgangskoder, koder på mail (tofaktor) og sessioner
  db/migrations  Databasens tabeller, én fil pr. ændring
apps/alpha/      Ocab Alpha (vises kun efter login)
docs/            Beslutninger, datamodel og sikkerhed
```

Arbejdsordre er på standby i den personlige prøve (se `AO_AKTIV` i `apps/alpha/index.html`).

## Kom i gang

Kræver Node.js 22 og PostgreSQL 16.

```bash
npm install
cp .env.example .env            # ret forbindelsen til databasen
npm run db:migrate --workspace server
npm test --workspace server     # kræver TEST_DATABASE_URL til en tom testdatabase
```

Start serveren på egen PC:

```bash
NODE_ENV=development DATABASE_URL=postgres://... OPSAETNING_KODE=<mindst 20 tegn> npm run dev --workspace server
```

Åbn http://localhost:3000/opsaetning og opret din bruger. Koden fra "mailen" står i serverens log. Derefter http://localhost:3000.

## Railway

`railway.json` fortæller Railway, hvordan serveren startes. Databasen opdateres automatisk ved hver start.
Variabler i Railway: `DATABASE_URL` (fra PostgreSQL-tjenesten), `TRUST_PROXY=1`, `RESEND_API_KEY`, `MAIL_FRA` og kun under opsætning `OPSAETNING_KODE`.
Læs [docs/sikkerhed.md](docs/sikkerhed.md), før systemet sættes online.
