"""Regenerates the launcher/notification VectorDrawables from design/brand (paths transcribed from the SVGs).
usage: python3 apps/android/tools/icongen.py apps/android/app/src/main/res"""
import sys
R = sys.argv[1]
def f(v): return ("%g" % round(v, 3))
def rect(x, y, w, h, r):
    return (f"M{f(x+r)},{f(y)}h{f(w-2*r)}a{f(r)},{f(r)} 0,0 1 {f(r)},{f(r)}v{f(h-2*r)}a{f(r)},{f(r)} 0,0 1 {f(-r)},{f(r)}"
            f"h{f(-(w-2*r))}a{f(r)},{f(r)} 0,0 1 {f(-r)},{f(-r)}v{f(-(h-2*r))}a{f(r)},{f(r)} 0,0 1 {f(r)},{f(-r)}z")
def circle(cx, cy, r): return f"M{f(cx-r)},{f(cy)}a{f(r)},{f(r)} 0,1 0 {f(2*r)},0a{f(r)},{f(r)} 0,1 0 {f(-2*r)},0z"
PINS = "M27.5,75v3M32,75v3M36.5,75v3M25,64.5h-3M25,71.5h-3"
WAVE1 = "M34.6,56.6a9,9 0,0 1 7.6,4.4"
WAVE2 = "M35,50.6a14.5,14.5 0,0 1 10.6,5.4"
def fill(d, c, a=None):
    return f'    <path android:pathData="{d}" android:fillColor="{c}"' + (f' android:fillAlpha="{a}"' if a else "") + " />"
def stroke(d, c, w, a=None, fillc=None, fa=None):
    s = f'    <path android:pathData="{d}" android:strokeColor="{c}" android:strokeWidth="{w}" android:strokeLineCap="round" android:strokeLineJoin="round"'
    if a: s += f' android:strokeAlpha="{a}"'
    if fillc: s += f' android:fillColor="{fillc}" android:fillAlpha="{fa}"'
    return s + " />"
HEAD = ('<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated from design/brand/{src} -->\n'
        '<vector xmlns:android="http://schemas.android.com/apk/res/android"{extra}\n'
        '    android:width="{dp}dp" android:height="{dp}dp" android:viewportWidth="{vp}" android:viewportHeight="{vp}">\n')
def write(name, src, body, dp=108, vp=108, extra="", group=None):
    out = HEAD.format(src=src, dp=dp, vp=vp, extra=extra)
    if group: out += f"    <group {group}>\n" + "\n".join("    " + l for l in body) + "\n    </group>\n"
    else: out += "\n".join(body) + "\n"
    open(f"{R}/drawable/{name}.xml", "w").write(out + "</vector>\n")

W, CY, VI, NAVY = "#FFFFFF", "#22D3EE", "#A78BFA", "#1E1B4B"
# Launchers mask to a circle: the guaranteed-visible area is a 66-unit circle, not the 66x66 square the brand art fills.
# The phone's far corners sit 41.6 units from the centre, so scale by 33/41.6 (OriginOS 6 clipped them on the iQOO).
FIT = 'android:pivotX="54" android:pivotY="54" android:scaleX="0.78" android:scaleY="0.78"'
write("ic_launcher_foreground", "icon-foreground.svg", [
    fill(rect(25, 61, 14, 14, 3), VI), fill(rect(29, 65, 6, 6, 1.2), NAVY), stroke(PINS, VI, 1.8),
    stroke(WAVE1, W, 2.4, 0.9), stroke(WAVE2, W, 2.4, 0.55),
    stroke(rect(50, 22, 32, 64, 7), W, 4, None, W, 0.08), fill(rect(61, 27.5, 10, 2.6, 1.3), W),
    stroke(circle(66, 54, 12.5), CY, 2.2, 0.45), stroke(circle(66, 54, 8), CY, 2.4, 0.85), fill(circle(66, 54, 4), CY)], group=FIT)
def mono(scale=1.0, pins=True):
    b = [stroke(rect(26.5, 62.5, 11, 11, 2.2), W, 3 * scale), fill(rect(30, 66, 4, 4, 0.8), W)]
    if pins: b.append(stroke(PINS, W, 1.8 * scale))
    b += [stroke(WAVE1, W, 2.4 * scale), stroke(WAVE2, W, 2.4 * scale), stroke(rect(50, 22, 32, 64, 7), W, 4),
          fill(rect(61, 27.5, 10, 2.6, 1.3), W), stroke(circle(66, 54, 12.5), W, 2.2 * scale),
          stroke(circle(66, 54, 8), W, 2.4 * scale), fill(circle(66, 54, 4), W)]
    return b
write("ic_launcher_monochrome", "icon-monochrome.svg", mono(), group=FIT)
# Status-bar icon: the monochrome art cropped to its 21..88 box, heavier strokes so it survives 24 dp.
write("ic_stat_phonebridge", "icon-monochrome.svg", mono(1.25), dp=24, vp=68, group='android:translateX="-20" android:translateY="-20"')
open(f"{R}/drawable/ic_launcher_background.xml", "w").write('''<?xml version="1.0" encoding="utf-8"?>
<!-- Generated from design/brand/icon-background.svg -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr name="android:fillColor">
            <gradient android:type="linear" android:startX="0" android:startY="0" android:endX="108" android:endY="108">
                <item android:offset="0" android:color="#FF312E81" />
                <item android:offset="1" android:color="#FF0F172A" />
            </gradient>
        </aapt:attr>
    </path>
</vector>
''')
