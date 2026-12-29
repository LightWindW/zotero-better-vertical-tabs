/**
 * Category reorder gap preview.
 *
 * While a category header is dragged, the source wrapper sits in the DOM at a
 * fixed zero-height / zero-margin footprint (see categoryDragSource.ts). A
 * blank gap one header-pitch tall opens at the target position: the container
 * children at and below the gap slide down (`vt-drop-preview-shift`, transform
 * transition), and a thin insertion bar glides to the vertical center of the
 * future header box.
 *
 * Because the source wrapper's flow footprint stays constant during the drag,
 * layout offsets (`offsetTop`) never drift mid-animation. Positions are
 * computed in LAYOUT coordinates (offsetTop / margins), which ignore the
 * in-flight transform transitions, so the indicator never chases itself and
 * the fresh-DOM natural positions after a drop match the pre-drop shifted
 * positions to the pixel.
 */

const STATE_KEY = "__vtCategoryGapPreviewState";
// Shared with dropPreview.ts (item shifts) — same CSS class and var.
const SHIFT_CLASS = "vt-drop-preview-shift";
const SHIFT_VAR = "--vt-drop-shift-y";
const INDICATOR_CLASS = "vertical-tabs-category-gap-indicator";
const EMPTY_PLACEHOLDER_CLASS = "vt-category-empty-placeholder";
/** Category header box height (matches .vertical-tabs-category-header). */
const HEADER_HEIGHT_PX = 36;
/** Default wrapper margin-bottom when computed style is unavailable. */
const DEFAULT_MARGIN_BOTTOM_PX = 2;
const INDICATOR_FADE_MS = 150;

interface CategoryGapPreviewState {
  shifted: Set<Element>;
  /** First shifted wrapper/child; null means the gap sits after the last child. */
  gapBefore: Element | null;
  /** Whether a gap is currently shown (gapBefore may be null for "at end"). */
  active: boolean;
  indicator: HTMLElement | null;
  indicatorTimeout: number | undefined;
  /** Blank header-box placeholder for an empty (0-category) target container. */
  emptyPlaceholder: HTMLElement | null;
  /** Scroll container holding the preview. */
  container: HTMLElement | null;
  /**
   * Layout offset (relative to container padding edge) where the dragged
   * header's border-box top will sit once placed naturally at this gap.
   */
  headerOffsetTop: number;
}

function getState(doc: Document): CategoryGapPreviewState {
  const existing = (doc as any)[STATE_KEY] as
    | CategoryGapPreviewState
    | undefined;
  if (existing) return existing;
  const state: CategoryGapPreviewState = {
    shifted: new Set(),
    gapBefore: null,
    active: false,
    indicator: null,
    indicatorTimeout: undefined,
    emptyPlaceholder: null,
    container: null,
    headerOffsetTop: 0,
  };
  (doc as any)[STATE_KEY] = state;
  return state;
}

function getCategoryWrappers(container: Element): HTMLElement[] {
  return Array.from(
    container.querySelectorAll(":scope > .vertical-tabs-category"),
  ) as HTMLElement[];
}

/**
 * Every container child that must slide with the gap: category wrappers AND
 * the uncategorized drop-zone AND separators. Shifting only the categories
 * would let the content below (drop-zone with its tabs) overlap the shifted
 * categories by one gap height.
 */
function getShiftableChildren(container: Element): HTMLElement[] {
  return (Array.from(container.children) as HTMLElement[]).filter(
    (el) =>
      !el.classList.contains(INDICATOR_CLASS) &&
      !el.classList.contains(EMPTY_PLACEHOLDER_CLASS),
  );
}

function computedMarginPx(
  doc: Document,
  el: Element,
  prop: "margin-top" | "margin-bottom",
  fallback: number,
): number {
  const cs = doc.defaultView?.getComputedStyle?.(el);
  const raw = cs?.getPropertyValue(prop);
  const parsed = raw ? parseFloat(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Outer flow height a dragged category adds to the flex column: header + mb. */
function computeGapPitchPx(doc: Document, sample: HTMLElement): number {
  const mb = computedMarginPx(
    doc,
    sample,
    "margin-bottom",
    DEFAULT_MARGIN_BOTTOM_PX,
  );
  return HEADER_HEIGHT_PX + mb;
}

function applyShift(el: HTMLElement, pitchPx: number): void {
  el.style.setProperty(SHIFT_VAR, `${pitchPx}px`);
  el.classList.add(SHIFT_CLASS);
}

function removeShift(el: Element): void {
  const htmlEl = el as HTMLElement;
  htmlEl.classList.remove(SHIFT_CLASS);
  htmlEl.style.removeProperty(SHIFT_VAR);
}

function cancelIndicatorTimeout(
  doc: Document,
  state: CategoryGapPreviewState,
): void {
  if (state.indicatorTimeout !== undefined) {
    doc.defaultView?.clearTimeout(state.indicatorTimeout);
    state.indicatorTimeout = undefined;
  }
}

/**
 * Show/move the gap to `position` relative to `targetWrapper`
 * ("before" opens the gap above it, "after" below it).
 *
 * `options.immediate` commits shifts and the indicator position with all
 * transitions frozen (one forced reflow, then transitions restored), so the
 * origin placeholder can be born on dragstart's first painted frame with zero
 * movement of surrounding siblings.
 */
export function applyCategoryGapPreview(
  doc: Document,
  targetWrapper: HTMLElement,
  position: "before" | "after",
  options?: { immediate?: boolean },
): void {
  const immediate = !!options?.immediate;
  const container = targetWrapper.parentElement;
  if (!container) return;
  const state = getState(doc);
  if (state.emptyPlaceholder) {
    state.emptyPlaceholder.remove();
    state.emptyPlaceholder = null;
  }
  const wrappers = getCategoryWrappers(container);
  const targetIndex = wrappers.indexOf(targetWrapper);
  if (targetIndex < 0) return;

  // "after" shifts the NEXT container child, which may be the drop-zone (or
  // a separator) when the target is the last category.
  const shiftables = getShiftableChildren(container);
  const firstShifted =
    position === "before"
      ? targetWrapper
      : (shiftables[shiftables.indexOf(targetWrapper) + 1] ?? null);
  if (
    !immediate &&
    state.active &&
    state.gapBefore === firstShifted &&
    state.indicator
  ) {
    return;
  }

  const pitchPx = computeGapPitchPx(doc, targetWrapper);

  // Update the shifted set: everything below the gap, so no content stays
  // behind to be overlapped.
  const desired = new Set<Element>(
    firstShifted ? shiftables.slice(shiftables.indexOf(firstShifted)) : [],
  );
  for (const el of state.shifted) {
    if (!desired.has(el)) removeShift(el);
  }
  for (const el of desired) {
    applyShift(el as HTMLElement, pitchPx);
  }
  state.shifted = desired;
  state.gapBefore = firstShifted;
  state.active = true;
  state.container = container as HTMLElement;

  // Exact layout offset of the future header's border-box top in fresh DOM.
  let headerOffsetTop: number;
  if (firstShifted) {
    const mt = computedMarginPx(doc, firstShifted, "margin-top", 0);
    headerOffsetTop = firstShifted.offsetTop - mt;
  } else {
    const last = wrappers[wrappers.length - 1];
    if (last) {
      const mb = computedMarginPx(
        doc,
        last,
        "margin-bottom",
        DEFAULT_MARGIN_BOTTOM_PX,
      );
      headerOffsetTop = last.offsetTop + last.offsetHeight + mb;
    } else {
      headerOffsetTop = 0;
    }
  }
  state.headerOffsetTop = headerOffsetTop;

  cancelIndicatorTimeout(doc, state);
  // The bar has `transform: translateY(-50%) scaleX(...)` and height 1px, so
  // setting `top` to the exact header center Y places its rendered line center
  // right on the midpoint of the future header box.
  const top = `${headerOffsetTop + HEADER_HEIGHT_PX / 2}px`;

  if (immediate) {
    let immediateIndicator = state.indicator;
    if (!immediateIndicator || !immediateIndicator.isConnected) {
      immediateIndicator = doc.createElement("div");
      immediateIndicator.className = INDICATOR_CLASS;
      container.appendChild(immediateIndicator);
      state.indicator = immediateIndicator;
    }
    const freezeTargets: HTMLElement[] = [...shiftables, immediateIndicator];
    const saved = freezeTargets.map((el) => ({
      el,
      value: el.style.getPropertyValue("transition"),
      priority: el.style.getPropertyPriority("transition"),
    }));
    for (const el of freezeTargets) {
      el.style.setProperty("transition", "none", "important");
    }

    immediateIndicator.style.top = top;
    immediateIndicator.style.setProperty("--vt-indicator-scale", "1");
    immediateIndicator.style.opacity = "1";

    void (container as HTMLElement).offsetHeight;
    for (const s of saved) {
      if (s.value) s.el.style.setProperty("transition", s.value, s.priority);
      else s.el.style.removeProperty("transition");
    }
    return;
  }

  const topStr = top;
  let indicator = state.indicator;
  if (!indicator || !indicator.isConnected) {
    indicator = doc.createElement("div");
    indicator.className = INDICATOR_CLASS;
    indicator.style.top = topStr;
    indicator.style.setProperty("--vt-indicator-scale", "0");
    container.appendChild(indicator);
    state.indicator = indicator;
    // Commit the collapsed, transparent state before growing from the middle.
    void indicator.offsetHeight;
  }
  indicator.style.top = topStr;
  indicator.style.setProperty("--vt-indicator-scale", "1");
  indicator.style.opacity = "1";
}

/**
 * Category-gap preview for a container that has ZERO category wrappers (only
 * the uncategorized drop-zone and/or a separator): shifts all flow children
 * down by one header pitch, draws a blank category-header placeholder box in
 * the opened gap and places the insertion/divider bar right below that header
 * box (between the future category and the uncategorized items).
 *
 * `getCategoryGapInsertBefore` returns `null` (append as the only category)
 * and `getCategoryGapLandingRect` / `clearCategoryGapPreview` work unchanged.
 */
export function applyEmptyCategoryGapPreview(
  doc: Document,
  container: HTMLElement,
  pitchPx = HEADER_HEIGHT_PX + DEFAULT_MARGIN_BOTTOM_PX,
): void {
  if (!container?.isConnected) return;
  const state = getState(doc);
  cancelIndicatorTimeout(doc, state);

  const shiftables = getShiftableChildren(container);
  const firstShifted = shiftables[0] ?? null;
  const desired = new Set<Element>(shiftables);
  for (const el of state.shifted) {
    if (!desired.has(el)) removeShift(el);
  }
  for (const el of shiftables) applyShift(el, pitchPx);
  state.shifted = new Set<Element>(shiftables);
  state.gapBefore = firstShifted;
  state.active = true;
  state.container = container;

  const mt = firstShifted
    ? computedMarginPx(doc, firstShifted, "margin-top", 0)
    : 0;
  const headerOffsetTop = firstShifted
    ? firstShifted.offsetTop - mt
    : (container.clientTop || 0) + 2;
  state.headerOffsetTop = headerOffsetTop;

  // Blank category-header placeholder (purely visual, never hit-tested).
  let placeholder = state.emptyPlaceholder;
  if (!placeholder || !placeholder.isConnected) {
    placeholder = doc.createElement("div");
    placeholder.className = EMPTY_PLACEHOLDER_CLASS;
    placeholder.style.cssText = [
      "position:absolute",
      "left:6px",
      "right:6px",
      `height:${HEADER_HEIGHT_PX}px`,
      "box-sizing:border-box",
      "border-radius:6px",
      "background:var(--material-hover, rgba(0, 0, 0, 0.04))",
      "border:1px dashed var(--vt-drop-outline-color, rgba(120, 120, 120, 0.55))",
      "pointer-events:none",
      "z-index:5",
      "transition:top 0.18s var(--vt-drag-spring), opacity 0.14s ease",
    ].join(";");
    container.appendChild(placeholder);
    state.emptyPlaceholder = placeholder;
    // Start at target slot without a slide-in from 0 on first mount.
    placeholder.style.top = `${headerOffsetTop}px`;
    placeholder.style.opacity = "0";
    void placeholder.offsetHeight;
  }
  placeholder.style.top = `${headerOffsetTop}px`;
  placeholder.style.opacity = "1";

  // Divider / insertion bar directly under the blank header slot.
  const topStr = `${headerOffsetTop + HEADER_HEIGHT_PX}px`;
  let indicator = state.indicator;
  if (!indicator || !indicator.isConnected) {
    indicator = doc.createElement("div");
    indicator.className = INDICATOR_CLASS;
    indicator.style.top = topStr;
    indicator.style.setProperty("--vt-indicator-scale", "0");
    container.appendChild(indicator);
    state.indicator = indicator;
    void indicator.offsetHeight;
  }
  indicator.style.top = topStr;
  indicator.style.setProperty("--vt-indicator-scale", "1");
  indicator.style.opacity = "1";
}

/**
 * Client-space top-left position of the header landing slot for the currently
 * shown gap (before any drop re-render). Returns null when no gap is active.
 */
export function getCategoryGapLandingRect(
  doc: Document,
  sourceLeft: number,
): { left: number; top: number } | null {
  const state = (doc as any)[STATE_KEY] as CategoryGapPreviewState | undefined;
  if (!state || !state.active || !state.container?.isConnected) return null;
  const cr = state.container.getBoundingClientRect();
  return {
    left: sourceLeft,
    top: cr.top + (state.container.clientTop || 0) + state.headerOffsetTop,
  };
}

/**
 * Clear the gap preview. With animate=true the shifted wrappers slide back
 * via their transform transition and the bar fades out; otherwise everything
 * is removed instantly.
 */
export function clearCategoryGapPreview(doc: Document, animate = true): void {
  const state = (doc as any)[STATE_KEY] as CategoryGapPreviewState | undefined;
  if (!state) return;
  for (const el of state.shifted) {
    removeShift(el);
  }
  state.shifted.clear();
  state.gapBefore = null;
  state.active = false;

  const placeholder = state.emptyPlaceholder;
  state.emptyPlaceholder = null;
  if (placeholder) {
    if (!animate) {
      placeholder.remove();
    } else {
      placeholder.style.opacity = "0";
      doc.defaultView?.setTimeout(() => placeholder.remove(), INDICATOR_FADE_MS);
    }
  }

  cancelIndicatorTimeout(doc, state);
  const indicator = state.indicator;
  if (!indicator) return;
  if (!animate) {
    indicator.remove();
    state.indicator = null;
    return;
  }
  indicator.style.opacity = "0";
  indicator.style.setProperty("--vt-indicator-scale", "0");
  const win = doc.defaultView;
  state.indicatorTimeout = win?.setTimeout(() => {
    state.indicatorTimeout = undefined;
    indicator.remove();
    if (state.indicator === indicator) state.indicator = null;
  }, INDICATOR_FADE_MS);
}

export function destroyCategoryGapPreview(doc: Document): void {
  clearCategoryGapPreview(doc, false);
  delete (doc as any)[STATE_KEY];
}

/**
 * Drop the state WITHOUT touching any visuals. Used by the release handoff:
 * on drop the gap stays visible in the old DOM (siblings' shifted positions
 * match the fresh DOM's natural positions), the re-render destroys it, and
 * the release spawns a fade-out bar in the fresh DOM.
 */
export function resetCategoryGapPreview(doc: Document): void {
  const state = (doc as any)[STATE_KEY] as CategoryGapPreviewState | undefined;
  if (!state) return;
  cancelIndicatorTimeout(doc, state);
  state.shifted.clear();
  state.gapBefore = null;
  state.active = false;
  state.indicator = null;
}

/**
 * The insertBeforeCategoryId matching the currently shown gap, so the drop
 * lands exactly where the green bar is:
 * - a category id  -> insert before that category,
 * - null           -> gap sits after the last category (append to end),
 * - undefined      -> no gap is currently shown.
 */
export function getCategoryGapInsertBefore(
  doc: Document,
): string | null | undefined {
  const state = (doc as any)[STATE_KEY] as CategoryGapPreviewState | undefined;
  if (!state || !state.active) return undefined;
  const el = state.gapBefore;
  if (!el) return null;
  if (el.classList.contains("vertical-tabs-category")) {
    return (el as HTMLElement).dataset.categoryId || null;
  }
  // Gap before the drop-zone / a separator: right after the last category.
  return null;
}

/**
 * Spawn the green bar at `layoutTopPx` (container layout coordinates) at full
 * opacity and fade it out. Used by the release animation so the bar dissolves
 * exactly where the moved category fades in.
 */
export function spawnGapIndicatorFadeOut(
  doc: Document,
  container: Element,
  layoutTopPx: number,
): void {
  const state = getState(doc);
  cancelIndicatorTimeout(doc, state);
  let indicator = state.indicator;
  if (!indicator || !indicator.isConnected) {
    indicator = doc.createElement("div");
    indicator.className = INDICATOR_CLASS;
    container.appendChild(indicator);
    state.indicator = indicator;
  }
  indicator.style.top = `${layoutTopPx + HEADER_HEIGHT_PX / 2}px`;
  indicator.style.setProperty("--vt-indicator-scale", "1");
  indicator.style.opacity = "1";
  // Commit the fully visible state, then fade out.
  void indicator.offsetHeight;
  indicator.style.opacity = "0";
  indicator.style.setProperty("--vt-indicator-scale", "0");
  const win = doc.defaultView;
  state.indicatorTimeout = win?.setTimeout(() => {
    state.indicatorTimeout = undefined;
    indicator.remove();
    if (state.indicator === indicator) state.indicator = null;
  }, INDICATOR_FADE_MS);
}
