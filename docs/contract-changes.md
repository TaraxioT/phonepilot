# Contract changes

**Contracts frozen** at commit `c3ff125` (end of Wave 0, 2026-11-12). Frozen paths: `contracts/**`, `cloud/wrangler.jsonc`, `cloud/src/index.ts`, `cloud/src/env.ts`.

Lanes request changes to `contracts/` here. The Lead applies them and tells every lane.

| Date | Lane | Request | Status |
|---|---|---|---|
| 2026-11-12 | W | **List and action response bodies missing from `http.ts`.** Proposed: `RunListResponse = { runs: Run[] }` (GET /api/runs?rigId=, newest first); `ApprovalListResponse = { approvals: Approval[] }` (GET /api/approvals?status=); `RecipeListResponse = { recipes: RecipeSummary[] }` (GET /api/recipes); POST /api/recipes and PUT /api/recipes/:id take `RecipeDraft` and return `SaveRecipeResponse` (PUT adds a draft version); POST /api/rigs/:rigId/stop and /resume return `RigStatus`; POST /api/recipes/:id/versions/:v/promote and PUT /api/recipes/:id/schedule return `RecipeSummary`; POST /api/recipes/:id/run returns `StartRunResponse`; POST /api/rigs/:rigId/command takes `CommandInput` and returns `DeviceAck`. Lane W builds these locally from contract schemas (`web/src/api.ts`, marked pending) until applied. | requested |
| 2026-11-12 | W | **UI socket framing.** `/api/rigs/:rigId/ws` sends bare `RigStatus` and `StoredRunEvent` JSON. Lane W tells them apart by schema (`StoredRunEvent` first, then `RigStatus`) and ignores anything else, including `"pong"`. Please confirm, or add an envelope `{ t: "status" \| "event", ... }` now before lane C ships C5. | requested |
| 2026-11-12 | W | **`web/dist/index.html`.** `vite build` (emptyOutDir) overwrites the tracked placeholder in place; the built page keeps `<title>esp-auto</title>`, so `cloud/test/smoke.test.ts` passes either way. After a local build git shows it modified; lane W restores it with `git checkout web/dist/index.html` and never commits a built file. Optional cleanup: ignore all of `web/dist/` and have cloud create the placeholder in a `pretest` step. | requested (optional) |
