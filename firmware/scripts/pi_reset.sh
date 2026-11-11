#!/bin/bash
# On the Pi: hard-reset the board, then (re)start the serial logger (/tmp/pb.log, input FIFO /tmp/pb.in).
pkill -f "^python3 /tmp/pi_serial_daemon.py"
sleep 0.5
~/.local/bin/esptool --port /dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00 --after hard-reset chip-id >/dev/null 2>&1
rm -f /tmp/pb.log
setsid nohup python3 /tmp/pi_serial_daemon.py >/tmp/pbd.err 2>&1 < /dev/null &
