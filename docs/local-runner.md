# Local runner

The agent (Claude Agent SDK) runs on your Mac, not in the cloud. The runner is a small Node process
(`agent/dist/runner.mjs`, built from `agent/src/local.ts`) that:

- keeps one outbound WebSocket to the Worker (`WS /ws/runner`, `Authorization: Bearer <INTERNAL_TOKEN>`) for
  start/cancel and liveness (`hello`, a `heartbeat` every 20 s, `ping`/`pong`), and reconnects forever with backoff
  (1 s doubling to 30 s, jittered). Protocol: `contracts/src/runner.ts`;
- runs each agent or repair run in-process, one run per rig, different rigs side by side. A run talks to the Worker's
  `/internal/*` HTTP routes for phone commands, frames and events, so a dropped socket does not stop it;
- keeps the Mac awake (`caffeinate -i`) while a run is active.

## Why

Runs use **your own Claude subscription login** (`claude auth login`), which Claude Code stores on the Mac (Keychain and
`~/.claude`). Anthropic's terms do not let a hosted app store or relay Claude.ai credentials, so the login never leaves the
Mac: the runner sends no Claude credential anywhere and uses no API key. The Worker only tells it what to run.

Guards:

- The Claude Code subprocess gets only `PATH HOME USER LOGNAME SHELL TMPDIR LANG LC_ALL TZ CLAUDE_CONFIG_DIR`.
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN` and `INTERNAL_TOKEN` never
  reach it. (`USER` matters: without it the Keychain lookup fails and Claude Code reports "not logged in".)
- Every run logs the SDK's `apiKeySource`. Anything other than `none` (claude.ai login) stops the run as failed:
  "The runner is using an API key …, not your claude login".
- An `ANTHROPIC_API_KEY` in the runner's own environment is ignored, with a warning at startup.

## Setup

1. Log in with your Claude subscription: `claude auth login` (check with `claude auth status`).
2. The internal token: the runner reads `~/.config/esp-auto/internal-token` (just the token, `chmod 600`). It must match
   the Worker's `INTERNAL_TOKEN` secret. Alternatively set `INTERNAL_TOKEN` (or `INTERNAL_TOKEN_FILE`) in the env file.
3. Install the LaunchAgent (builds, writes `~/Library/LaunchAgents/com.scalexy.espauto.runner.plist`, creates
   `~/.config/esp-auto/runner.env` from a template if missing, loads it; safe to re-run after pulling changes):

   ```sh
   pnpm --filter @esp-auto/agent install-runner
   ```

`HUB_BASE_URL` defaults to `https://esp-auto.mathew.workers.dev`. Optional settings in `~/.config/esp-auto/runner.env`
(`KEY=VALUE`, `#` comments; real environment variables win): `HUB_BASE_URL`, `INTERNAL_TOKEN`, `INTERNAL_TOKEN_FILE`,
`AGENT_MODEL` (default `claude-sonnet-5-5`), `AGENT_EFFORT` (`low` · `medium` (default) · `high` · `xhigh` · `max`),
`AGENT_FALLBACK_MODEL` (used when the main model is overloaded; default `claude-opus-5-5`, `none` turns it off),
`AGENT_CHAT_MINUTES` (how long after a task the next one on that phone continues its chat; default `60`, `0` turns chats off),
`REQUIRE_APPROVALS=1`, `AGENT_WORKSPACE` (default: this checkout's `agent/workspace`, where the recipes skill lives).
After editing: `launchctl kickstart -k gui/$(id -u)/com.scalexy.espauto.runner`.

Remove it with `pnpm --filter @esp-auto/agent uninstall-runner` (keeps the config and log). Without launchd:
`pnpm --filter @esp-auto/agent dev` (build, then run in the foreground; Ctrl-C stops it).

## Checking it

- Log: `tail -f ~/Library/Logs/esp-auto-runner.log`. Expect `runner socket: connected to wss://…/ws/runner`, and per run
  `run <id> session … apiKeySource none …`. The token is never logged.
- A user task logs `continues the chat on "<phone>": task 3, session …` or `starts a new chat on "<phone>" (<why>)`.
- Each run ends with a usage line, e.g. `run <id> result success turns 9 duration_ms 52000 api_ms 31000 … cache_hit 84% …`:
  turns and API time show where a slow task spent its time, and a low `cache_hit` means the prompt cache is not being reused.
- The web UI shows the runner's status (online, host, version, active runs).
- `launchctl print gui/$(id -u)/com.scalexy.espauto.runner` shows whether launchd has it running.

## Limits

- The Mac must be on, awake and online. Runs started (by you or a schedule) while the runner is offline fail at once
  with `runner_offline`. The runner prevents idle sleep only while a run is active; closing the lid still sleeps.
- Stopping the runner (logout, shutdown, uninstall, update) ends active runs as failed ("the local runner was stopped").
  A network drop does not: runs continue over HTTP and the socket reconnects.
- Runs count against your Claude plan's usage limits (the 5-hour and weekly windows). When a window is used up, runs
  fail until it resets.

## How a run is set up

`agent/src/runner.ts` starts one Agent SDK `query` per run:

- **Prompt** (`agent/src/prompt.ts`): a static block per platform and approval mode, the SDK's
  `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`, then this run's block (phone name, screen and view size, pointer mode, repair details).
  The static block is identical for every run on a platform, so the prompt cache serves it across runs. The platform's
  driving notes are in the static block rather than a skill, so the first turn acts instead of reading a skill; the
  `recipes` skill stays on demand. The workspace has no `CLAUDE.md`, which would be added to every run.
- **One chat per phone** (`agent/src/conversation.ts`): the apps show a phone's tasks as one conversation, and the AI
  works the same way. A task continues the Agent SDK session of the phone's previous task (`resume`), so it sees the
  earlier messages, what it did and what it answered: "send it to Anna too" or "try again" mean something. A chat starts
  fresh when the last task on the phone ended more than `AGENT_CHAT_MINUTES` ago (default 60) or its context passed
  120K tokens. Repair runs never join a chat. The phone → session links are kept in `~/.config/esp-auto/chats.json`
  (delete it to start every phone's chat fresh); a session that cannot be resumed falls back to a new chat. Continued
  tasks are fast and cheap because the earlier chat is served from the prompt cache.
- **Effort** `medium` by default: phone tasks are many short tool steps, and every model turn is time the user watches.
- **Fallback model** (`claude-opus-5-5`) when the main model is overloaded, instead of failing the task.
- **`verbatimPrompts`**: the task text is delivered as typed, never as a slash command or `@file` mention.
- **Context isolation**: only the phone MCP server (`strictMcpConfig`), no claude.ai connectors, no `CLAUDE.md` from
  anywhere (`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`; your own `~/.claude/CLAUDE.md` used to be added to every run), no auto
  memory or bundled skills, and only the `recipes` skill. On a trivial task this took a run from ~183K input tokens and
  3 turns to ~22K tokens, 2 turns and a 97% cache hit. Claude Code still adds the login's account email as context.
- **Phone tools** are an in-process MCP server with `alwaysLoad` (never deferred behind tool search) and a transport
  timeout above every tool's own deadline, so the model always gets the tool's own timeout message.
