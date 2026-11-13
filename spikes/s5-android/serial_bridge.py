"""stdin: one DeviceCommand JSON per line → stdout: {"ack": ..., "rtt": ms}. Lets a Node harness drive the board."""
import json, sys
from bench import Board

b = Board()
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    if not line.strip(): continue
    try:
        ack, rtt = b.send(json.loads(line), timeout=15)
        print(json.dumps({"ack": ack, "rtt": round(rtt)}), flush=True)
    except Exception as e:
        print(json.dumps({"ack": {"t": "ack", "ok": False, "err": "internal"}, "error": str(e)}), flush=True)
