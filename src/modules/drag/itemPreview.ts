/**
 * Shared item drag-preview / drop-finish implementation.
 *
 * Four files used to carry their own copy of the same preview pipeline (five
 * entry paths):
 * - internal row drag        (render/itemRow.ts)
 * - internal category list   (render/categoryView.ts, items container)
 * - internal category header (render/categoryView.ts, wrapper fallback)
 * - internal uncategorized   (render/uiRenderer.ts, drop-zone)
 * - external library drag    (drag/externalDropPreview.ts)
 *
 * The pipeline is: resolve the target row/gap → remember the early-exit anchor
 * (dragover fires continuously) → apply the container height preview → shift
 * the rows below with applyDropPreview → clear the previous green bar and
 * attach the new one. The drop finish is likewise shared: multi-select first
 * (dispatchMultiDrop), then reorder-item / assign-item, then the release marks
 * and the drop-render-pending gate.
 *
 * Only the entry-specific pre-checks stay at the call sites (isInternalVtDrag,
 * isNewCategoryZonePointer, drag-over class juggling, target resolution), so
 * every listener keeps its ORIGINAL dispatch order and timing. Where the four
 * copies ordered two layout-free calls differently (e.g. clearItemShiftPreview
 * before/after clearAllItemDropIndicators) the resulting DOM/class state is
 * identical; no event dispatch is reordered.
 *
 * NOTE: `markSmoothCollapseAfterDrop` / `setDropRenderPending` live in
 * render/itemRow.ts. They are injected through ItemDropOptions.hooks instead of
 * imported here, so drag/ never imports render/itemRow (which imports this
 * module) — no import cycle.
 */

import { dispatchVtEvent } from "../core/events";
import { getOpenedPDFs } from "../track/itemTracker";
import { markMultiTabRelease } from "../render/multiTabRelease";
import { applyCategoryPreview } from "./categoryPreview";
import { getPlaceholderHeight } from "./dragRowMetrics";
import {
  computeDropZoneInsertIndex,
  getContainerVisibleItems,
  setWrapperDragOver,
} from "./dropContainerUtils";
import {
  markDropOutlineFade,
  type DropOutlineFadeTarget,
} from "./dropOutlineFade";
import {
  applyDropPreview,
  clearItemShiftPreview,
  isSameGapPreviewAnchor,
  isSameRowPreviewAnchor,
  setGapPreviewAnchor,
  setRowPreviewAnchor,
} from "./dropPreview";
import {
  clearAllItemDropIndicators,
  setEmptyDropZoneIndicator,
  setItemDropIndicator,
  setTopGapIndicator,
} from "./dropZoneIndicator";
import { dispatchMultiDrop, getMultiDragTabIds } from "./multiDrag";

/** Entry-specific values shared by the three preview functions. */
export interface ItemPreviewOptions {
  /**
   * Tab id handed to applyDropPreview's dragged-row exclusion. Internal drags
   * pass the real dragged tab id; the external drag passes "" (no source row).
   */
  draggedTabId: string;
  /** Multi-select exclusion set (internal drags only; omitted for external). */
  excludeTabIds?: ReadonlySet<string>;
}

/**
 * Row branch: the cursor is over an item row — the gap opens before/after it
 * by the row's vertical midpoint.
 */
export function applyItemRowPreview(
  doc: Document,
  row: HTMLElement,
  event: DragEvent,
  options: ItemPreviewOptions,
): void {
  const container = (row.closest(".vertical-tabs-items") ||
    row.closest(".vertical-tabs-drop-zone")) as HTMLElement | null;
  if (!container) return;
  const rect = row.getBoundingClientRect();
  const before = event.clientY < rect.top + rect.height / 2;

  // Early-exit: the preview for exactly this (row, before) is already applied.
  if (isSameRowPreviewAnchor(doc, row, before)) return;
  setRowPreviewAnchor(doc, row, before);

  const wrapper = (row.closest(".vertical-tabs-category") ||
    row.closest(".vertical-tabs-drop-zone")) as HTMLElement | null;
  if (wrapper) {
    applyCategoryPreview(doc, wrapper);
    setWrapperDragOver(wrapper, doc);
  }

  const shiftHeight = applyDropPreview(
    doc,
    {
      type: "item",
      container,
      targetRow: row,
      before,
      draggedTabId: options.draggedTabId,
    },
    options.excludeTabIds,
  );

  // The green bar is attached to the element above the gap (or the container
  // top edge) so it stays put while items below animate downward.
  clearAllItemDropIndicators(doc);
  const visibleItems = getContainerVisibleItems(container);
  const rowIndex = visibleItems.indexOf(row);
  if (before) {
    if (rowIndex <= 0) {
      setTopGapIndicator(container, shiftHeight);
    } else {
      setItemDropIndicator(visibleItems[rowIndex - 1], false, shiftHeight);
    }
  } else {
    setItemDropIndicator(row, false, shiftHeight);
  }
}

export interface ItemGapPreviewOptions extends ItemPreviewOptions {
  /**
   * Indicator shown when the container has no layout rows: the uncategorized
   * drop-zone uses its own empty preview, a category list uses the top-gap bar.
   */
  emptyIndicator: "drop-zone" | "top-gap";
}

/**
 * Gap branch shared by the items container and the uncategorized drop-zone:
 * the cursor is between rows (or below the last one) with the container
 * itself as the event target.
 *
 * The caller applies the container preview / drag-over highlight BEFORE calling
 * this (that is the original order for both internal entries and the external
 * one), so the highlight never lags behind the gap preview.
 */
export function applyItemGapPreview(
  doc: Document,
  container: HTMLElement,
  event: DragEvent,
  options: ItemGapPreviewOptions,
): void {
  const visibleItems = getContainerVisibleItems(container);
  const insertIndex = computeDropZoneInsertIndex(container, event.clientY);
  // Early-exit: the preview for exactly this gap position is already applied.
  if (isSameGapPreviewAnchor(doc, container, insertIndex)) return;

  if (visibleItems.length === 0) {
    const placeholderHeight = getPlaceholderHeight(doc, container);
    clearItemShiftPreview(doc);
    clearAllItemDropIndicators(doc);
    if (options.emptyIndicator === "drop-zone") {
      setEmptyDropZoneIndicator(container, placeholderHeight);
    } else {
      setTopGapIndicator(container, placeholderHeight);
    }
  } else if (insertIndex >= visibleItems.length) {
    // Append-to-end: no item shift, bar centered below the last item.
    const lastItem = visibleItems[visibleItems.length - 1];
    const shiftHeight = getPlaceholderHeight(doc, container);
    clearItemShiftPreview(doc);
    clearAllItemDropIndicators(doc);
    setItemDropIndicator(lastItem, false, shiftHeight);
  } else {
    const targetRow = visibleItems[insertIndex];
    const shiftHeight = applyDropPreview(
      doc,
      {
        type: "item",
        container,
        targetRow,
        before: true,
        draggedTabId: options.draggedTabId,
      },
      options.excludeTabIds,
    );
    clearAllItemDropIndicators(doc);
    if (insertIndex === 0) {
      setTopGapIndicator(container, shiftHeight);
    } else {
      setItemDropIndicator(visibleItems[insertIndex - 1], false, shiftHeight);
    }
  }
  setGapPreviewAnchor(doc, container, insertIndex);
}

/**
 * Whole-category branch: category header / empty wrapper area — the gap opens
 * directly under the header (first position) and the container preview-expands
 * even a collapsed category.
 */
export function applyItemCategoryPreview(
  doc: Document,
  wrapper: HTMLElement,
  event: DragEvent,
  options: ItemPreviewOptions,
): void {
  setWrapperDragOver(wrapper, doc);
  // Early-exit: the whole-category preview only changes on enter/leave.
  if (isSameGapPreviewAnchor(doc, wrapper, 0)) return;
  setGapPreviewAnchor(doc, wrapper, 0);

  applyCategoryPreview(doc, wrapper);
  const shiftHeight = applyDropPreview(
    doc,
    {
      type: "category",
      categoryWrapper: wrapper,
      draggedTabId: options.draggedTabId,
    },
    options.excludeTabIds,
  );

  // Explicit first-gap bar, vertically centered in the blank that just opened
  // under the header (empty category: center in the virtual first slot).
  clearAllItemDropIndicators(doc);
  const itemsContainer = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (itemsContainer) {
    setTopGapIndicator(itemsContainer, shiftHeight);
  }
}

/** Single-tab drop insertion resolved by the caller. */
export type ItemDropSingle =
  | { kind: "reorder"; targetTabId: string | undefined; before: boolean }
  | { kind: "assign" };

/**
 * Drop-state helpers injected by the callers so this module has no dependency
 * on render/itemRow.ts (which imports this module).
 */
export interface ItemDropHooks {
  markSmoothCollapseAfterDrop: (doc: Document, wrapper: Element | null) => void;
  setDropRenderPending: (doc: Document, pending: boolean) => void;
}

export interface ItemDropOptions {
  /** Element that receives the reorder-item vt event. */
  eventTarget: EventTarget;
  /**
   * Element that receives the assign-item vt event; defaults to eventTarget.
   * The category items-container drop dispatches reorder on the container but
   * assign on the wrapper (original behavior).
   */
  assignEventTarget?: EventTarget;
  /** Real category id, or "__uncategorized__" for the drop-zone. */
  categoryId: string;
  /** Dragged tab id (dataTransfer text/plain payload, non-empty). */
  dragData: string;
  /** insertBeforeTabId for the multi-tab dispatch; undefined = append. */
  multiInsertBeforeTabId?: string;
  /** Single-tab dispatch; null = the resolved position is a no-op. */
  single: ItemDropSingle | null;
  /**
   * Wrapper handed to markSmoothCollapseAfterDrop; undefined = do not mark
   * (the uncategorized drop-zone path does not mark a smooth collapse).
   */
  smoothCollapseWrapper?: Element | null;
  /** Drop-outline fade target resolved by the caller. */
  outlineTarget: DropOutlineFadeTarget | null;
  hooks: ItemDropHooks;
}

/**
 * Shared drop finish: multi-select first, then single reorder/assign, then the
 * release fade-in marks, the dashed-outline fade target and the drop-render
 * pending gate. Callers keep their own pre-dispatch cleanup (drop indicator
 * removal, drag-over class removal) so the event order is unchanged.
 */
export function handleItemDrop(doc: Document, options: ItemDropOptions): void {
  const multiIds = getMultiDragTabIds(doc);
  if (multiIds?.length) {
    dispatchMultiDrop(doc, {
      categoryId: options.categoryId,
      insertBeforeTabId: options.multiInsertBeforeTabId,
      releaseTabIds: multiIds,
    });
    if (options.smoothCollapseWrapper !== undefined) {
      options.hooks.markSmoothCollapseAfterDrop(
        doc,
        options.smoothCollapseWrapper,
      );
    }
    options.hooks.setDropRenderPending(doc, true);
    return;
  }

  const single = options.single;
  if (!single) return;

  if (single.kind === "reorder") {
    dispatchVtEvent(options.eventTarget, "vertical-tabs:reorder-item", {
      categoryId: options.categoryId,
      tabId: options.dragData,
      targetTabId: single.targetTabId,
      before: single.before,
    });
  } else {
    const byTab = getOpenedPDFs(doc).find((p) => p.tabId === options.dragData);
    dispatchVtEvent(
      options.assignEventTarget ?? options.eventTarget,
      "vertical-tabs:assign-item",
      {
        itemId: byTab ? byTab.itemId : Number(options.dragData),
        tabId: byTab ? options.dragData : undefined,
        categoryId: options.categoryId,
      },
    );
  }

  // Single-tab drop: same release fade-in as the multi cascade (N=1).
  markMultiTabRelease(doc, [options.dragData]);
  if (options.smoothCollapseWrapper !== undefined) {
    options.hooks.markSmoothCollapseAfterDrop(
      doc,
      options.smoothCollapseWrapper,
    );
  }
  markDropOutlineFade(doc, options.outlineTarget);
  options.hooks.setDropRenderPending(doc, true);
}
