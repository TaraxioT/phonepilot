-- Phones first (docs/decisions/2026-11-14-phones-first.md §2). Additive only: nothing is dropped, so the previous Worker
-- still runs on this schema after a rollback (it keeps reading rig_phones and the rigs columns it knows).
--
-- A phone has its own identity and token. Its hub is its Clicker (phones.clicker_id = rigs.id) or, with no Clicker, a
-- hub of its own ("phone:" || phones.id). rig_phones stays for the old Worker; the new code never reads it.
--
-- Re-running: the CREATE statements and the backfills are idempotent (IF NOT EXISTS, INSERT OR IGNORE, WHERE … IS NULL).
-- SQLite has no ADD COLUMN IF NOT EXISTS, so the ALTERs run once; wrangler's d1_migrations table guarantees that.

CREATE TABLE IF NOT EXISTS phones (
  id TEXT PRIMARY KEY,                   -- "ph_<ULID>" for new phones; backfilled rows keep their rig_phones id
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  token_hash TEXT NOT NULL,              -- sha256(phoneToken), hex
  clicker_id TEXT,                       -- rigs.id of the attached Clicker; NULL = no Clicker
  attach_state TEXT,                     -- NULL | 'pending' (server linked, Bluetooth not finished) | 'attached'
  setup_json TEXT NOT NULL DEFAULT '{}', -- SetupProgress: { [step]: { state, detail?, at } }
  created_at INTEGER NOT NULL,
  last_seen INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS phones_token ON phones (token_hash);
CREATE INDEX IF NOT EXISTS phones_clicker ON phones (clicker_id);

-- The Clicker's own details from its bridge hello (rigs.active_phone_id already exists, 0003).
ALTER TABLE rigs ADD COLUMN clicker_name TEXT;
ALTER TABLE rigs ADD COLUMN fw TEXT;
ALTER TABLE rigs ADD COLUMN hw_json TEXT;

-- The phone a run was for, and its name when the run started (History stays readable after the phone is deleted).
ALTER TABLE runs ADD COLUMN phone_id TEXT;
ALTER TABLE runs ADD COLUMN phone_name TEXT;
CREATE INDEX IF NOT EXISTS runs_phone_started ON runs (phone_id, started_at DESC);

-- A routine's default phone, and the phone a schedule runs on (NULL or a deleted phone = paused, "needs a phone").
ALTER TABLE recipes ADD COLUMN phone_id TEXT;
ALTER TABLE schedules ADD COLUMN phone_id TEXT;

-- Backfill 1: every phone paired today keeps its id and token and stays attached to its board.
INSERT OR IGNORE INTO phones (id, name, platform, token_hash, clicker_id, attach_state, setup_json, created_at, last_seen)
  SELECT rp.id, rp.name, rp.platform, rp.token_hash, rp.rig_id, 'attached', '{}', rp.created_at, NULL FROM rig_phones rp;

-- Backfill 2: runs belong to the phone their rig served (its active phone), with that phone's name.
UPDATE runs SET
  phone_id = (SELECT p.id FROM rigs r JOIN phones p ON p.id = r.active_phone_id WHERE r.id = runs.rig_id),
  phone_name = (SELECT p.name FROM rigs r JOIN phones p ON p.id = r.active_phone_id WHERE r.id = runs.rig_id)
  WHERE phone_id IS NULL;

-- Backfill 3: schedules run on their rig's active phone.
UPDATE schedules SET phone_id = (SELECT p.id FROM rigs r JOIN phones p ON p.id = r.active_phone_id WHERE r.id = schedules.rig_id)
  WHERE phone_id IS NULL;
