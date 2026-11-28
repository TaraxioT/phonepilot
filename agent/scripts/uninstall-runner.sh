#!/bin/sh
# Stops the Phonepilot local runner and removes its LaunchAgent, and the one from before the rename
# (com.scalexy.espauto.runner) if it is still there. Keeps the settings folder (~/.config/phonepilot, or
# ~/.config/esp-auto from before the rename) and the logs.
#   pnpm --filter @phonepilot/agent uninstall-runner
set -eu

DOMAIN="gui/$(id -u)"

for LABEL in dev.phonepilot.runner com.scalexy.espauto.runner; do
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  if launchctl print "$DOMAIN/$LABEL" > /dev/null 2>&1; then
    # SIGTERM: active runs end as failed ("The AI was stopped …", runner.ts RunStop "shutdown") with their done events.
    launchctl bootout "$DOMAIN/$LABEL" || true
    echo "Stopped $LABEL."
  elif [ "$LABEL" = dev.phonepilot.runner ]; then
    echo "$LABEL is not loaded."
  fi
  if [ -f "$PLIST" ]; then
    rm "$PLIST"
    echo "Removed $PLIST"
  fi
done

KEPT=""
for p in "$HOME/.config/phonepilot" "$HOME/.config/esp-auto" "$HOME/Library/Logs/phonepilot-runner.log" \
  "$HOME/Library/Logs/esp-auto-runner.log"; do
  [ -e "$p" ] && KEPT="$KEPT $p"
done
[ -n "$KEPT" ] && echo "Kept$KEPT; delete them yourself if you want."
exit 0
