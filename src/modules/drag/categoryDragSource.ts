/**
 * Category reorder drag: source-side slot state.
 *
 * When the user starts dragging a category header, the header node itself
 * becomes the floating card (floatDragCard.ts) and the source wrapper stays
 * in its original DOM position with a fixed ZERO flow footprint (height 0,
 * margins 0, invisible, transitions off). Unlike normal tabs — which close a
 * collapsed proxy in flow — the category gap preview reserves space purely
 * via transforms (`applyCategoryGapPreview`), so a constant 0px flow
 * footprint makes layout `offsetTop`s exact and stable for the whole drag.
 *
 * The origin gap is opened IMMEDIATELY and synchronously on dragstart (no
 * waiting for rAF, no collapse/fade-out animation): the original position
 * keeps a header-sized blank placeholder + insertion line from the very first
 * painted frame, exactly like normal item drags.
 *
 * Wrapper geometry/styles are restored on release by floatDragCard.ts's
 * landing/cancel handoff (`normalizeSourceCategoryWrapper`). Persisted
 * collapsed state is never modified during the drag.
 */

import { cancelCategoryCollapseAnimation } from "../render/categoryCollapse";
import { applyCategoryGapPreview } from "./categoryGapPreview";

const STATE_KEY = "__vtCategoryDragSourceState";
/** Expanded category drag start: items-skirt fold + below-rows glide duration. */
export const CATEGORY_ITEMS_FOLD_MS = 480;
/** Class/rule pairing for the slow ease-out upward glide below the source. */
const SOURCE_FOLD_GLIDE_CLASS = "vt-source-fold-glide";
const SOURCE_FOLD_EXTRA_VAR = "--vt-source-fold-extra";
const INDICATOR_CLASS = "vertical-tabs-category-gap-indicator";
const SHIFT_VAR = "--vt-drop-shift-y";

/**
 * Flow height removed from the source wrapper when an expanded category's
 * items are lifted into the floating skirt (`headerH + itemsH + margins`),
 * recorded by floatDragCard.ts just before `startCategoryDragSource` runs so
 * below-source rows can be compensated at their exact pre-drag screen
 * positions on frame 1 and glided up over CATEGORY_ITEMS_FOLD_MS.
 */
let pendingRemovedFlowPx: number | null = null;

export function noteExpandedCategoryDragFlow(removedOuterFlowPx: number): void {
  pendingRemovedFlowPx = removedOuterFlowPx;
}

function consumePendingRemovedFlow(): number | null {
  const v = pendingRemovedFlowPx;
  pendingRemovedFlowPx = null;
  return v;
}

/**
 * Remove the fold-glide class/var without any visual jump on the release
 * frame: each glide child's current interpolated transform Y is carried into
 * `--vt-drop-shift-y` (stylesheet-driven, no inline `transform` left behind)
 * so downstream `finishFloatDrag` FLIP measurements read the exact on-screen
 * positions and clean up the classes/vars themselves.
 */
function clearSourceFoldGlide(wrapper: HTMLElement): void {
  const container = wrapper.parentElement as HTMLElement | null;
  if (!container || !container.children) return;
  const win = wrapper.ownerDocument?.defaultView;
  for (const child of Array.from(container.children)) {
    const el = child as HTMLElement;
    if (!el.classList || !el.classList.contains(SOURCE_FOLD_GLIDE_CLASS)) {
      continue;
    }
    let ty = 0;
    if (win?.getComputedStyle) {
      const tf = win.getComputedStyle(el)?.transform;
      if (tf && tf !== "none" && tf.startsWith("matrix")) {
        const parts = tf.slice(tf.indexOf("(") + 1, -1).split(",");
        const parsed = parseFloat(parts[5] ?? "");
        if (Number.isFinite(parsed)) ty = parsed;
      }
    }
    el.classList.remove(SOURCE_FOLD_GLIDE_CLASS);
    if (Math.abs(ty) > 0.05) {
      el.style.setProperty(SHIFT_VAR, `${ty}px`);
      el.classList.add("vt-drop-preview-shift");
    } else {
      el.style.removeProperty(SHIFT_VAR);
      el.classList.remove("vt-drop-preview-shift");
    }
  }
  container.style.removeProperty(SOURCE_FOLD_EXTRA_VAR);
}

type SourcePhase = "source-slot" | "restoring";

interface CategoryDragSourceState {
  categoryId: string;
  wasCollapsed: boolean;
  wrapper: HTMLElement;
  phase: SourcePhase;
  timeouts: number[];
  rafId: number | null;
  dropped: boolean;
}

export interface CategoryDragSourceInfo {
  categoryId: string;
  wasCollapsed: boolean;
}

function peekState(doc: Document): CategoryDragSourceState | undefined {
  return (doc as any)[STATE_KEY] as CategoryDragSourceState | undefined;
}

function clearStateTimeouts(
  doc: Document,
  state: CategoryDragSourceState,
): void {
  const win = doc.defaultView;
  for (const t of state.timeouts) {
    win?.clearTimeout(t);
  }
  state.timeouts = [];
}

function cancelStateRaf(doc: Document, state: CategoryDragSourceState): void {
  if (state.rafId === null) return;
  doc.defaultView?.cancelAnimationFrame(state.rafId);
  state.rafId = null;
}

export function startCategoryDragSource(
  doc: Document,
  wrapper: HTMLElement,
  categoryId: string,
): void {
  // Defensive: terminate any previous source sequence.
  const prev = peekState(doc);
  if (prev) {
    cancelStateRaf(doc, prev);
    clearStateTimeouts(doc, prev);
    clearSourceFoldGlide(prev.wrapper);
    delete (doc as any)[STATE_KEY];
  }

  const removedFlowPx = consumePendingRemovedFlow();
  const wasCollapsed = wrapper.classList.contains("collapsed");
  const state: CategoryDragSourceState = {
    categoryId,
    wasCollapsed,
    wrapper,
    phase: "source-slot",
    timeouts: [],
    rafId: null,
    dropped: false,
  };
  (doc as any)[STATE_KEY] = state;

  // Synchronously collapse the source wrapper to a 0-height, 0-margin box in
  // its ORIGINAL DOM position. Because its own height/margins never changed its
  // border-box top (`offsetTop`), the origin gap positioned relative to this
  // wrapper sits at the exact pre-drag coordinates on frame 1.
  cancelCategoryCollapseAnimation(wrapper, { reset: true });
  wrapper.classList.add("collapsed", "vt-catdrag-source");
  wrapper.style.setProperty("transition", "none", "important");
  wrapper.style.setProperty("height", "0px", "important");
  wrapper.style.setProperty("min-height", "0px", "important");
  wrapper.style.setProperty("margin-top", "0px", "important");
  wrapper.style.setProperty("margin-bottom", "0px", "important");
  wrapper.style.setProperty("opacity", "0", "important");
  wrapper.style.setProperty("overflow", "hidden", "important");
  wrapper.style.setProperty("pointer-events", "none", "important");
  const items = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (items) {
    items.style.removeProperty("height");
    items.style.removeProperty("opacity");
  }

  // Immediately reserve the blank placeholder + insertion line at the origin
  // with all shift transitions frozen (same frame-1 guarantee as item drags).
  applyCategoryGapPreview(doc, wrapper, "before", { immediate: true });

  // Expanded source: its items area was lifted into the floating skirt, so
  // every row below the source just lost `removedFlowPx` of layout height.
  // Compensate them by `--vt-source-fold-extra` so frame 1 keeps them at their
  // exact pre-drag screen positions (no jump behind the skirt), then release
  // the extra to 0 with a 480ms ease-out transition so they glide up in
  // lockstep with the folding skirt's bottom edge into the origin gap.
  const container = wrapper.parentElement as HTMLElement | null;
  if (!wasCollapsed && removedFlowPx !== null && container) {
    const pitchPx = parseFloat(wrapper.style.getPropertyValue(SHIFT_VAR)) || 38;
    const extra0 = removedFlowPx - pitchPx;
    if (extra0 > 2) {
      const glideEls: HTMLElement[] = [];
      let seenWrapper = false;
      for (const child of Array.from(container.children)) {
        const el = child as HTMLElement;
        if (el === wrapper) {
          seenWrapper = true;
          continue;
        }
        if (
          !seenWrapper ||
          !el.classList ||
          el.classList.contains(INDICATOR_CLASS)
        ) {
          continue;
        }
        glideEls.push(el);
      }

      const savedTransitions = glideEls.map((el) => ({
        el,
        value: el.style.getPropertyValue("transition"),
        priority: el.style.getPropertyPriority("transition"),
      }));
      for (const s of savedTransitions) {
        s.el.classList.add(SOURCE_FOLD_GLIDE_CLASS);
        s.el.style.setProperty("transition", "none", "important");
      }
      container.style.setProperty(SOURCE_FOLD_EXTRA_VAR, `${extra0}px`);
      void container.offsetHeight;

      for (const s of savedTransitions) {
        if (s.value) s.el.style.setProperty("transition", s.value, s.priority);
        else s.el.style.removeProperty("transition");
      }
      // Commit the restored 480ms ease-out transition BEFORE changing the var
      // so the browser starts interpolating from the committed frame-1 state.
      void container.offsetHeight;
      container.style.setProperty(SOURCE_FOLD_EXTRA_VAR, "0px");
    }
  }
}

/** The drop handler marks a successful drop so dragend does not restore. */
export function markCategoryDragDropped(doc: Document): void {
  const state = peekState(doc);
  if (state) state.dropped = true;
}

/** Whether the current source drag already landed a successful drop. */
export function isCategoryDragDropped(doc: Document): boolean {
  return peekState(doc)?.dropped ?? false;
}

/** Info for the drop handler to build the release animation mark. */
export function getCategoryDragSource(
  doc: Document,
): CategoryDragSourceInfo | null {
  const state = peekState(doc);
  if (!state) return null;
  return { categoryId: state.categoryId, wasCollapsed: state.wasCollapsed };
}

/**
 * Legacy non-float restore (unused by the float-card path, which calls
 * endCategoryDragSourceStateOnly and restores wrapper geometry itself).
 */
export function endCategoryDragSource(doc: Document): void {
  const state = peekState(doc);
  if (!state) return;
  delete (doc as any)[STATE_KEY];
  clearStateTimeouts(doc, state);
  cancelStateRaf(doc, state);
  if (state.dropped) return;

  const { wrapper } = state;
  clearSourceFoldGlide(wrapper);
  if (!wrapper.isConnected) return;
  state.phase = "restoring";
  cancelCategoryCollapseAnimation(wrapper, { reset: true });
  wrapper.classList.remove("vt-catdrag-source");
  wrapper.classList.toggle("collapsed", state.wasCollapsed);
  wrapper.style.removeProperty("transition");
  wrapper.style.removeProperty("height");
  wrapper.style.removeProperty("min-height");
  wrapper.style.removeProperty("margin-top");
  wrapper.style.removeProperty("margin-bottom");
  wrapper.style.removeProperty("opacity");
  wrapper.style.removeProperty("overflow");
  wrapper.style.removeProperty("pointer-events");
}

/**
 * Clear ONLY the drag-source state machine (timers, rAF, STATE_KEY) without
 * touching wrapper DOM styles. Used when the original category header itself
 * became the floating card (floatDragCard.ts owns returning it and restoring
 * the wrapper geometry). Also unlocks isDragRenderLocked for the drop render.
 */
export function endCategoryDragSourceStateOnly(doc: Document): void {
  const state = peekState(doc);
  if (!state) return;
  cancelStateRaf(doc, state);
  clearStateTimeouts(doc, state);
  clearSourceFoldGlide(state.wrapper);
  if ((doc as any)[STATE_KEY] === state) {
    delete (doc as any)[STATE_KEY];
  }
}

export function destroyCategoryDragSource(doc: Document): void {
  endCategoryDragSourceStateOnly(doc);
}
