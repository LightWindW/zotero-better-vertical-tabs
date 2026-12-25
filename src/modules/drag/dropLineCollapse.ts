/**
 * Center-collapse exit animation for the insertion placeholder divider line
 * on user release ("放手时分割线左右向中间收拢后消失").
 *
 * Why a detached viewport-fixed bar:
 * - Item indicators live in pseudo-elements (`::before` / `::after`) of anchor
 *   rows that `renderCategories` destroys on drop (`innerHTML = ""`), killing
 *   any CSS transition mid-exit.
 * - A standalone 1px bar on `document.documentElement` survives list rebuilds
 *   and the entire float-card flight, and contracts both ends symmetrically
 *   toward the line's center (`transform-origin: 50% 50%`, `scaleX: 1 -> 0`).
 */

export const DROP_LINE_COLLAPSE_MS = 200;
export const DROP_LINE_EXIT_CLASS = "vt-drop-line-exit";

export interface LineExitSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
  backgroundColor: string;
  opacity: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Pure start/end transforms that keep the bar center fixed while scaleX->0. */
export function computeLineCollapseTransforms(snap: {
  left: number;
  top: number;
}): { from: string; to: string } {
  const t = `translate3d(${round2(snap.left)}px, ${round2(snap.top)}px, 0)`;
  return { from: `${t} scaleX(1)`, to: `${t} scaleX(0)` };
}

function snapshotPseudoLine(
  doc: Document,
  host: HTMLElement,
  pseudo: "::before" | "::after",
): LineExitSnapshot | null {
  const win = doc.defaultView;
  if (!win?.getComputedStyle || !host.isConnected) return null;
  const cs = win.getComputedStyle(host, pseudo);
  if (!cs || parseFloat(cs.opacity || "0") <= 0.01) return null;

  const r = host.getBoundingClientRect();
  const rowCs = win.getComputedStyle(host);
  if (!rowCs) return null;
  const h = parseFloat(cs.height) || 1;
  const leftInset = parseFloat(cs.left);
  const rightInset = parseFloat(cs.right);
  const bl = parseFloat(rowCs.borderLeftWidth || "0") || 0;
  const br = parseFloat(rowCs.borderRightWidth || "0") || 0;
  const lInset = Number.isNaN(leftInset) ? 8 : leftInset;
  const rInset = Number.isNaN(rightInset) ? 8 : rightInset;
  const width = r.width - bl - br - lInset - rInset;
  if (width < 4) return null;

  const left = r.left + bl + lInset;
  let centerY: number;
  if (pseudo === "::before") {
    const topPx = parseFloat(cs.top);
    if (Number.isNaN(topPx)) return null;
    const bt = parseFloat(rowCs.borderTopWidth || "0") || 0;
    const containerLine =
      host.classList.contains("vertical-tabs-drop-zone") ||
      host.classList.contains("vertical-tabs-items");
    // Container ::before uses translateY(-50%) scaleX(...) so topPx IS its center.
    centerY = containerLine ? r.top + bt + topPx : r.top + bt + topPx + h / 2;
  } else {
    const botPx = parseFloat(cs.bottom);
    if (Number.isNaN(botPx)) return null;
    const bb = parseFloat(rowCs.borderBottomWidth || "0") || 0;
    centerY = r.bottom - bb - botPx - h / 2;
  }
  const top = centerY - h / 2;

  return {
    left,
    top,
    width,
    height: h,
    backgroundColor: cs.backgroundColor || "rgba(120, 120, 120, 0.35)",
    opacity: Math.min(1, parseFloat(cs.opacity) || 1),
  };
}

/** Snapshot the currently visible item insertion line (row or top/empty gap). */
export function snapshotItemIndicatorLine(
  doc: Document,
): LineExitSnapshot | null {
  const anchorRow = doc.querySelector<HTMLElement>(
    ".vertical-tabs-item.drop-before, .vertical-tabs-item.drop-after",
  );
  if (anchorRow) {
    const pseudo = anchorRow.classList.contains("drop-before")
      ? "::before"
      : "::after";
    return snapshotPseudoLine(doc, anchorRow, pseudo);
  }
  const container = doc.querySelector<HTMLElement>(
    ".vertical-tabs-drop-zone.vt-drop-preview-empty, .vertical-tabs-drop-zone.vt-drop-preview-top-gap, .vertical-tabs-items.vt-drop-preview-top-gap",
  );
  if (container) return snapshotPseudoLine(doc, container, "::before");
  return null;
}

/** Snapshot the currently visible category gap divider bar. */
export function snapshotCategoryIndicatorLine(
  doc: Document,
): LineExitSnapshot | null {
  const win = doc.defaultView;
  if (!win?.getComputedStyle) return null;
  const bars = doc.querySelectorAll<HTMLElement>(
    ".vertical-tabs-category-gap-indicator",
  );
  for (const bar of bars) {
    if (!bar.isConnected) continue;
    const cs = win.getComputedStyle(bar);
    if (!cs) continue;
    const opacity = parseFloat(cs.opacity || "0");
    if (opacity <= 0.01) continue;
    const r = bar.getBoundingClientRect();
    if (r.width < 4) continue;
    // Element rect includes scaleX transform: recompute full width from its
    // untransformed layout box if scale is currently mid-grow.
    const fullWidth = bar.offsetWidth >= 4 ? bar.offsetWidth : r.width;
    const centerX = r.left + r.width / 2;
    return {
      left: centerX - fullWidth / 2,
      top: r.top + r.height / 2 - (parseFloat(cs.height) || 1) / 2,
      width: fullWidth,
      height: parseFloat(cs.height) || 1,
      backgroundColor: cs.backgroundColor || "rgba(120, 120, 120, 0.35)",
      opacity: Math.min(1, opacity),
    };
  }
  return null;
}

export function clearLineCollapseExits(doc: Document): void {
  doc.querySelectorAll(`.${DROP_LINE_EXIT_CLASS}`).forEach((el: Element) => {
    el.remove();
  });
}

/** Spawn the center-contracting exit line at the snapshot's screen position. */
export function playLineCollapseExit(
  doc: Document,
  snap: LineExitSnapshot | null,
): HTMLElement | null {
  if (!snap || snap.width < 4) return null;
  const host = doc.documentElement || doc.body;
  if (!host) return null;
  clearLineCollapseExits(doc);

  const bar = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  bar.className = DROP_LINE_EXIT_CLASS;
  const transforms = computeLineCollapseTransforms(snap);
  const startOpacity = Math.max(0.35, snap.opacity);
  bar.style.cssText = [
    "position: fixed",
    "left: 0px",
    "top: 0px",
    "margin: 0",
    "padding: 0",
    "border: none",
    `width: ${round2(snap.width)}px`,
    `height: ${round2(Math.max(1, snap.height))}px`,
    "border-radius: 0.5px",
    `background: ${snap.backgroundColor}`,
    `opacity: ${round2(startOpacity)}`,
    "pointer-events: none",
    "z-index: 2147483645",
    "transform-origin: 50% 50%",
    "will-change: transform, opacity",
    "transition: none",
    `transform: ${transforms.from}`,
  ].join("; ");
  host.appendChild(bar);

  // Commit full-width bar before starting the symmetric contraction.
  void bar.offsetHeight;
  bar.style.transition = `transform ${DROP_LINE_COLLAPSE_MS}ms cubic-bezier(0.25, 0.8, 0.25, 1), opacity ${Math.round(DROP_LINE_COLLAPSE_MS * 0.65)}ms ease ${Math.round(DROP_LINE_COLLAPSE_MS * 0.35)}ms`;
  bar.style.transform = transforms.to;
  bar.style.opacity = "0";

  const win = doc.defaultView;
  const removeBar = () => bar.remove();
  if (win?.setTimeout) {
    win.setTimeout(removeBar, DROP_LINE_COLLAPSE_MS + 50);
  } else {
    setTimeout(removeBar, DROP_LINE_COLLAPSE_MS + 50);
  }
  return bar;
}
