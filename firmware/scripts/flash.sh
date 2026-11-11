#!/usr/bin/env bash
# Build the s3 image, copy the merged factory image to the Pi, flash it there, restart the Pi's serial logger.
# Usage: scripts/flash.sh [--no-build]     Logs: ssh pi tail -f /tmp/pb.log    Input: ssh pi 'echo info > /tmp/pb.in'
set -euo pipefail
cd "$(dirname "$0")/.."
PIO="${PIO:-$HOME/.local/share/pio-py314/bin/pio}"
PORT=/dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00
[[ "${1:-}" == "--no-build" ]] || "$PIO" run -e s3
scp -q .pio/build/s3/firmware.factory.bin pi:/tmp/pb-factory.bin
scp -q scripts/pi_serial_daemon.py scripts/pi_reset.sh scripts/pi_pairtest.sh pi:/tmp/
ssh pi "pkill -f '^python3 /tmp/pi_serial_daemon.py'; sleep 0.5; ~/.local/bin/esptool --port $PORT --baud 921600 write-flash 0x0 /tmp/pb-factory.bin | tail -2 && /tmp/pi_reset.sh"
