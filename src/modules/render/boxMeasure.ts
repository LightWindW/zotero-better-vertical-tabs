/**
 * Box-model-safe geometry measurement for row height animations.
 *
 * getBoundingClientRect() always returns the TOTAL border-box height, while
 * an inline `height` targets the content box for content-box rows and the
 * border box for border-box rows. `content` is therefore the exact value to
 * write into inline `height`, and `padTop` / `padBottom` are ALWAYS the row's
 * natural padding so callers that zero padding during a collapse can restore
 * the real values instead of leaving padding at 0 (removing a 0px inline
 * padding later would re-run the CSS padding transition and make the row
 * briefly shrink/grow).
 */

export interface RowGeometry {
  /** Height the inline `height` property should use (content box). */
  content: number;
  padTop: number;
  padBottom: number;
  marginTop: number;
  marginBottom: number;
}

/**
 * Measure the row's current rendered geometry. Must be called while the
 * row's padding is at its natural value (no zeroing inline styles set).
 */
export function measureRowGeometry(
  doc: Document,
  el: HTMLElement,
): RowGeometry {
  const total = el.getBoundingClientRect().height;
  const cs = doc.defaultView?.getComputedStyle(el);
  if (!cs) {
    return {
      content: total,
      padTop: 0,
      padBottom: 0,
      marginTop: 0,
      marginBottom: 0,
    };
  }
  const marginTop = parseFloat(cs.marginTop) || 0;
  const marginBottom = parseFloat(cs.marginBottom) || 0;
  const padTop = parseFloat(cs.paddingTop) || 0;
  const padBottom = parseFloat(cs.paddingBottom) || 0;
  if (cs.boxSizing === "border-box") {
    return { content: total, padTop, padBottom, marginTop, marginBottom };
  }
  return {
    content: Math.max(0, total - padTop - padBottom),
    padTop,
    padBottom,
    marginTop,
    marginBottom,
  };
}
