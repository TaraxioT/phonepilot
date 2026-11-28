-- Phones-first reset (docs/decisions/2026-11-14-phones-first.md §2 "Reset"): forget every phone, keep everything else.
-- Run LAST, only after the live smoke test passed:
--   cd cloud && npx wrangler d1 execute DB --remote -c wrangler.deploy.json --file scripts/clear-phones.sql
--
-- What it does:
--   * deletes every phone (phones, and the legacy rig_phones the previous Worker read): their tokens stop working;
--   * every Clicker serves no phone ("Clicker · not attached"); its row and bridge token stay, so it stays online and
--     attaching it later is Bluetooth only, with no Wi-Fi setup again;
--   * schedules lose their phone, so they pause ("needs a phone") until a phone is picked again.
-- What it keeps: rigs (Clickers and their credentials), runs and run_events (with the phone name snapshots), recipes,
-- recipe_versions, schedules (paused), approvals.
-- Live sockets: each hub re-reads its phones from D1 within 30 s (DeviceHub ROSTER_TTL_MS) and closes the sockets of
-- phones that are gone; those phones' tokens are refused when they reconnect.

DELETE FROM phones;
DELETE FROM rig_phones;
UPDATE rigs SET active_phone_id = NULL;
UPDATE schedules SET phone_id = NULL;
