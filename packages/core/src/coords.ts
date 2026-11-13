const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Pixel coords of an image → normalized [0,1] coords (clamped). */
export function pxToNorm(p: { x: number; y: number }, frame: { w: number; h: number }): { x: number; y: number } {
  return { x: clamp01(p.x / frame.w), y: clamp01(p.y / frame.h) };
}

/** Normalized coords → whole pixels of an image of the given size. */
export function normToPx(p: { x: number; y: number }, frame: { w: number; h: number }): { x: number; y: number } {
  return { x: Math.round(p.x * frame.w), y: Math.round(p.y * frame.h) };
}

/** Longest side of the agent's view space (and of every screenshot it is shown). */
export const VIEW_MAX_SIDE = 1024;

/**
 * The view space for a screen (or any image of it): the same aspect, scaled so the longest side is `maxSide`.
 * 1440×3200 → 461×1024. A frame fetched with maxSide 1024 already has this size, so its pixels are view pixels.
 */
export function viewSize(size: { w: number; h: number }, maxSide = VIEW_MAX_SIDE): { w: number; h: number } {
  const scale = maxSide / Math.max(size.w, size.h);
  return { w: Math.max(1, Math.round(size.w * scale)), h: Math.max(1, Math.round(size.h * scale)) };
}
