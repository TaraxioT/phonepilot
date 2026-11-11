#!/usr/bin/env python3
"""Read (and optionally write) the bridge's serial console on the Pi.

Usage: python3 /tmp/pi_serial.py SECONDS [--reset] [LINE ...]
Each LINE is sent after a 0.5 s pause; output is printed until SECONDS have passed.
"""
import sys, time, serial

PORT = "/dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00"
args = sys.argv[1:]
secs = float(args.pop(0)) if args else 5
reset = "--reset" in args
lines = [a for a in args if a != "--reset"]
s = serial.Serial()
s.port, s.baudrate, s.timeout = PORT, 115200, 0.1
s.dtr = False
s.rts = False
s.open()
if reset:  # EN low via RTS, then release (GPIO0 stays high)
    s.rts = True; time.sleep(0.1); s.rts = False
end = time.time() + secs
pending = list(lines)
next_send = time.time() + (2.0 if reset else 0.5)
while time.time() < end:
    data = s.read(4096)
    if data:
        sys.stdout.write(data.decode("utf-8", "replace")); sys.stdout.flush()
    if pending and time.time() >= next_send:
        s.write((pending.pop(0) + "\n").encode()); next_send = time.time() + 0.5
s.close()
