// The live smoke test's pure helpers (cloud/scripts/smoke-lib.mjs).
import { describe, expect, it } from "vitest";
import { hubOrigin, isRefused, markdownTable, normaliseOrigin, pairPageUrl, pickClicker, redact, tally } from "../../scripts/smoke-lib.mjs";

describe("smoke-lib", () => {
  it("pairPageUrl drops the fragment (the token never leaves the phone)", () => {
    expect(pairPageUrl("https://phonepilot.example/pair#p=ph_1&t=secret")).toBe("https://phonepilot.example/pair");
  });

  it("isRefused accepts 401, 403 and Access's 302 only", () => {
    expect([401, 403, 302].every(isRefused)).toBe(true);
    expect([200, 204, 404, 500].some(isRefused)).toBe(false);
  });

  it("pickClicker takes the first online Clicker", () => {
    expect(pickClicker({ clickers: [{ id: "a", online: false }, { id: "b", online: true }, { id: "c", online: true }] })).toEqual({ id: "b", online: true });
    expect(pickClicker({ clickers: [] })).toBeNull();
    expect(pickClicker(null)).toBeNull();
  });

  it("redact hides every secret, empty ones are ignored", () => {
    expect(redact("Bearer abc and abc again, xyz", ["abc", "", null, "xyz"])).toBe("Bearer *** and *** again, ***");
  });

  it("markdownTable escapes pipes and newlines; tally fails on any failed row but not on skipped ones", () => {
    const rows = [
      { check: "a|b", expected: "200", got: "200\nok", pass: true as const },
      { check: "c", expected: "204", got: "skipped: no Clicker", pass: "skipped" as const },
      { check: "d", expected: "401", got: "200", pass: false as const },
    ];
    expect(markdownTable(rows).split("\n")).toEqual([
      "| check | expected | got | pass |", "|---|---|---|---|",
      "| a\\|b | 200 | 200 ok | yes |", "| c | 204 | skipped: no Clicker | skipped |", "| d | 401 | 200 | **NO** |",
    ]);
    expect(tally(rows)).toEqual({ passed: 1, failed: 1, skipped: 1, ok: false });
    expect(tally(rows.slice(0, 2)).ok).toBe(true);
  });

  it("normaliseOrigin: https (or http on localhost) origins only", () => {
    expect(normaliseOrigin("https://phonepilot.example.com/")).toBe("https://phonepilot.example.com");
    expect(normaliseOrigin("http://localhost:8787")).toBe("http://localhost:8787");
    expect(() => normaliseOrigin("http://phonepilot.example.com")).toThrow(/https/);
    expect(() => normaliseOrigin(undefined as unknown as string)).toThrow(/HUB_BASE_URL/);
  });

  it("hubOrigin: HUB_BASE_URL, else phonepilot.config.json hub.url, else https://hub.hostname", () => {
    const config = { hub: { url: "https://from-config.example.com/x", hostname: "from-hostname.example.com" } };
    expect(hubOrigin({ HUB_BASE_URL: "https://phonepilot.example.com/" }, config)).toBe("https://phonepilot.example.com");
    expect(hubOrigin({ HUB_BASE_URL: " " }, config)).toBe("https://from-config.example.com");
    expect(hubOrigin({}, { hub: { hostname: "from-hostname.example.com" } })).toBe("https://from-hostname.example.com");
    expect(hubOrigin({ HUB_BASE_URL: "http://localhost:8787" }, null)).toBe("http://localhost:8787");
    expect(() => hubOrigin({}, null)).toThrow(/HUB_BASE_URL.*phonepilot\.config\.json/s);
    expect(() => hubOrigin({}, { hub: {} })).toThrow(/HUB_BASE_URL/);
    expect(() => hubOrigin({}, {})).toThrow(/hub\.url or hub\.hostname/);
  });
});
