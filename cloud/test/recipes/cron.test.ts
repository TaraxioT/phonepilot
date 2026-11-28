import { describe, expect, it } from "vitest";
import { nextCronTime, parseCron } from "../../src/recipes/cron.js";

const t = (iso: string) => Date.parse(iso);
const iso = (ms: number) => new Date(ms).toISOString();

describe("nextCronTime (5-field, UTC)", () => {
  it('nextCronTime("0 7 * * *", t)', () => {
    expect(iso(nextCronTime("0 7 * * *", t("2026-11-12T06:59:30Z")))).toBe("2026-11-12T07:00:00.000Z");
    expect(iso(nextCronTime("0 7 * * *", t("2026-11-12T07:00:00Z")))).toBe("2026-11-13T07:00:00.000Z");
    expect(iso(nextCronTime("0 7 * * *", t("2026-12-31T08:00:00Z")))).toBe("2027-01-01T07:00:00.000Z");
  });

  it("every minute is strictly after `after`", () => {
    expect(iso(nextCronTime("* * * * *", t("2026-11-12T10:15:00Z")))).toBe("2026-11-12T10:16:00.000Z");
    expect(iso(nextCronTime("* * * * *", t("2026-11-12T10:15:59.999Z")))).toBe("2026-11-12T10:16:00.000Z");
  });

  it("steps, ranges and lists", () => {
    expect(iso(nextCronTime("*/15 9-17 * * 1-5", t("2026-11-13T17:50:00Z")))).toBe("2026-11-16T09:00:00.000Z"); // Fri → Mon
    expect(iso(nextCronTime("5,35 * * * *", t("2026-11-12T10:06:00Z")))).toBe("2026-11-12T10:35:00.000Z");
    expect(iso(nextCronTime("0 0-23/6 * * *", t("2026-11-12T07:00:00Z")))).toBe("2026-11-12T12:00:00.000Z");
  });

  it("day-of-month and day-of-week are OR'd when both are restricted; 7 is Sunday", () => {
    // 2026-11-12 is a Thursday. "0 0 1 * 0" = the 1st OR any Sunday → Sunday 2026-11-15.
    expect(iso(nextCronTime("0 0 1 * 0", t("2026-11-12T00:00:00Z")))).toBe("2026-11-15T00:00:00.000Z");
    expect(iso(nextCronTime("0 0 * * 7", t("2026-11-12T00:00:00Z")))).toBe("2026-11-15T00:00:00.000Z");
  });

  it("a day field starting with * counts as unrestricted for the OR rule (Vixie cron)", () => {
    // Plain *: only the other day field decides. 2026-11-12 is a Thursday.
    expect(iso(nextCronTime("0 0 * * 1", t("2026-11-12T00:00:00Z")))).toBe("2026-11-16T00:00:00.000Z"); // next Monday
    expect(iso(nextCronTime("0 0 13 * *", t("2026-11-12T00:00:00Z")))).toBe("2026-11-13T00:00:00.000Z");
    // */2 day-of-month with a weekday: Mondays only, not "odd days OR Mondays" (which would give Friday the 13th).
    expect(parseCron("0 0 */2 * 1")).toMatchObject({ domAny: true, dowAny: false });
    expect(iso(nextCronTime("0 0 */2 * 1", t("2026-11-12T00:00:00Z")))).toBe("2026-11-16T00:00:00.000Z");
    // */2 day-of-week with a day of month: the 20th only, not "the 20th OR Sun/Tue/Thu/Sat" (which would give the 14th).
    expect(iso(nextCronTime("0 0 20 * */2", t("2026-11-12T00:00:00Z")))).toBe("2026-11-20T00:00:00.000Z");
  });

  it("month and leap day", () => {
    expect(iso(nextCronTime("0 12 29 2 *", t("2026-11-12T00:00:00Z")))).toBe("2028-02-29T12:00:00.000Z");
    expect(iso(nextCronTime("30 6 1 jan *", t("2026-11-12T00:00:00Z")))).toBe("2027-01-01T06:30:00.000Z");
  });

  it("rejects invalid expressions", () => {
    for (const e of ["", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "a b c d e", "*/0 * * * *", "5-1 * * * *"]) {
      expect(() => parseCron(e), e).toThrow(/invalid cron/);
    }
  });

  it("an expression that never fires throws", () => {
    expect(() => nextCronTime("0 0 31 2 *", t("2026-11-12T00:00:00Z"))).toThrow(/invalid cron/);
  });
});
