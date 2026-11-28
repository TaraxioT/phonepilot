# Local runner

Phonepilot's AI (the Claude Agent SDK) runs on your Mac, not in the cloud. The runner is a small Node process
(`agent/dist/runner.mjs`, built from `agent/src/local.ts`) that:

- keeps one outbound WebSocket to the Worker (`WS /ws/runner`, `Authorization: Bearer <INTERNAL_TOKEN>`) for
  start/cancel and liveness (`hello`, a `heartbeat` every 20 s, `ping`/`pong`), and reconnects forever with backoff
  (1 s doubling to 30 s, jittered). Protocol: `contracts/src/runner.ts`;
- runs each agent or repair run in-process, one run per phone and one per Phonepilot Keyboard: two phones sharing a Keyboard
  can't run at once, while phones on different Keyboards run side by side. A run talks to the Worker's `/internal/*` HTTP routes for
  phone commands, frames and events, so a dropped socket does not stop it;
- keeps the Mac awake (`caffeinate -i`) while a run is active.

## Why

Runs use **your own Claude subscription login** (`claude auth login`), which Claude Code stores on the Mac (Keychain and
`~/.claude`). Anthropic's terms do not let a hosted app store or relay Claude.ai credentials, so the login never leaves the
Mac: the runner sends no Claude credential anywhere and uses no API key. The Worker only tells it what to run.

Guards:

- The Claude Code subprocess gets only `PATH HOME USER LOGNAME SHELL TMPDIR LANG LC_ALL TZ CLAUDE_CONFIG_DIR`.
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_OAUTH_TOKEN` and `INTERNAL_TOKEN` never
  reach it. (`USER` matters: without it the Keychain lookup fails and Claude Code reports "not logged in".)
- Every run logs the SDK's `apiKeySource`. Only `none` (the claude.ai login) and the legacy `oauth` are accepted; anything
  else stops the run as failed with: "The AI is using an API key (`<apiKeySource>`) instead of your Claude login, so the
  task was stopped. On your Mac, remove ANTHROPIC_API_KEY (and any apiKeyHelper or Console key), run `claude auth login`
  with your Claude subscription, then restart the AI."
- An `ANTHROPIC_API_KEY` in the runner's own environment is ignored, with a warning at startup.

## Setup

1. Log in with your Claude subscription: `claude auth login` (check with `claude auth status`).
2. Your hub: `HUB_BASE_URL` in `~/.config/phonepilot/runner.env` (e.g. `HUB_BASE_URL=https://phonepilot.example.com`).
   It is required; `npx phonepilot runner` writes it for you. Without it the runner stops at startup with: "HUB_BASE_URL
   isn't set. Run `npx phonepilot runner` (it writes ~/.config/phonepilot/runner.env), or add HUB_BASE_URL=https://…
   there yourself."
3. The internal token: the runner reads `~/.config/phonepilot/internal-token` (just the token, `chmod 600`). It must match
   the Worker's `INTERNAL_TOKEN` secret. Alternatively set `INTERNAL_TOKEN` (or `INTERNAL_TOKEN_FILE`) in the env file.
4. Install the LaunchAgent (builds, writes `~/Library/LaunchAgents/dev.phonepilot.runner.plist`, creates
   `~/.config/phonepilot/runner.env` from a template if missing, loads it; safe to re-run after pulling changes). It
   also stops and removes the LaunchAgent from before the rename (`com.scalexy.espauto.runner`), if there is one:

   ```sh
   pnpm --filter @phonepilot/agent install-runner
   ```

**Installed before the rename?** The settings folder was `~/.config/esp-auto`. While `~/.config/phonepilot` does not
exist and `~/.config/esp-auto` does, the runner and `install-runner` keep using `~/.config/esp-auto` (runner.env,
internal-token, chats.json), so nothing has to be moved. To switch, move the folder:
`mv ~/.config/esp-auto ~/.config/phonepilot`. Once `~/.config/phonepilot` exists, the old folder is no longer read.

Settings in `~/.config/phonepilot/runner.env` (`KEY=VALUE`, `#` comments; real environment variables win):
`HUB_BASE_URL` (required, no default), and optionally `INTERNAL_TOKEN`, `INTERNAL_TOKEN_FILE`,
`AGENT_MODEL` (default `claude-sonnet-5-5`), `AGENT_EFFORT` (`low` · `medium` (default) · `high` · `xhigh` · `max`),
`AGENT_FALLBACK_MODEL` (used when the main model is overloaded; default `claude-opus-5-5`, `none` turns it off),
`AGENT_CHAT_MINUTES` (how long after a task the next one on that phone continues its chat; default `60`, `0` turns chats off),
`REQUIRE_APPROVALS=1`, `AGENT_WORKSPACE` (default: this checkout's `agent/workspace`, where the recipes skill lives).
After editing: `launchctl kickstart -k gui/$(id -u)/dev.phonepilot.runner`.

Remove it with `pnpm --filter @phonepilot/agent uninstall-runner` (keeps the config and log). Without launchd:
`pnpm --filter @phonepilot/agent dev` (build, then run in the foreground; Ctrl-C stops it).

## Checking it

- Log: `tail -f ~/Library/Logs/phonepilot-runner.log` (`esp-auto-runner.log` before the rename). Expect `runner socket: connected to wss://…/ws/runner`, and per run
  `run <id> session … apiKeySource none …`. The token is never logged.
- A user task logs `continues the chat on "<phone>": task 3, session …` or `starts a new chat on "<phone>" (<why>)`;
  after a prompt or tool change the why is `the agent's rules changed since the last task`.
- Each run ends with a usage line, e.g. `run <id> result success turns 9 duration_ms 52000 api_ms 31000 … cache_hit 84% …`:
  turns and API time show where a slow task spent its time, and a low `cache_hit` means the prompt cache is not being reused.
- The web UI shows the runner's status (online, host, version, active runs).
- `launchctl print gui/$(id -u)/dev.phonepilot.runner` shows whether launchd has it running.

## Limits

- The Mac must be on, awake and online. Runs started (by you or a schedule) while the runner is offline fail at once
  with `runner_offline`. The runner prevents idle sleep only while a run is active; closing the lid still sleeps.
- Stopping the runner (logout, shutdown, uninstall, update) ends active runs as failed ("The AI was stopped (your Mac shut
  down or the AI restarted), so this task didn't finish. Send it again."). A network drop does not: runs continue over
  HTTP and the socket reconnects.
- Runs count against your Claude plan's usage limits (the 5-hour and weekly windows). When a window is used up, runs
  fail until it resets.
- Budgets per task (`agent/src/runner.ts`), runaway guards rather than task size limits, because phones left at home
  for the AI to work on are the point:
  - **300 model turns** (`MAX_TURNS`, the SDK's `maxTurns`). A run that uses them all ends failed with the SDK's
    `error_max_turns` result.
  - **3 hours** per task, approval waits included (`RUN_LIMIT_MS`): "The task hit its 3 hour limit and was stopped.
    Send it again to carry on from where it stopped."
  - **5 minutes without progress** (`IDLE_LIMIT_MS`: no SDK message, no tool starting or ending, no approval poll):
    "The AI made no progress for 5 min, so the task was stopped. Try again."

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
  120K tokens, and once after the agent's rules change: each chat records a fingerprint of the static prompt and the
  tool list (`rulesKey`), and a chat begun under other rules is not continued, so after a prompt change every phone
  starts on a fresh chat for its next task and continues normally from then on. Repair runs never join a chat. The
  phone → session links are kept in `~/.config/phonepilot/chats.json` (delete it to start every phone's chat fresh); a session that cannot be resumed falls back to a new chat. Continued
  tasks are fast and cheap because the earlier chat is served from the prompt cache.
- **Effort** `medium` by default: phone tasks are many short tool steps, and every model turn is time the user watches.
- **Fallback model** (`claude-opus-5-5`) when the main model is overloaded, instead of failing the task.
- **`verbatimPrompts`**: the task text is delivered as typed, never as a slash command or `@file` mention.
- **Context isolation**: only the phone MCP server (`strictMcpConfig`), no claude.ai connectors, no `CLAUDE.md` from
  anywhere (`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`; your own `~/.claude/CLAUDE.md` used to be added to every run), no auto
  memory or bundled skills, and only the `recipes` skill. On a trivial task this took a run from ~183K input tokens and
  3 turns to ~22K tokens, 2 turns and a 97% cache hit. Claude Code still adds the login's account email as context.
- **Phone tools** are an in-process MCP server with `alwaysLoad` (never deferred behind tool search) and a transport
  timeout above every tool's own deadline, so the model always gets the tool's own timeout message. Next to them are
  Claude Code's `WebSearch` and `WebFetch` (read-only web research on the Mac).
- **A dark, locked or offline phone** (`agent/src/tools/phoneServer.ts`): nobody may be with the phone, so the AI has
  `wake_phone` (the hub turns the screen on, unlocks it with the code saved for the phone and starts screen sharing; up
  to about a minute, deadline 130 s) and `unlock_phone` (the hub types the saved code when a code prompt is on view;
  deadline 125 s). The hub may also wake and unlock the phone by itself inside a task's frame, layout, wait,
  screenshot, app-launch or command request, so those HTTP calls allow 65 s on top of the usual 30 s (95 s; a wait adds
  its own time too, up to 160 s), and every other tool's deadline is 180 s. Both answer with a fresh look at the screen. The AI never sees, types or asks for the code;
  `phone_locked` (the code failed or none is saved) tells it to finish failed and say the code needs saving or checking
  on the website.
- **What the person does by hand** (`agent/src/userActions.ts`): you can tap, swipe and type on the phone from the
  website while the AI works. The hub reports those actions on its answers to the runner, and the next phone tool
  result ends with what the person did and how long ago ("12 s ago the person tapped at (512, 300)", in the run's view
  px). The AI's last look is dropped, so it looks again before its next pointer action and builds on what the person
  did instead of undoing it.
