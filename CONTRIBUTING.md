# Contributing

Thanks for helping. Phonepilot spans a Cloudflare Worker, a React website, a Node runner for the Claude Agent SDK,
ESP32 firmware and two phone apps, so a few rules keep the parts in step.

## Getting set up

```sh
git clone https://github.com/TaraxioT/phonepilot && cd phonepilot
pnpm install
pnpm test && pnpm typecheck
pnpm --filter @phonepilot/web dev    # the website with its built-in simulator: no hardware or Cloudflare needed
```

To try your change on real hardware, set up your own Phonepilot with `pnpm phonepilot` (the same wizard as
`npx phonepilot`, run from your checkout).

## Rules of the road

- **Contracts first.** Every message between two parts is a zod schema in `contracts/` with fixtures. Change the
  contract and its fixtures in the same pull request as both ends, and record it in `docs/contract-changes.md`
  (see `docs/conventions.md`).
- **Tests next to the change.** Hub: `cloud/test` (Workers vitest pool). Website: `web/test`. Runner: `agent/test`.
  Firmware: `pio test -e native`. iPhone: `swift test` in `apps/ios/PhoneBridgeKit`. Android: `./gradlew :core:test`.
- **Plain words in the UI.** The website and apps say Phone, Phonepilot Keyboard, AI, Task, Routine; errors are full
  sentences. `docs/decisions/copy-glossary.md` has the word list.
- **No secrets in the repository.** Account-specific settings live in the git-ignored `phonepilot.config.json`,
  `cloud/wrangler.deploy.json`, `apps/ios/Config/Local.xcconfig` and `apps/android/local.properties`.

## Pull requests

Keep them focused, describe what you tested and on which phone or board, and expect CI to run the TypeScript,
firmware, iPhone and Android test suites.

## Releasing

- **The CLI** (`npx phonepilot`): bump `version` in `cli/package.json` and push to `main`. `publish-cli.yml` publishes
  it to npm through trusted publishing (no token) and tags the commit `cli-v<version>`.
- **Keyboard firmware images:** push a `v<version>` tag; `release.yml` attaches the built images to a GitHub release.
