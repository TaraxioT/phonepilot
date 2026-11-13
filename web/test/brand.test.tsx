import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mock, renderApp } from "./util";

const web = resolve(__dirname, "..");
const pub = (p: string) => readFileSync(resolve(web, "public", p.replace(/^\//, "")));
/** Width and height from a PNG's IHDR chunk. */
const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];
/** Colour type 6 is RGBA; iOS wants opaque touch icons (type 2, RGB). */
const pngHasAlpha = (b: Buffer) => b[25] === 6 || b[25] === 4;

describe("brand", () => {
  const html = readFileSync(resolve(web, "index.html"), "utf8");

  it("index.html links the favicon, touch icon and manifest, and keeps the title", () => {
    expect(html).toContain("<title>esp-auto</title>");
    expect(html).toMatch(/<link rel="icon" href="\/favicon.svg" type="image\/svg\+xml"/);
    expect(html).toMatch(/<link rel="apple-touch-icon" href="\/apple-touch-icon.png"/);
    expect(html).toMatch(/<link rel="manifest" href="\/manifest.webmanifest"/);
    expect(pub("favicon.svg").toString()).toContain("<svg");
    const touch = pub("apple-touch-icon.png");
    expect(pngSize(touch)).toEqual([180, 180]);
    expect(pngHasAlpha(touch)).toBe(false);
  });

  it("the manifest lists 192 and 512 icons that exist at those sizes", () => {
    const m = JSON.parse(pub("manifest.webmanifest").toString()) as { name: string; icons: { src: string; sizes: string }[] };
    expect(m.name).toBe("esp-auto");
    const sizes = new Set(m.icons.map((i) => i.sizes));
    expect(sizes).toEqual(new Set(["192x192", "512x512"]));
    for (const icon of m.icons) {
      const [w, h] = icon.sizes.split("x").map(Number);
      expect(pngSize(pub(icon.src))).toEqual([w, h]);
    }
  });

  it("the header shows the icon beside the app name", async () => {
    mock();
    renderApp("/");
    const home = await screen.findByRole("link", { name: "esp-auto home" });
    const img = within(home).getByRole("presentation", { hidden: true });
    expect(img).toHaveAttribute("src", "/favicon.svg");
  });
});
