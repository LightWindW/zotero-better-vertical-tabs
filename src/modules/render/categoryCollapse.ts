/**
 * Smooth collapse/expand animation for category wrappers.
 *
 * The default CSS lets the grid track size follow the natural height of
 * `.vertical-tabs-items`. The `.collapsed` class pins the items at
 * `height: 0` (plus opacity 0 and chevron rotation), so the collapsed end
 * state stays collapsed after this module clears its inline styles. This
 * module animates the actual `height` of the items container so the wrapper
 * shrinks/grows smoothly.
 *
 * Animating `height` between explicit pixel values is more reliable in
 * Firefox/Zotero than transitioning `grid-template-rows` with `auto`/`1fr`.
 *
 * It is intentionally separate from `categoryPreview.ts` (drag preview) to
 * keep the two animation systems isolated; each system cancels the other
 * before taking over an element, preventing conflicting inline styles.
 */

const ANIMATION_CLASS = "vt-height-animating";
const ITEMS_SELECTOR = ":scope > .vertical-tabs-items";
export const COLLAPSE_ANIMATION_MS = 450;
const ANIMATION_MS = COLLAPSE_ANIMATION_MS;

interface CollapseState {
  timeout: number;
}

const stateMap = new WeakMap<HTMLElement, CollapseState>();

function getWindow(doc: Document | null): Window | undefined {
  return doc?.defaultView || undefined;
}

function getItemsContainer(wrapper: HTMLElement): HTMLElement | null {
  return wrapper.querySelector(ITEMS_SELECTOR);
}

function clearState(wrapper: HTMLElement): void {
  stateMap.delete(wrapper);
}

function finishAnimation(wrapper: HTMLElement): void {
  const items = getItemsContainer(wrapper);
  if (items) {
    items.style.height = "";
    items.style.removeProperty("padding-top");
    items.style.removeProperty("padding-bottom");
  }
  wrapper.classList.remove(ANIMATION_CLASS);
  clearState(wrapper);
}

function parsePx(value: string | undefined): number {
  const n = value ? parseFloat(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

function forceReflow(element: HTMLElement): void {
  void element.offsetHeight;
}

function scheduleFinish(doc: Document, wrapper: HTMLElement): void {
  const existing = stateMap.get(wrapper);
  const win = getWindow(doc);
  if (existing && win) {
    win.clearTimeout(existing.timeout);
  }

  if (!win) {
    finishAnimation(wrapper);
    return;
  }

  const timeout = win.setTimeout(() => {
    if (wrapper.isConnected) {
      finishAnimation(wrapper);
    } else {
      clearState(wrapper);
    }
  }, ANIMATION_MS);

  stateMap.set(wrapper, { timeout });
}

/**
 * Toggle the collapsed state of a category wrapper with a smooth height
 * animation. Returns the target collapsed state.
 */
export function toggleCategoryCollapseAnimated(
  doc: Document,
  wrapper: HTMLElement,
): boolean {
  const targetCollapsed = !wrapper.classList.contains("collapsed");

  const items = getItemsContainer(wrapper);
  if (!items) {
    cancelCategoryCollapseAnimation(wrapper, { reset: true });
    wrapper.classList.toggle("collapsed", targetCollapsed);
    return targetCollapsed;
  }
  const win = getWindow(doc);

  // Interrupting a running expand/collapse: read the LIVE interpolated
  // geometry BEFORE touching `transition`. Setting `transition: none` first
  // cancels an active CSS transition by snapping computed style to its end
  // value (e.g. full expanded height), which is what caused the jump.
  // Once measured, freezing transitions + pinning these exact values keeps
  // layout visually stationary at the interruption point.
  const cs = win?.getComputedStyle(items);
  const startHeight = items.getBoundingClientRect().height;
  const startPt = parsePx(cs?.getPropertyValue("padding-top"));
  const startPb = parsePx(cs?.getPropertyValue("padding-bottom"));

  items.style.setProperty("transition", "none", "important");
  cancelCategoryCollapseAnimation(wrapper);

  items.style.boxSizing = "border-box";
  items.style.height = `${startHeight}px`;
  items.style.paddingTop = `${startPt}px`;
  items.style.paddingBottom = `${startPb}px`;
  wrapper.classList.toggle("collapsed", targetCollapsed);
  wrapper.classList.add(ANIMATION_CLASS);

  // Measure target natural geometry with transition frozen and inline
  // height/padding released so CSS (2px padding or 0px collapsed) supplies it.
  items.style.setProperty("transition", "none", "important");
  items.style.height = targetCollapsed ? "0px" : "auto";
  items.style.paddingTop = targetCollapsed ? "0px" : "";
  items.style.paddingBottom = targetCollapsed ? "0px" : "";
  forceReflow(items);
  const naturalH = items.getBoundingClientRect().height;
  const targetCs = win?.getComputedStyle(items);
  const targetPt = targetCollapsed
    ? 0
    : parsePx(targetCs?.getPropertyValue("padding-top"));
  const targetPb = targetCollapsed
    ? 0
    : parsePx(targetCs?.getPropertyValue("padding-bottom"));
  const targetHeight = targetCollapsed ? 0 : naturalH;

  // Restore pinned start values and commit with transitions still frozen.
  items.style.height = `${startHeight}px`;
  items.style.paddingTop = `${startPt}px`;
  items.style.paddingBottom = `${startPb}px`;
  forceReflow(items);
  items.style.removeProperty("transition");

  // Write target synchronously (start already committed via reflow above):
  // CSS .vt-height-animating transitions height AND vertical padding together.
  items.style.height = `${targetHeight}px`;
  items.style.paddingTop = `${targetPt}px`;
  items.style.paddingBottom = `${targetPb}px`;

  scheduleFinish(doc, wrapper);
  return targetCollapsed;
}

/**
 * Immediately stop any collapse/expand animation on the wrapper.
 *
 * By default the inline `height` on `.vertical-tabs-items` is preserved so
 * that a new animation can start smoothly from the current interpolated
 * height. Pass `{ reset: true }` to also clear the inline style, restoring
 * full control to the CSS classes.
 */
export function cancelCategoryCollapseAnimation(
  wrapper: HTMLElement,
  options: { reset?: boolean } = {},
): void {
  const state = stateMap.get(wrapper);
  if (state) {
    const win = getWindow(wrapper.ownerDocument);
    if (win) win.clearTimeout(state.timeout);
    clearState(wrapper);
  }
  wrapper.classList.remove(ANIMATION_CLASS);
  if (options.reset) {
    const items = getItemsContainer(wrapper);
    if (items) {
      items.style.height = "";
      items.style.removeProperty("padding-top");
      items.style.removeProperty("padding-bottom");
    }
  }
}
