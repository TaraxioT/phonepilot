# Phonepilot agent workspace

This directory is the Agent SDK `cwd` on the local runner. It has no `CLAUDE.md` on purpose: the runner loads project
settings from here, and a `CLAUDE.md` would be added to every run's context. The phone-driving rules live in the system
prompt (`agent/src/prompt.ts`); `.claude/skills/recipes` is the one skill, read on demand when a run saves a recipe.
