-- 005_billeder.sql
-- Billedfiler. I drift ligger filerne i en privat Railway Bucket (S3).
-- Er der ingen bucket sat op, gemmes filerne her i databasen i stedet.
CREATE TABLE billede_fil (
  noegle    text PRIMARY KEY,
  type      text NOT NULL,
  data      bytea NOT NULL,
  oprettet  timestamptz NOT NULL DEFAULT now()
);
