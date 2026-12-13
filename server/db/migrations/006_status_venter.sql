-- 006_status_venter.sql
-- Ny status på sager: "Afventer forsikringen/skadelidte" (kommer efter Ny).

ALTER TABLE sag DROP CONSTRAINT sag_status_check;
ALTER TABLE sag ADD CONSTRAINT sag_status_check
  CHECK (status IN ('ny', 'venter', 'aktiv', 'faktura', 'afventer', 'afsluttet', 'faktureret'));
