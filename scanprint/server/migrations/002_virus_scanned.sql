-- False for files accepted while SCANNER=off, so the dashboard can say so.
ALTER TABLE order_files ADD COLUMN virus_scanned boolean NOT NULL DEFAULT false;
UPDATE order_files SET virus_scanned = true WHERE scan_status = 'clean';
