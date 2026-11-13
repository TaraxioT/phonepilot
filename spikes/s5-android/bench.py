"""Spike S5 bench: drive the BLE board over serial, read where Android saw the touch (TouchTestActivity, tag S5).
usage: python3 bench.py grid|cmd '<cmd json>' ...   (phone: adb serial in $ADB_SERIAL, TouchTestActivity in front)"""
import json, os, random, re, select, subprocess, sys, termios, time

PORT = os.environ.get("PB_PORT", "/dev/cu.usbmodem2101")
SERIAL = os.environ.get("ADB_SERIAL", "10BD1605RL0001K")
W, H = 1440, 3200
CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

def ulid():
    return "01S5" + "".join(random.choice(CROCK) for _ in range(22))

class Board:
    def __init__(self):
        self.fd = os.open(PORT, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        a = termios.tcgetattr(self.fd)
        a[0] = 0; a[1] = 0; a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL; a[3] = 0; a[4] = a[5] = termios.B115200
        termios.tcsetattr(self.fd, termios.TCSANOW, a)
        self.buf = b""

    def send(self, cmd, timeout=8.0):
        """Send one command envelope; return (ack dict, round-trip ms over serial)."""
        cid = ulid()
        line = json.dumps({"t": "cmd", "id": cid, "cmd": cmd}, separators=(",", ":"))
        t0 = time.time()
        os.write(self.fd, (line + "\n").encode())
        end = t0 + timeout
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.05)
            if r:
                try: self.buf += os.read(self.fd, 4096)
                except BlockingIOError: pass
            while b"\n" in self.buf:
                raw, self.buf = self.buf.split(b"\n", 1)
                s = raw.decode(errors="replace").strip()
                if cid in s and s.startswith("{"):
                    return json.loads(s), (time.time() - t0) * 1000
        raise TimeoutError(cmd)

def adb(*a):
    return subprocess.run(["adb", "-s", SERIAL, *a], capture_output=True, text=True).stdout

def s5_log():
    return [l.split(" S5      : ", 1)[1] for l in adb("logcat", "-d", "-s", "S5").splitlines() if " S5      : " in l]

def grid():
    xs = [0.05, 0.275, 0.5, 0.725, 0.95]
    ys = [0.05, 0.23, 0.41, 0.59, 0.77, 0.95]
    pts = [(x, y) for y in ys for x in xs] + [(0.01, 0.01), (0.99, 0.01), (0.01, 0.99), (0.99, 0.99)]
    b = Board(); rows = []
    for (x, y) in pts:
        adb("logcat", "-c")
        ack, rtt = b.send({"op": "tap", "x": x, "y": y, "holdMs": 60})
        time.sleep(0.25)
        downs = [l for l in s5_log() if l.startswith("DOWN")]
        if not downs:
            rows.append(dict(x=x, y=y, ok=ack.get("ok"), seen=False, ack_ms=ack.get("durMs"), rtt=round(rtt))); continue
        m = re.search(r"x=([\d.]+) y=([\d.]+).*dev=(.*)", downs[-1])
        px, py, dev = float(m[1]), float(m[2]), m[3]
        ex, ey = (px - x * W) / W, (py - y * H) / H
        rows.append(dict(x=x, y=y, px=px, py=py, err_x_pct=round(ex * 100, 3), err_y_pct=round(ey * 100, 3),
                         ok=ack.get("ok"), dev=dev, ack=ack, rtt=round(rtt), seen=True))
        time.sleep(0.2)
    for r in rows: print(json.dumps(r))
    seen = [r for r in rows if r["seen"]]
    within = [r for r in seen if abs(r["err_x_pct"]) <= 1 and abs(r["err_y_pct"]) <= 1]
    print(json.dumps({"taps": len(rows), "seen": len(seen), "within_1pct": len(within),
                      "max_err_x_pct": max(abs(r["err_x_pct"]) for r in seen), "max_err_y_pct": max(abs(r["err_y_pct"]) for r in seen)}))

if __name__ == "__main__":
    if sys.argv[1] == "grid": grid()
    else:
        b = Board()
        for c in sys.argv[2:]:
            adb("logcat", "-c")
            ack, rtt = b.send(json.loads(c), timeout=15)
            time.sleep(0.6)
            print(json.dumps({"cmd": json.loads(c), "ack": ack, "rtt": round(rtt)}))
            for l in s5_log(): print("   ", l)
