-- One board, several phones (contracts/src/api.ts RigStatus.phones). Each phone has its own token; exactly one is active.
-- rigs.phone_token_hash stays as a legacy column (createRig still fills it) but is no longer read for auth.
CREATE TABLE rig_phones (
  id TEXT PRIMARY KEY,
  rig_id TEXT NOT NULL REFERENCES rigs(id),
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX rig_phones_rig ON rig_phones (rig_id);

ALTER TABLE rigs ADD COLUMN active_phone_id TEXT;

-- Backfill: every existing rig's phone becomes its first (and active) phone, keeping its current token hash, so a
-- paired phone keeps authenticating. Idempotent: rigs that already have a phone are skipped.
INSERT INTO rig_phones (id, rig_id, name, platform, token_hash, created_at)
  SELECT 'ph_' || r.id, r.id, r.name, r.platform, r.phone_token_hash, r.created_at FROM rigs r
  WHERE NOT EXISTS (SELECT 1 FROM rig_phones p WHERE p.rig_id = r.id);
UPDATE rigs SET active_phone_id = 'ph_' || id
  WHERE active_phone_id IS NULL AND EXISTS (SELECT 1 FROM rig_phones p WHERE p.id = 'ph_' || rigs.id);
