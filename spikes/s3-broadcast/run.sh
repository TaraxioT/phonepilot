#!/bin/zsh
# Spike S3 on the real iPhone. Starts the stand-in hub behind a Cloudflare quick tunnel, pairs the installed
# PhoneBridge app (tap "Pair" on the phone), waits for the broadcast, measures for MINUTES, then pulls the
# extension's metrics CSV and stats from the App Group container and prints a summary.
#   OUT=/some/dir MINUTES=30 ./spikes/s3-broadcast/run.sh
# Needs: cloudflared, Xcode (devicectl), the Debug PhoneBridge build installed on the phone.
set -eu
DEVICE=${DEVICE:-00008140-000839440AE8401C}
MINUTES=${MINUTES:-30}
PORT=${PORT:-18787}
OUT=${OUT:-$(mktemp -d)}
HERE=${0:A:h}
GROUP=group.com.scalexy.espauto.phonebridge
mkdir -p $OUT
echo "output: $OUT"

swiftc -O $HERE/S3Hub.swift -o $OUT/s3hub
lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null && { echo "port $PORT is busy"; exit 1; }

# An empty config keeps ~/.cloudflared/config.yml ingress rules out of the quick tunnel.
print '{}' > $OUT/empty-cloudflared.yml
cloudflared --config $OUT/empty-cloudflared.yml tunnel --no-autoupdate --url http://127.0.0.1:$PORT > $OUT/tunnel.log 2>&1 &
TUNNEL=$!
trap 'kill $TUNNEL 2>/dev/null || true' EXIT
until URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' $OUT/tunnel.log | head -1); [[ -n $URL ]]; do sleep 1; done
until grep -q 'Registered tunnel connection' $OUT/tunnel.log; do sleep 1; done
echo "tunnel: $URL"

TOKEN=$(openssl rand -hex 16)
ENC=$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' $URL)
xcrun devicectl device process launch --device $DEVICE --terminate-existing \
  --payload-url "phonebridge://pair?u=$ENC&r=s3-spike&t=$TOKEN" com.scalexy.espauto.phonebridge >/dev/null
echo "On the phone: tap Pair, then the broadcast button → PhoneBridge → Start Broadcast."

$OUT/s3hub --port $PORT --token $TOKEN --minutes $MINUTES --interval 2 --out $OUT/hub.csv | tee $OUT/hub.log

xcrun devicectl device copy from --device $DEVICE --domain-type appGroupDataContainer --domain-identifier $GROUP \
  --source metrics --destination $OUT/metrics >/dev/null 2>&1 || echo "no metrics CSV on the device"
xcrun devicectl device copy from --device $DEVICE --domain-type appGroupDataContainer --domain-identifier $GROUP \
  --source Library/Preferences/$GROUP.plist --destination $OUT/prefs.plist >/dev/null 2>&1 || true
python3 $HERE/summarize.py $OUT
