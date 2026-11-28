#!/bin/sh
# Stops the esp-auto local runner and removes its LaunchAgent. Keeps ~/.config/esp-auto (settings, token) and the log.
#   pnpm --filter @esp-auto/agent uninstall-runner
set -eu

LABEL=com.scalexy.espauto.runner
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
  # SIGTERM: active runs end as failed ("The AI was stopped …", runner.ts RunStop "shutdown") with their done events.
  launchctl bootout "$DOMAIN/$LABEL" || true
  echo "Stopped $LABEL."
else
  echo "$LABEL is not loaded."
fi
if [ -f "$PLIST" ]; then
  rm "$PLIST"
  echo "Removed $PLIST"
fi
echo "Kept $HOME/.config/esp-auto and $HOME/Library/Logs/esp-auto-runner.log; delete them yourself if you want."
