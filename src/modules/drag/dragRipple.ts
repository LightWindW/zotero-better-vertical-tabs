/**
 * Ripple avoidance for vertical drag-to-reorder.
 *
 * Items on both sides of the insertion line lean away from it. Counting `n`
 * from the line (0 = the item touching it), item n moves
 * `A * 0.7^n` (upward above the line, downward below it) and starts
 * `24ms * n` later, so the push spreads out like a ripple.
 *
 * The offsets are exposed as CSS custom properties (`--vt-ripple-y`,
 * `--vt-ripple-delay`) and composed with the one-row gap shift by the
 * `.vt-drop-preview-shift` CSS rule — no layout property is touched.
 */

export const RIPPLE_AMPLITUDE_PX = 8;
export const RIPPLE_DECAY = 0.7;
export const RIPPLE_STAGGER_MS = 24;
/** Beyond this distance the offset is sub-pixel (~0.6px at A=8). */
export const RIPPLE_MAX_DISTANCE = 6;

export interface RippleOffset {
  el: HTMLElement;
  y: number;
  delayMs: number;
}

/**
 * Compute the ripple displacement for each row in natural (top-to-bottom)
 * order, given the insertion gap index `gapIndex` (0 = before all rows,
 * `rows.length` = after all rows).
 */
export function computeRippleOffsets(
  rows: readonly HTMLElement[],
  gapIndex: number,
  amplitude = RIPPLE_AMPLITUDE_PX,
): RippleOffset[] {
  const gap = Math.max(0, Math.min(gapIndex, rows.length));
  return rows.map((el, i) => {
    const n = i < gap ? gap - 1 - i : i - gap;
    const magnitude =
      amplitude * Math.pow(RIPPLE_DECAY, Math.min(n, RIPPLE_MAX_DISTANCE));
    const y = ((i < gap ? -1 : 1) * Math.round(magnitude * 100)) / 100;
    return { el, y, delayMs: n * RIPPLE_STAGGER_MS };
  });
}

/** Write ripple offsets onto the rows (call together with the gap shift). */
export function applyRippleOffsets(offsets: readonly RippleOffset[]): void {
  for (const { el, y, delayMs } of offsets) {
    el.style.setProperty("--vt-ripple-y", `${y}px`);
    el.style.setProperty("--vt-ripple-delay", `${delayMs}ms`);
  }
}

/** Remove ripple inline properties from one row. */
export function clearRipple(el: Element): void {
  const htmlEl = el as HTMLElement;
  htmlEl.style.removeProperty("--vt-ripple-y");
  htmlEl.style.removeProperty("--vt-ripple-delay");
}
