// Types for smoke-lib.mjs (so the vitest unit test can import it from TypeScript).
export interface SmokeRow { check: string; expected: string; got: string; pass: boolean | "skipped" }
export function pairPageUrl(pairingLink: string): string;
export function isRefused(status: number): boolean;
export function pickClicker<T extends { online?: boolean }>(list: { clickers?: T[] } | null | undefined): T | null;
export function redact(text: unknown, secrets: (string | null | undefined)[]): string;
export function markdownTable(rows: SmokeRow[]): string;
export function tally(rows: SmokeRow[]): { passed: number; failed: number; skipped: number; ok: boolean };
export function normaliseOrigin(raw: string | undefined): string;
export interface PhonepilotConfigLike { hub?: { url?: unknown; hostname?: unknown } }
export function hubOrigin(env: { HUB_BASE_URL?: string } | undefined, config: PhonepilotConfigLike | null | undefined): string;
