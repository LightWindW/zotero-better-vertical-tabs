/**
 * Drag-and-drop preview: shift items below the drop indicator downward
 * to visually indicate where the dragged item will land.
 *
 * This module only manipulates visual DOM classes/styles. It does not
 * mutate persisted data; the real reorder happens on `drop`.
 */

import { applyCategoryPreview, clearCategoryPreview } from "./categoryPreview";
import {
  getPlaceholderHeight,
  invalidateRowHeightCache,
} from "./dragRowMetrics";
import { clearRipple, RIPPLE_STAGGER_MS } from "./dragRipple";
import { getContainerVisibleItems } from "./dropContainerUtils";
import {
  clearAllItemDropIndicators,
  setEmptyDropZoneIndicator,
  setItemDropIndicator,
  setTopGapIndicator,
} from "./dropZoneIndicator";

const SHIFT_CLASS = "vt-drop-preview-shift";
/** Applied while a row slides back into the collapsing preview gap. */
const UNSHIFT_EASE_CLASS = "vt-preview-unshift-ease";
const UNSHIFT_TIMER_KEY = "__vtPreviewUnshiftTimer";
const UNSHIFT_EASE_MS = 250;
const PREVIEW_STATE_KEY = "__vtDropPreviewState";
const ROW_ANCHOR_KEY = "__vtDropPreviewRowAnchor";
const GAP_ANCHOR_KEY = "__vtDropPreviewGapAnchor";

interface PreviewState {
  shifted: Set<HTMLElement>;
  shiftHeight: number;
}

function getState(doc: Document): PreviewState {
  const existing = (doc as any)[PREVIEW_STATE_KEY] as PreviewState | undefined;
  if (existing) return existing;
  const state: PreviewState = { shifted: new Set(), shiftHeight: 0 };
  (doc as any)[PREVIEW_STATE_KEY] = state;
  return state;
}

// ── Dragover early-exit anchors ──
//
// dragover events fire continuously while the cursor moves, but the preview
// outcome only changes when the cursor crosses a row boundary (row anchor)
// or the computed gap index changes (gap anchor). The handlers record the
// last applied anchor and skip the whole recompute — querySelectorAll scans,
// layout reads and class writes — while it is unchanged. Anchors hold
// element references, so a mid-drag re-render (which destroys the rows)
// invalidates them automatically. Both anchors are cleared by
// clearItemShiftPreview, which every clear/drop/dragend path goes through.

interface RowAnchor {
  row: Element;
  before: boolean;
}

interface GapAnchor {
  container: Element;
  index: number;
}

/** True when the row-level preview for exactly this (row, before) is applied. */
export function isSameRowPreviewAnchor(
  doc: Document,
  row: Element,
  before: boolean,
): boolean {
  const anchor = (doc as any)[ROW_ANCHOR_KEY] as RowAnchor | undefined;
  return !!anchor && anchor.row === row && anchor.before === before;
}

export function setRowPreviewAnchor(
  doc: Document,
  row: Element,
  before: boolean,
): void {
  const anchor: RowAnchor = { row, before };
  (doc as any)[ROW_ANCHOR_KEY] = anchor;
  // The two anchor kinds are one logical "last applied position" cursor:
  // applying one kind must invalidate the other, or switching row→gap→row
  // would skip the re-apply on the way back (stale anchor, missing preview).
  delete (doc as any)[GAP_ANCHOR_KEY];
}

/** True when the gap preview for exactly this (container, index) is applied. */
export function isSameGapPreviewAnchor(
  doc: Document,
  container: Element,
  index: number,
): boolean {
  const anchor = (doc as any)[GAP_ANCHOR_KEY] as GapAnchor | undefined;
  return !!anchor && anchor.container === container && anchor.index === index;
}

export function setGapPreviewAnchor(
  doc: Document,
  container: Element,
  index: number,
): void {
  const anchor: GapAnchor = { container, index };
  (doc as any)[GAP_ANCHOR_KEY] = anchor;
  // See setRowPreviewAnchor — the anchor kinds are mutually exclusive.
  delete (doc as any)[ROW_ANCHOR_KEY];
}

function clearPreviewAnchors(doc: Document): void {
  delete (doc as any)[ROW_ANCHOR_KEY];
  delete (doc as any)[GAP_ANCHOR_KEY];
}

function getItemRows(container: Element): HTMLElement[] {
  return Array.from(
    container.querySelectorAll(":scope > .vertical-tabs-item"),
  ) as HTMLElement[];
}

function itemSelectorFor(tabId: string): string {
  return `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`;
}

function cancelUnshiftEase(el: HTMLElement): void {
  const prevTimer = (el as any)[UNSHIFT_TIMER_KEY];
  if (prevTimer !== undefined) {
    const win = el.ownerDocument?.defaultView || (globalThis as any);
    win?.clearTimeout?.(prevTimer);
    delete (el as any)[UNSHIFT_TIMER_KEY];
  }
  el.classList.remove(UNSHIFT_EASE_CLASS);
}

function applyShift(el: HTMLElement, height: number, delayMs = 0): void {
  cancelUnshiftEase(el);
  el.style.setProperty("--vt-drop-shift-y", `${height}px`);
  // Only the animation delay staggers (ripple cadence); the resting offset
  // stays exactly `height` so the reserved blank keeps its exact size.
  el.style.setProperty("--vt-ripple-delay", `${delayMs}ms`);
  el.classList.add(SHIFT_CLASS);
}

function removeShift(el: HTMLElement): void {
  // Keep a transform transition on the return leg so removing SHIFT_CLASS
  // never drops `transition` mid-flight; use plain ease-out (no spring
  // overshoot) in lockstep with the category height release.
  cancelUnshiftEase(el);
  if (el.classList.contains(SHIFT_CLASS)) {
    el.classList.add(UNSHIFT_EASE_CLASS);
  }
  el.classList.remove(SHIFT_CLASS);
  el.style.removeProperty("--vt-drop-shift-y");
  clearRipple(el);
  if (el.classList.contains(UNSHIFT_EASE_CLASS)) {
    const win = el.ownerDocument?.defaultView || (globalThis as any);
    if (win?.setTimeout) {
      (el as any)[UNSHIFT_TIMER_KEY] = win.setTimeout(() => {
        delete (el as any)[UNSHIFT_TIMER_KEY];
        el.classList.remove(UNSHIFT_EASE_CLASS);
      }, UNSHIFT_EASE_MS + 30);
    } else {
      el.classList.remove(UNSHIFT_EASE_CLASS);
    }
  }
}

export interface ItemDropPreviewTarget {
  type: "item";
  container: Element;
  targetRow: Element;
  before: boolean;
  draggedTabId: string;
}

export interface CategoryDropPreviewTarget {
  type: "category";
  categoryWrapper: Element;
  draggedTabId: string;
}

export interface DropZoneEmptyPreviewTarget {
  type: "drop-zone-empty";
  dropZone: Element;
  draggedTabId: string;
}

export type DropPreviewTarget =
  | ItemDropPreviewTarget
  | CategoryDropPreviewTarget
  | DropZoneEmptyPreviewTarget;

function computeDesiredShifted(
  doc: Document,
  target: DropPreviewTarget,
  excludeTabIds?: ReadonlySet<string>,
): {
  elements: HTMLElement[];
  height: number;
} {
  if (target.type === "drop-zone-empty") {
    return { elements: [], height: 0 };
  }

  let container: Element;
  let startRow: Element | null = null;

  if (target.type === "category") {
    container =
      target.categoryWrapper.querySelector(":scope > .vertical-tabs-items") ||
      target.categoryWrapper;
    startRow = container.querySelector(":scope > .vertical-tabs-item");
  } else {
    container = target.container;
    startRow = target.before
      ? target.targetRow
      : target.targetRow.nextElementSibling;

    // Baseline rule: dropping after the last item shifts NO rows; the blank
    // below the last row is opened by the container height preview instead.
    if (
      !target.before &&
      !startRow &&
      (container.classList.contains("vertical-tabs-drop-zone") ||
        container.classList.contains("vertical-tabs-items"))
    ) {
      return { elements: [], height: getPlaceholderHeight(doc, container) };
    }
  }

  const rows = getItemRows(container);
  const startIndex = startRow ? rows.indexOf(startRow as HTMLElement) : -1;
  const candidateRows =
    startIndex >= 0 ? rows.slice(startIndex) : rows.length > 0 ? rows : [];

  // Multi-tab drag: exclude every dragged row from the shift set; single
  // drag keeps the original draggedTabId exclusion. Rows ABOVE the gap are
  // never in this set, so they stay completely stationary.
  const sourceSelector = itemSelectorFor(target.draggedTabId);
  const elements = candidateRows.filter((el) => {
    if (excludeTabIds) {
      const id = el.dataset.tabId || "";
      if (excludeTabIds.has(id)) return false;
    }
    return !el.matches(sourceSelector);
  });

  // The gap is always ONE row tall, regardless of how many tabs are dragged:
  // the dragged row's real height + one collapsed inter-row margin is exactly
  // what the container grows by on drop (a row with "show extra" is taller).
  return { elements, height: getPlaceholderHeight(doc, container) };
}

export function applyDropPreview(
  doc: Document,
  target: DropPreviewTarget,
  excludeTabIds?: ReadonlySet<string>,
): number {
  const state = getState(doc);
  const { elements: desired, height } = computeDesiredShifted(
    doc,
    target,
    excludeTabIds,
  );
  const desiredSet = new Set(desired);

  // Remove shift/ripple from elements that are no longer in the desired set.
  for (const el of state.shifted) {
    if (!desiredSet.has(el)) {
      removeShift(el);
    }
  }

  // Only rows below the gap shift, each by the exact baseline placeholder
  // height. Ripple survives purely as a per-row start delay (0ms, 24ms, …).
  const heightChanged = state.shiftHeight !== height;
  desired.forEach((el, index) => {
    if (!heightChanged && state.shifted.has(el)) return;
    applyShift(el, height, index * RIPPLE_STAGGER_MS);
  });

  state.shifted = desiredSet;
  state.shiftHeight = height;
  return height;
}

export function clearDropPreview(doc: Document, animate = false): void {
  clearCategoryPreview(doc, animate);
  clearItemShiftPreview(doc);
}

export function clearItemShiftPreview(doc: Document): void {
  clearPreviewAnchors(doc);
  const state = (doc as any)[PREVIEW_STATE_KEY] as PreviewState | undefined;
  if (!state) return;
  for (const el of state.shifted) {
    removeShift(el);
  }
  state.shifted.clear();
  state.shiftHeight = 0;
}

export function destroyPreviewState(doc: Document): void {
  clearDropPreview(doc);
  delete (doc as any)[PREVIEW_STATE_KEY];
}

// ── Origin-slot initial preview (dragstart, zero-displacement start) ──

export type SourceOriginIndicatorKind =
  | "empty"
  | "top-gap"
  | "above-anchor"
  | "last-after";

/**
 * Which baseline indicator represents the source's own slot given the visible
 * rows around the source proxy. Matches applyItemRowPreview's before=true rules.
 */
export function resolveSourceOriginIndicatorKind(
  visibleCount: number,
  rowIndexOfNextVisible: number,
): SourceOriginIndicatorKind {
  if (visibleCount <= 0) return "empty";
  if (rowIndexOfNextVisible < 0) return "last-after";
  return rowIndexOfNextVisible === 0 ? "top-gap" : "above-anchor";
}

/**
 * Apply the baseline one-row gap preview AT THE SOURCE'S ORIGINAL SLOT
 * synchronously inside dragstart, after the collapsed proxy was inserted.
 *
 * Why this eliminates the "collapse then regenerate" flicker:
 * - Without it, the browser paints frames with the source collapsed to 0 and
 *   rows below already shifted up by one row; the first dragover tens of ms
 *   later then slides them back down with the gap preview.
 * - Here the gap's shifted rows are committed at `translateY(placeholderHeight)`
 *   with `transition: none` + one forced reflow BEFORE the first post-dragstart
 *   paint, and the container's preview height is pinned to its target height
 *   without a height transition. Rows below therefore keep their exact pre-drag
 *   screen coordinates on frame 1; once the pointer moves to another slot, the
 *   restored spring transition animates the gap move smoothly from here.
 *
 * Baseline metric/preview/indicator formulas are reused untouched.
 */
export function applyInitialSourceSlotPreview(
  doc: Document,
  container: HTMLElement,
  sourceProxy: HTMLElement | null,
  draggedTabId: string,
  excludeTabIds?: ReadonlySet<string>,
): number {
  invalidateRowHeightCache();

  const previewHost = (
    container.classList.contains("vertical-tabs-category")
      ? container
      : container.closest(".vertical-tabs-category") ||
        (container.classList.contains("vertical-tabs-drop-zone")
          ? container
          : container.closest(".vertical-tabs-drop-zone"))
  ) as HTMLElement | null;
  if (previewHost) {
    applyCategoryPreview(doc, previewHost, { immediate: true });
  }

  clearAllItemDropIndicators(doc);
  const visibleItems = getContainerVisibleItems(container);

  let nextVisible: HTMLElement | null = null;
  if (visibleItems.length > 0) {
    if (sourceProxy && sourceProxy.parentNode === container) {
      let sib: Element | null = sourceProxy.nextElementSibling;
      while (sib && !nextVisible) {
        if (
          (sib as HTMLElement).classList?.contains("vertical-tabs-item") &&
          visibleItems.includes(sib as HTMLElement)
        ) {
          nextVisible = sib as HTMLElement;
        }
        sib = sib.nextElementSibling;
      }
    } else {
      nextVisible = visibleItems[0];
    }
  }

  const rowIndex = nextVisible ? visibleItems.indexOf(nextVisible) : -1;
  const indicatorKind = resolveSourceOriginIndicatorKind(
    visibleItems.length,
    rowIndex,
  );

  // Freeze transitions on all rows while the origin-slot transform is committed
  // so none of them interpolate from translateY(0) on the first painted frame.
  const rowsToFreeze = Array.from(
    container.querySelectorAll(":scope > .vertical-tabs-item"),
  ) as HTMLElement[];
  const savedTransitions = rowsToFreeze.map((row) => ({
    row,
    value: row.style.getPropertyValue("transition"),
    priority: row.style.getPropertyPriority("transition"),
  }));
  for (const row of rowsToFreeze) {
    row.style.setProperty("transition", "none", "important");
  }

  let shiftHeight = 0;
  if (indicatorKind === "empty") {
    shiftHeight = getPlaceholderHeight(doc, container);
    clearItemShiftPreview(doc);
  } else if (indicatorKind === "last-after") {
    shiftHeight = applyDropPreview(
      doc,
      {
        type: "item",
        container,
        targetRow: visibleItems[visibleItems.length - 1],
        before: false,
        draggedTabId,
      },
      excludeTabIds,
    );
  } else {
    shiftHeight = applyDropPreview(
      doc,
      {
        type: "item",
        container,
        targetRow: nextVisible!,
        before: true,
        draggedTabId,
      },
      excludeTabIds,
    );
  }

  void container.offsetHeight;
  for (const saved of savedTransitions) {
    if (saved.value) {
      saved.row.style.setProperty("transition", saved.value, saved.priority);
    } else {
      saved.row.style.removeProperty("transition");
    }
  }

  if (indicatorKind === "empty") {
    if (container.classList.contains("vertical-tabs-drop-zone")) {
      setEmptyDropZoneIndicator(container, shiftHeight);
    } else {
      setTopGapIndicator(container, shiftHeight);
    }
    setGapPreviewAnchor(doc, container, 0);
  } else if (indicatorKind === "top-gap") {
    setTopGapIndicator(container, shiftHeight);
    setRowPreviewAnchor(doc, nextVisible!, true);
  } else if (indicatorKind === "above-anchor") {
    setItemDropIndicator(visibleItems[rowIndex - 1], false, shiftHeight);
    setRowPreviewAnchor(doc, nextVisible!, true);
  } else {
    setItemDropIndicator(
      visibleItems[visibleItems.length - 1],
      false,
      shiftHeight,
    );
    setGapPreviewAnchor(doc, container, visibleItems.length);
  }

  return shiftHeight;
}
