const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Pixel coords of an image → normalized [0,1] coords (clamped). */
export function pxToNorm(p: { x: number; y: number }, frame: { w: number; h: number }): { x: number; y: number } {
  return { x: clamp01(p.x / frame.w), y: clamp01(p.y / frame.h) };
}

/** Normalized coords → whole pixels of an image of the given size. */
export function normToPx(p: { x: number; y: number }, frame: { w: number; h: number }): { x: number; y: number } {
  return { x: Math.round(p.x * frame.w), y: Math.round(p.y * frame.h) };
}
