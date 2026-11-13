#!/bin/sh
# Installs the esp-auto local runner as a macOS LaunchAgent (starts at login, restarts if it exits). Idempotent: run it
# again after pulling changes to rebuild and restart. Never writes secrets; runner.env starts from a placeholder template.
#   pnpm --filter @esp-auto/agent install-runner
set -eu

LABEL=com.scalexy.espauto.runner
AGENT_DIR=$(cd "$(dirname "$0")/.." && pwd)
PLIST_TEMPLATE="$AGENT_DIR/launchd/$LABEL.plist.template"
ENV_TEMPLATE="$AGENT_DIR/launchd/runner.env.template"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
CONFIG_DIR="$HOME/.config/esp-auto"
ENV_FILE="$CONFIG_DIR/runner.env"
TOKEN_FILE="$CONFIG_DIR/internal-token"
LOG="$HOME/Library/Logs/esp-auto-runner.log"
DOMAIN="gui/$(id -u)"

if [ "$(uname -s)" != Darwin ]; then
  echo "install-runner: macOS only (launchd). Elsewhere run: pnpm --filter @esp-auto/agent start" >&2
  exit 1
fi

NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  echo "install-runner: node is not on PATH" >&2
  exit 1
fi
NODE_MAJOR=$("$NODE" -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "install-runner: node >= 22 needed (found $("$NODE" --version) at $NODE)" >&2
  exit 1
fi
case "$AGENT_DIR$NODE$HOME" in
  *'&'*|*'<'*|*'>'*|*'|'*) echo "install-runner: paths containing & < > | are not supported" >&2; exit 1 ;;
esac

echo "Building the runner…"
pnpm --dir "$AGENT_DIR" run build

mkdir -p "$CONFIG_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
chmod 700 "$CONFIG_DIR"
if [ ! -f "$ENV_FILE" ]; then
  (umask 077 && cp "$ENV_TEMPLATE" "$ENV_FILE")
  echo "Created $ENV_FILE (placeholders only)."
fi
chmod 600 "$ENV_FILE"
[ -f "$TOKEN_FILE" ] && chmod 600 "$TOKEN_FILE"

# launchd starts jobs with a minimal PATH; give the runner node's directory plus the system paths.
RUN_PATH="$(dirname "$NODE"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
TMP_PLIST="$PLIST.tmp.$$"
sed -e "s|__NODE__|$NODE|g" -e "s|__AGENT_DIR__|$AGENT_DIR|g" -e "s|__LOG__|$LOG|g" -e "s|__PATH__|$RUN_PATH|g" \
  "$PLIST_TEMPLATE" > "$TMP_PLIST"
plutil -lint "$TMP_PLIST" > /dev/null
mv "$TMP_PLIST" "$PLIST"
echo "Wrote $PLIST"

# Reload: bootout (if loaded) is asynchronous, so wait for the old job to go before bootstrapping the new one.
if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
  launchctl bootout "$DOMAIN/$LABEL" 2> /dev/null || true
  i=0
  while launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1 && [ $i -lt 50 ]; do
    sleep 0.2
    i=$((i + 1))
  done
fi
launchctl enable "$DOMAIN/$LABEL"
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "Loaded $LABEL into $DOMAIN."

echo
echo "Next steps:"
if command -v claude > /dev/null 2>&1 && claude auth status 2> /dev/null | grep -q '"loggedIn": *true'; then
  echo "  - claude login: OK"
else
  echo "  - Log in with your Claude subscription: claude auth login"
fi
if [ -s "$TOKEN_FILE" ] || grep -q '^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}INTERNAL_TOKEN[[:space:]]*=[[:space:]]*[^[:space:]]' "$ENV_FILE"; then
  echo "  - internal token: found"
else
  echo "  - Put the Worker's INTERNAL_TOKEN in $TOKEN_FILE (chmod 600) or in $ENV_FILE"
fi
echo "  - Optional settings (HUB_BASE_URL, AGENT_MODEL, …): $ENV_FILE"
echo "  - After changing settings: launchctl kickstart -k $DOMAIN/$LABEL"
echo "  - Logs: tail -f $LOG   (look for 'runner socket: connected' and, per run, 'apiKeySource none')"
