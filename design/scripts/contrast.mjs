#!/usr/bin/env node
// Checks the Neo colour pairs in design/tokens.json (a11y.text ≥ 4.5:1, a11y.nonText ≥ 3:1) in every theme.
// Usage: node design/scripts/contrast.mjs [--md]   (--md prints the table used in design/system.md)
// Exits 1 if any pair fails or names a missing token.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(here, "..", "tokens.json"), "utf8"));
const md = process.argv.includes("--md");

function parse(hex) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex ?? "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
}
const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ({ r, g, b }) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const groups = [["text", 4.5], ["nonText", 3]];
let failures = 0;
const rows = [];
for (const [theme, palette] of Object.entries(tokens.color)) {
  for (const [group, min] of groups) {
    for (const [fgName, bgName] of tokens.a11y[group]) {
      const fg = parse(palette[fgName]);
      const bg = parse(palette[bgName]);
      if (!fg || !bg) {
        failures++;
        rows.push({ theme, group, fgName, bgName, fgHex: palette[fgName], bgHex: palette[bgName], r: NaN, min, ok: false });
        continue;
      }
      if (fg.a < 1 || bg.a < 1) throw new Error(`${theme}: ${fgName}/${bgName} has alpha; contrast pairs must be opaque`);
      const r = ratio(fg, bg);
      const ok = r >= min;
      if (!ok) failures++;
      rows.push({ theme, group, fgName, bgName, fgHex: palette[fgName], bgHex: palette[bgName], r, min, ok });
    }
  }
}

if (md) {
  for (const group of groups.map((g) => g[0])) {
    const themes = Object.keys(tokens.color);
    console.log(`\n| ${group === "text" ? "Text" : "Non-text"} on background | ${themes.map((t) => `${t}`).join(" | ")} |`);
    console.log(`|---|${themes.map(() => "---:").join("|")}|`);
    const pairs = tokens.a11y[group];
    for (const [f, b] of pairs) {
      const cells = themes.map((t) => {
        const row = rows.find((x) => x.theme === t && x.group === group && x.fgName === f && x.bgName === b);
        return `${row.r.toFixed(2)}${row.ok ? "" : " ✗"} (${row.fgHex} on ${row.bgHex})`;
      });
      console.log(`| \`${f}\` on \`${b}\` | ${cells.join(" | ")} |`);
    }
  }
} else {
  for (const x of rows) {
    const mark = x.ok ? "ok  " : "FAIL";
    console.log(`${mark} ${x.theme.padEnd(5)} ${x.group.padEnd(7)} ${(x.fgName + " on " + x.bgName).padEnd(36)} ${Number.isNaN(x.r) ? "missing token" : x.r.toFixed(2) + ":1"} (min ${x.min})`);
  }
}
const total = rows.length;
console.log(`\n${total - failures}/${total} pairs pass${failures ? `, ${failures} fail` : ""}.`);
process.exit(failures ? 1 : 0);
