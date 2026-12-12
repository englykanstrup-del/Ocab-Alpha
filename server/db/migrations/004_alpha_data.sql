-- 004_alpha_data.sql
-- Første version af at gemme Ocab Alpha (personlig prøve).
-- Hver sag gemmes med de vigtigste felter som kolonner og resten (alle kasser på
-- sagssiden) som ét JSON-dokument i "alpha". Det kan senere deles ud i egne tabeller.

ALTER TABLE sag DROP CONSTRAINT sag_status_check;
ALTER TABLE sag ADD CONSTRAINT sag_status_check
  CHECK (status IN ('ny', 'aktiv', 'faktura', 'afventer', 'afsluttet', 'faktureret'));

ALTER TABLE sag
  ADD COLUMN parent_id uuid REFERENCES sag(id),        -- undersag (fx en lejlighed) hører til en hovedsag
  ADD COLUMN alpha     jsonb,                          -- sagens kasser fra Ocab Alpha
  ADD COLUMN version   int NOT NULL DEFAULT 1;         -- stiger ved hver gemning; beskytter mod at overskrive nyere data

CREATE INDEX sag_parent_idx ON sag (parent_id);

-- Andre data fra Ocab Alpha, der ikke hører til én sag (fx materiel og udlån).
CREATE TABLE alpha_dokument (
  noegle      text PRIMARY KEY,
  data        jsonb NOT NULL,
  version     int NOT NULL DEFAULT 1,
  aendret     timestamptz NOT NULL DEFAULT now(),
  aendret_af  uuid REFERENCES medarbejder(id)
);
