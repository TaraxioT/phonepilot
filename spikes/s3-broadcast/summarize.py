"""Summarize an S3 run directory: hub.csv (latency/size) + metrics/*.csv and prefs.plist (extension memory)."""
import csv, glob, os, plistlib, sys

out = sys.argv[1]
rows = list(csv.DictReader(open(os.path.join(out, "hub.csv"))))
frames = [r for r in rows if r["event"] == "frame"]
rtt = sorted(float(r["rttMs"]) for r in frames)
q = lambda xs, p: xs[min(len(xs) - 1, round((len(xs) - 1) * p))] if xs else float("nan")
count = lambda e: sum(r["event"] == e for r in rows)
print(f"frames {len(frames)}  p50 {q(rtt, .5):.0f} ms  p95 {q(rtt, .95):.0f} ms  max {max(rtt, default=0):.0f} ms")
if frames:
    sizes = sorted(int(r["jpegBytes"]) for r in frames)
    print(f"jpeg p50 {q(sizes, .5) // 1024} KiB max {sizes[-1] // 1024} KiB  size {frames[0]['w']}x{frames[0]['h']}  "
          f"ocr boxes median {q(sorted(int(r['ocrBoxes']) for r in frames), .5)}")
print(f"missed {count('missed')}  frame_err {count('frame_err')}  connects {count('connect')}  disconnects {count('disconnect')}")

for path in sorted(glob.glob(os.path.join(out, "metrics", "*.csv"))):
    m = list(csv.DictReader(open(path)))
    fp = [float(r["footprintMB"]) for r in m if r["footprintMB"]]
    av = [float(r["availMB"]) for r in m if r.get("availMB")]
    f = [r for r in m if r["event"] == "frame"]
    enc = sorted(float(r["encodeMs"]) for r in f)
    ocr = sorted(float(r["ocrMs"]) for r in f)
    print(f"{os.path.basename(path)}: rows {len(m)} frames {len(f)}  footprint start {fp[0] if fp else 0:.1f} "
          f"peak {max(fp, default=0):.1f} MB  min headroom {min(av, default=float('nan')):.1f} MB  "
          f"encode p50 {q(enc, .5):.0f} ms  ocr p50 {q(ocr, .5):.0f} ms")
    print("  events:", sorted({r["event"] for r in m}), " errors:", [r["detail"] for r in m if r["event"] == "error"][:5])

p = os.path.join(out, "prefs.plist")
if os.path.exists(p):
    stats = plistlib.load(open(p, "rb")).get("broadcast.stats")
    if stats:
        print("extension stats:", stats.decode())
