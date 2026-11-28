#!/usr/bin/env node
// Generates Android vector drawables (apps/android/app/src/main/res/drawable/ic_<name>.xml) from the Neo stroke icons
// in design/icons/*.svg, writing straight into the app.
// Handles exactly what the Neo icons use: <path d> and <rect x y width height rx>, stroked (2 units, round caps/joins)
// unless the element says fill="currentColor" stroke="none". Colour is black; tint it in Compose (Icon(tint = …)).
// Usage: node design/scripts/icons-android.mjs
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { dirname, join, basename } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "icons");
const out = join(dir, "..", "..", "apps", "android", "app", "src", "main", "res", "drawable");
mkdirSync(out, { recursive: true });

const attr = (tag, name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(tag) || [])[1];
const n = (v) => Number(Number(v).toFixed(3));
function rectPath(tag) {
  const x = n(attr(tag, "x") ?? 0), y = n(attr(tag, "y") ?? 0), w = n(attr(tag, "width")), h = n(attr(tag, "height"));
  const r = Math.min(n(attr(tag, "rx") ?? 0), w / 2, h / 2);
  if (!r) return `M${x} ${y}H${n(x + w)}V${n(y + h)}H${x}Z`;
  return `M${n(x + r)} ${y}H${n(x + w - r)}A${r} ${r} 0 0 1 ${n(x + w)} ${n(y + r)}V${n(y + h - r)}A${r} ${r} 0 0 1 ${n(x + w - r)} ${n(y + h)}H${n(x + r)}A${r} ${r} 0 0 1 ${x} ${n(y + h - r)}V${n(y + r)}A${r} ${r} 0 0 1 ${n(x + r)} ${y}Z`;
}

for (const file of readdirSync(dir).filter((f) => f.endsWith(".svg"))) {
  const svg = readFileSync(join(dir, file), "utf8");
  const items = [];
  for (const m of svg.matchAll(/<(path|rect)\b[^>]*\/>/g)) {
    const tag = m[0];
    const d = m[1] === "rect" ? rectPath(tag) : attr(tag, "d");
    const filled = attr(tag, "fill") === "currentColor";
    items.push(
      filled
        ? `    <path android:pathData="${d}" android:fillColor="#FF000000"/>`
        : `    <path android:pathData="${d}" android:strokeColor="#FF000000" android:strokeWidth="2" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000"/>`,
    );
  }
  const name = "ic_" + basename(file, ".svg").replace(/-/g, "_");
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated from design/icons/${file} by design/scripts/icons-android.mjs. Do not edit; edit the SVG and rerun. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
${items.join("\n")}
</vector>
`;
  writeFileSync(join(out, `${name}.xml`), xml);
  console.log(`${file} → apps/android/app/src/main/res/drawable/${name}.xml (${items.length} paths)`);
}
