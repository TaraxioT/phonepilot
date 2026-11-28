# Rollback: phones-first (2026-11-14)

Taken before any change:

- Git tag: `pre-phones-first` (commit `4e5ef7e`).
- D1 backup: `docs/backups/2026-11-14.sql` (gitignored; full `wrangler d1 export esp-auto --remote`).
- Worker version live before the rollout: `917e07c2-1f98-41c3-8319-174f78ac81e0`.

All D1 migrations in this change are additive (new tables and columns, no drops), so the old Worker runs on the
new schema. Rolling back the code alone is usually enough.

## 1. Roll the Worker back (fast, no data change)

```bash
cd /Users/george/Workspace/esp-auto/cloud
npx wrangler rollback 917e07c2-1f98-41c3-8319-174f78ac81e0 --message "rollback phones-first"
```

## 2. Restore the code

```bash
cd /Users/george/Workspace/esp-auto
git switch -c rollback-phones-first pre-phones-first
pnpm install
pnpm --filter ./web build
cd cloud && npx wrangler deploy
pnpm --filter @esp-auto/agent install-runner   # rebuild + restart the local runner on the old code
```

## 3. Restore D1 data (only if data must go back to the snapshot)

This replaces every table with the snapshot. Check no run is live first:

```bash
cd /Users/george/Workspace/esp-auto/cloud
npx wrangler d1 execute esp-auto --remote --command "SELECT count(*) FROM runs WHERE status IN ('queued','running','waiting_approval')"
```

Then drop the current tables and load the backup (the export contains CREATE TABLE + INSERT statements):

```bash
npx wrangler d1 execute esp-auto --remote --command "SELECT 'DROP TABLE IF EXISTS \"' || name || '\";' FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'" --json \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s)[0].results;console.log("PRAGMA defer_foreign_keys=ON;\n"+r.map(x=>Object.values(x)[0]).join("\n"))})' > /tmp/drop.sql
npx wrangler d1 execute esp-auto --remote --file /tmp/drop.sql
npx wrangler d1 execute esp-auto --remote --file ../docs/backups/2026-11-14.sql
```

## 4. Clicker firmware

The OTA keeps the old image in the other app slot only until the next update. To go back to the previous firmware
over USB (board on this Mac; app only, keeps NVS — bonds, Wi-Fi, server token):

```bash
cd /Users/george/Workspace/esp-auto/firmware
git show pre-phones-first:firmware/platformio.ini >/dev/null   # old sources live at the tag
git worktree add /tmp/fw-old pre-phones-first && cd /tmp/fw-old/firmware
pio run -e s3_4mb
esptool --chip esp32s3 --port /dev/cu.usbmodem* write-flash 0x10000 .pio/build/s3_4mb/firmware.bin
```

The server gates every new-firmware feature on the Clicker's reported `fw`, so the old firmware keeps working
against the new server.
