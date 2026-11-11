#!/usr/bin/env python3
"""Keep the bridge's serial port open on the Pi (opening it resets the board).

Appends everything the board prints to /tmp/pb.log (timestamped lines) and writes whatever arrives on
the FIFO /tmp/pb.in to the board. Start: nohup python3 /tmp/pi_serial_daemon.py >/dev/null 2>&1 &
Send:  echo info > /tmp/pb.in      Read: tail /tmp/pb.log
"""
import os, select, serial, time

PORT = "/dev/serial/by-id/usb-1a86_USB_Single_Serial_5C82103943-if00"
FIFO, LOG = "/tmp/pb.in", "/tmp/pb.log"
if not os.path.exists(FIFO):
    os.mkfifo(FIFO)
fifo = os.open(FIFO, os.O_RDONLY | os.O_NONBLOCK)
keep = os.open(FIFO, os.O_WRONLY)  # keeps the FIFO from hitting EOF when writers close
s = serial.Serial(PORT, 115200, timeout=0)
log = open(LOG, "a", buffering=1)
buf = b""
while True:
    r, _, _ = select.select([s.fileno(), fifo], [], [], 1.0)
    if s.fileno() in r:
        buf += s.read(4096)
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            log.write("%.3f %s\n" % (time.time(), line.decode("utf-8", "replace").rstrip("\r")))
    if fifo in r:
        data = os.read(fifo, 4096)
        if data:
            s.write(data)
