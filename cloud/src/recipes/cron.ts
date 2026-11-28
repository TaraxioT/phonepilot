// Lane R. 5-field cron (minute hour day-of-month month day-of-week), evaluated in UTC.
// Supports *, lists, ranges, steps (*/n, a-b/n, a/n) and three-letter month and weekday names. Day-of-week 0 and 7 are
// Sunday. When both day fields are restricted, a day matches if either does (classic cron). As in Vixie cron, a day
// field that starts with "*" (so "*" and "*/2") counts as unrestricted for that rule.

export interface CronSpec {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function invalid(expr: string, why: string): never {
  throw new Error(`invalid cron "${expr}": ${why}`);
}

function parseField(expr: string, field: string, min: number, max: number, names?: string[], nameBase = 0): Set<number> {
  const out = new Set<number>();
  const value = (s: string): number => {
    const named = names?.indexOf(s.toLowerCase()) ?? -1;
    if (named >= 0) return named + nameBase;
    if (!/^\d+$/.test(s)) invalid(expr, `bad value "${s}"`);
    const n = Number(s);
    if (n < min || n > max) invalid(expr, `${n} out of range ${min}-${max}`);
    return n;
  };
  for (const part of field.split(",")) {
    const [range, stepText, extra] = part.split("/");
    if (extra !== undefined || !range) invalid(expr, `bad field "${field}"`);
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) invalid(expr, `bad step "${stepText}"`);
      step = Number(stepText);
    }
    let lo: number;
    let hi: number;
    if (range === "*") {
      [lo, hi] = [min, max];
    } else if (range.includes("-")) {
      const [a, b, more] = range.split("-");
      if (more !== undefined || !a || !b) invalid(expr, `bad range "${range}"`);
      [lo, hi] = [value(a), value(b)];
      if (lo > hi) invalid(expr, `bad range "${range}"`);
    } else {
      lo = value(range);
      hi = stepText !== undefined ? max : lo;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): CronSpec {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5 || fields[0] === "") invalid(expr, "expected 5 fields");
  const [mi, ho, dm, mo, dw] = fields as [string, string, string, string, string];
  const dow = parseField(expr, dw, 0, 7, DAYS);
  if (dow.has(7)) {
    dow.delete(7);
    dow.add(0);
  }
  return {
    minute: parseField(expr, mi, 0, 59),
    hour: parseField(expr, ho, 0, 23),
    dom: parseField(expr, dm, 1, 31),
    month: parseField(expr, mo, 1, 12, MONTHS, 1),
    dow,
    domAny: dm.startsWith("*"),
    dowAny: dw.startsWith("*"),
  };
}

function dayMatches(s: CronSpec, d: Date): boolean {
  const dom = s.dom.has(d.getUTCDate());
  const dow = s.dow.has(d.getUTCDay());
  if (s.domAny && s.dowAny) return true;
  if (s.domAny) return dow;
  if (s.dowAny) return dom;
  return dom || dow;
}

/** The first minute strictly after `after` (epoch ms) that matches `expr`. Throws when nothing matches within 8 years. */
export function nextCronTime(expr: string, after: number): number {
  const s = parseCron(expr);
  const d = new Date(Math.floor(after / 60_000) * 60_000 + 60_000);
  const limit = after + 8 * 366 * 24 * 3600_000;
  while (d.getTime() <= limit) {
    if (!s.month.has(d.getUTCMonth() + 1)) {
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCHours(0, 0, 0, 0);
    } else if (!dayMatches(s, d)) {
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0, 0, 0);
    } else if (!s.hour.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0);
    } else if (!s.minute.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
    } else {
      return d.getTime();
    }
  }
  invalid(expr, "never fires");
}
