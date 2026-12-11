-- 003_sikkerhed.sql
-- Login med adgangskode + engangskode (tofaktor), låsning efter forkerte forsøg
-- og sessioner, der gemmes i databasen, så de kan lukkes fra serveren.

ALTER TABLE login
  ADD COLUMN totp_hemmelighed  text,                       -- base32, til godkender-app
  ADD COLUMN fejl_i_traek      int NOT NULL DEFAULT 0,     -- forkerte forsøg i træk
  ADD COLUMN laast_til         timestamptz,                -- kontoen er låst indtil
  ADD COLUMN sidste_totp_trin  bigint,                      -- samme engangskode kan ikke bruges to gange
  ADD COLUMN totp_bekraeftet   boolean NOT NULL DEFAULT false; -- godkender-appen er sat op og testet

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
  resultat  text NOT NULL CHECK (resultat IN ('ok', 'forkert', 'laast', 'ukendt'))
);
CREATE INDEX loginforsoeg_tid ON loginforsoeg (tid);
