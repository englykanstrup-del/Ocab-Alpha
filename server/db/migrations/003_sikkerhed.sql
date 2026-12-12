-- 003_sikkerhed.sql
-- Login i to trin: adgangskode og derefter en engangskode på mail (tofaktor).
-- Låsning efter forkerte forsøg og sessioner, der gemmes i databasen,
-- så de kan lukkes fra serveren.

ALTER TABLE login
  ADD COLUMN fejl_i_traek  int NOT NULL DEFAULT 0,       -- forkerte forsøg i træk
  ADD COLUMN laast_til     timestamptz,                  -- kontoen er låst indtil
  ADD COLUMN bekraeftet    boolean NOT NULL DEFAULT false; -- mailadressen er bekræftet med en kode

-- Engangskoder sendt på mail. Kun en hash af koden og af nøglen gemmes.
CREATE TABLE login_kode (
  noegle_hash     bytea PRIMARY KEY,          -- hash af nøglen i browserens cookie
  medarbejder_id  uuid NOT NULL REFERENCES medarbejder(id),
  kode_hash       bytea NOT NULL,             -- hash af den 6-cifrede kode
  formaal         text NOT NULL CHECK (formaal IN ('login', 'opsaetning')),
  oprettet        timestamptz NOT NULL DEFAULT now(),
  udloeber        timestamptz NOT NULL,
  forsoeg         int NOT NULL DEFAULT 0
);
CREATE INDEX login_kode_medarbejder ON login_kode (medarbejder_id, oprettet);

-- Kun en hash af session-nøglen gemmes. Selv med adgang til databasen
-- kan man ikke logge ind som en anden.
CREATE TABLE session (
  token_hash      bytea PRIMARY KEY,
  medarbejder_id  uuid NOT NULL REFERENCES medarbejder(id),
  oprettet        timestamptz NOT NULL DEFAULT now(),
  sidst_brugt     timestamptz NOT NULL DEFAULT now(),
  udloeber        timestamptz NOT NULL,
  ip              text,
  enhed           text
);
CREATE INDEX session_medarbejder ON session (medarbejder_id);

-- Alle loginforsøg logges, så man kan se, om nogen prøver at komme ind.
CREATE TABLE loginforsoeg (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tid       timestamptz NOT NULL DEFAULT now(),
  email     text,
  ip        text,
  enhed     text,
  resultat  text NOT NULL CHECK (resultat IN ('kode_sendt', 'ok', 'forkert', 'forkert_kode', 'laast', 'ukendt', 'for_mange_mails'))
);
CREATE INDEX loginforsoeg_tid ON loginforsoeg (tid);
