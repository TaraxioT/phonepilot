# usage: ser.py <secs> [line ...]  — send each line to the board, print everything it says for <secs>
import os, sys, termios, time, select
fd = os.open("/dev/cu.usbmodem2101", os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
a = termios.tcgetattr(fd)
a[0] = 0; a[1] = 0; a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL; a[3] = 0
a[4] = a[5] = termios.B115200
termios.tcsetattr(fd, termios.TCSANOW, a)
secs = float(sys.argv[1]); lines = sys.argv[2:]
time.sleep(0.3)
for l in lines:
    os.write(fd, (l + "\n").encode()); time.sleep(0.15)
end = time.time() + secs; buf = b""
while time.time() < end:
    r, _, _ = select.select([fd], [], [], 0.2)
    if r:
        try: buf += os.read(fd, 4096)
        except BlockingIOError: pass
sys.stdout.write(buf.decode(errors="replace"))
