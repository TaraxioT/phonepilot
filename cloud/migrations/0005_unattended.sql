-- Unattended phones (contract change 2026-11-25 "unattended"). Additive only, so the previous Worker still runs on it.
--
-- The unlock code itself is NEVER stored on the server: it lives on the Clicker (set_secret). The server keeps one bit
-- per phone about it, and where an iPhone's Start Broadcast button is:
--   unlock_enter  1 = ENTER must follow the code (anything but an all-digit code of 4 or 6), 0 = not, NULL = no code
--                 saved through this server (the hub then sends ENTER).
--   share_x/y     the learned Start Broadcast point on iOS's broadcast sheet, normalised 0..1 (NULL = not learned).
ALTER TABLE phones ADD COLUMN unlock_enter INTEGER;
ALTER TABLE phones ADD COLUMN share_x REAL;
ALTER TABLE phones ADD COLUMN share_y REAL;
