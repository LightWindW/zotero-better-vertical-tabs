/**
 * Category wrapper rendering (extracted from uiRenderer.ts in wave 5).
 *
 * Builds one `.vertical-tabs-category` wrapper: colored background, header with
 * chevron/name/count, the items container (filled with `createItemElement`
 * rows), all category-level drag listeners, and the category-reorder drop
 * dispatch. Rendering orchestration and event subscriptions stay in
 * uiRenderer.ts; the actual item drag-preview / drop-finish implementation is
 * shared via drag/itemPreview.ts.
 */

import type { Category } from "../track/dataStore";
import type { OpenedPDF } from "../track/itemTracker";
import { clearTabSelection, getSelectedTabCount } from "../drag/multiSelect";
import {
  endCategoryDragSource,
  getCategoryDragSource,
  isCategoryDragDropped,
  markCategoryDragDropped,
  startCategoryDragSource,
} from "../drag/categoryDragSource";
import { isInternalVtDrag, VT_DRAG_MIME_TYPE } from "../drag/dropTarget";
import {
  computeCategoryReorderInsertBefore,
  decideCategoryDropAction,
} from "../drag/categoryDropAction";
import {
  applyCategoryGapPreview,
  clearCategoryGapPreview,
  getCategoryGapInsertBefore,
} from "../drag/categoryGapPreview";
import { markCategoryRelease } from "../drag/categoryRelease";
import { applyCategoryPreview } from "../drag/categoryPreview";
import {
  computeDropZoneInsertIndex,
  getContainerVisibleItems,
  setWrapperDragOver,
} from "../drag/dropContainerUtils";
import { clearDropPreview, clearItemShiftPreview } from "../drag/dropPreview";
import { getDraggedTabId } from "../drag/itemDragState";
import {
  applyItemCategoryPreview,
  applyItemGapPreview,
  handleItemDrop,
} from "../drag/itemPreview";
import { isNewCategoryZonePointer } from "../drag/newCategoryDrop";
import { dropOutlineFadeTargetForElement } from "../drag/dropOutlineFade";
import { clearAllItemDropIndicators } from "../drag/dropZoneIndicator";
import { toggleCategoryCollapseAnimated } from "./categoryCollapse";
import { updateActiveCategoryHighlight } from "./categoryHighlight";
import { isDarkMode, lightToDark } from "./colorUtils";
import { dispatchVtEvent } from "../core/events";
import { createEl } from "./dom";
import {
  createItemElement,
  deferScheduledRenderWhileDragging,
  flushDeferredRender,
  getDragExcludeIds,
  isDropRenderPending,
  markSmoothCollapseAfterDrop,
  setDropRenderPending,
} from "./itemRow";
import type { RowRenderOptions } from "./itemRow";
import { arrowIcon, svgElement } from "../ui/iconSvgs";
import { getCategoriesContainer, SIDEBAR_ID } from "../sidebar/sidebar";

function getOrderedCategoryIds(doc: Document): string[] {
  const container = getCategoriesContainer(doc);
  if (!container) return [];
  return Array.from(
    container.querySelectorAll(":scope > .vertical-tabs-category"),
  )
    .map((el) => (el as HTMLElement).dataset.categoryId || "")
    .filter(Boolean);
}

/**
 * Dispatch a category reorder drop at the CURRENT gap position, so the moved
 * category lands exactly where the green bar is shown (not where the cursor
 * happens to be at the drop instant). `fallbackInsertBefore` is used only
 * when no gap state is available. Skips the three no-op cases (gap right
 * before itself / right after itself / at the end while already last),
 * returning false so dragend plays the cancel-restore animation instead.
 */
export function dispatchCategoryReorderAtGap(
  doc: Document,
  draggedCatId: string,
  fallbackInsertBefore: string | null,
): boolean {
  const gapInsertBefore = getCategoryGapInsertBefore(doc);
  const insertBeforeId =
    gapInsertBefore !== undefined ? gapInsertBefore : fallbackInsertBefore;

  const orderedIds = getOrderedCategoryIds(doc);
  const draggedIdx = orderedIds.indexOf(draggedCatId);
  const isNoOp =
    insertBeforeId === draggedCatId ||
    (insertBeforeId !== null &&
      draggedIdx >= 0 &&
      insertBeforeId === orderedIds[draggedIdx + 1]) ||
    (insertBeforeId === null &&
      draggedIdx >= 0 &&
      draggedIdx === orderedIds.length - 1);
  if (isNoOp) return false;

  const src = getCategoryDragSource(doc);
  markCategoryDragDropped(doc);
  if (src) {
    markCategoryRelease(doc, {
      categoryId: draggedCatId,
      wasCollapsed: src.wasCollapsed,
    });
  }
  dispatchVtEvent(doc, "vertical-tabs:reorder-categories", {
    categoryId: draggedCatId,
    insertBeforeCategoryId: insertBeforeId,
  });
  return true;
}

function computeCategoryReorderBoundary(wrapper: HTMLElement): number {
  const wrapperRect = wrapper.getBoundingClientRect();
  const header = wrapper.querySelector(
    ":scope > .vertical-tabs-category-header",
  ) as HTMLElement | null;
  if (!header) {
    return wrapperRect.top + wrapperRect.height / 2;
  }
  const headerRect = header.getBoundingClientRect();
  // The header itself counts as the "before" region. Split only the area
  // below the header (items / preview blank space) in half.
  return headerRect.bottom + (wrapperRect.bottom - headerRect.bottom) / 2;
}

export function createCategoryElement(
  doc: Document,
  category: Category,
  items: OpenedPDF[],
  collapsed: boolean,
  opts: RowRenderOptions,
): HTMLElement {
  const wrapper = createEl(doc, "div");
  wrapper.className = `vertical-tabs-category${collapsed ? " collapsed" : ""}`;
  wrapper.dataset.categoryId = category.id;
  // Color: #F2F2F2 is the "no color" default — skip it entirely
  const effectiveColor =
    category.color && category.color.toUpperCase() !== "#F2F2F2"
      ? category.color
      : undefined;
  const categoryColors = effectiveColor
    ? { light: effectiveColor, dark: lightToDark(effectiveColor) }
    : undefined;

  if (categoryColors) {
    wrapper.dataset.vtColorLight = categoryColors.light;
    wrapper.dataset.vtColorDark = categoryColors.dark;
    if (isDarkMode(doc)) {
      wrapper.style.background = categoryColors.dark;
    } else {
      wrapper.style.background = categoryColors.light;
    }
    wrapper.style.borderRadius = "4px";
  }

  const header = createEl(doc, "div");
  header.className = "vertical-tabs-category-header";
  header.draggable = true;

  // ── Category drag reorder ──
  header.addEventListener("dragstart", (e: DragEvent) => {
    const dt = e.dataTransfer;
    if (dt) {
      dt.setData("text/plain", `cat:${category.id}`);
      dt.setData(VT_DRAG_MIME_TYPE, "1");
      dt.effectAllowed = "move";
    }
    // Edge case: dragging a category header clears any tab selection (0.2s
    // fade) and proceeds with the normal category-reorder drag.
    if (getSelectedTabCount(doc) > 0) clearTabSelection(doc);
    // Smoothly collapse the source category (if expanded), then fade its
    // wrapper out so the original slot disappears. Persisted state is left
    // untouched; the pre-drag collapsed flag drives the release animation.
    startCategoryDragSource(doc, wrapper, category.id);
    // Freeze the row DOM while the category reorder drag is active (same
    // rationale as the item drag: a rebuild kills the drag previews).
    deferScheduledRenderWhileDragging(doc);
  });

  header.addEventListener("dragend", () => {
    // Cancel path (no successful drop): fade the source wrapper back in and
    // re-expand if needed, and slide the gap preview closed. Drop path: only
    // clears state; the gap stays put (its shifted geometry matches the
    // fresh DOM), the re-render destroys it, and the release animation takes
    // over with the bar handoff.
    const dropped = isCategoryDragDropped(doc);
    endCategoryDragSource(doc);
    if (!dropped) clearCategoryGapPreview(doc, true);
    flushDeferredRender(doc);
  });

  wrapper.addEventListener("dragover", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const dt = e.dataTransfer;
    if (!dt || !dt.types.includes("text/plain")) return;
    // Only handle category drags
    const data = dt.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    e.preventDefault();

    const boundaryY = computeCategoryReorderBoundary(wrapper);
    applyCategoryGapPreview(
      doc,
      wrapper,
      e.clientY < boundaryY ? "before" : "after",
    );
  });

  wrapper.addEventListener("drop", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    const data = dt.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    e.preventDefault();
    e.stopPropagation();
    // Do NOT clear the gap here: the shifted geometry of the old DOM matches
    // the fresh DOM exactly, so leaving it in place avoids a list flicker.
    // The release animation destroys it via the re-render and fades the bar.
    const boundaryY = computeCategoryReorderBoundary(wrapper);
    const fallback = computeCategoryReorderInsertBefore(
      e.clientY < boundaryY ? "before" : "after",
      category.id,
      getOrderedCategoryIds(doc),
    );
    dispatchCategoryReorderAtGap(doc, data.slice(4), fallback);
  });

  const chevron = createEl(doc, "span");
  chevron.className = "vertical-tabs-chevron";
  // DOMParser insertion (not innerHTML) — Zotero's sanitizer strips the svg
  // xmlns with a console warning / flattens it without.
  const chevronSvg = svgElement(doc, arrowIcon());
  if (chevronSvg) chevron.appendChild(chevronSvg);
  header.appendChild(chevron);

  const name = createEl(doc, "span");
  name.className = "vertical-tabs-category-name";
  name.textContent = category.name;
  header.appendChild(name);

  const count = createEl(doc, "span");
  count.className = "vertical-tabs-count";
  count.textContent = String(items.length);
  header.appendChild(count);

  header.addEventListener("click", () => {
    const collapsed = toggleCategoryCollapseAnimated(doc, wrapper);
    dispatchVtEvent(wrapper, "vertical-tabs:category-toggle-collapsed", {
      categoryId: category.id,
      collapsed,
    });
    // Sync the folded-category highlight without rebuilding DOM.
    updateActiveCategoryHighlight(doc);
  });

  header.addEventListener("contextmenu", (event: MouseEvent) => {
    event.preventDefault();
    dispatchVtEvent(header, "vertical-tabs:category-context", {
      categoryId: category.id,
      x: (event as MouseEvent).clientX,
      y: (event as MouseEvent).clientY,
    });
  });

  // Category hover card (name + tab count) — the card module decides whether
  // to show (only in the collapsed strip with auto-expand disabled).
  header.addEventListener("mouseenter", (event: MouseEvent) => {
    dispatchVtEvent(header, "vertical-tabs:category-hover", {
      categoryId: category.id,
      name: category.name,
      count: items.length,
      x: (event as MouseEvent).clientX,
      y: (event as MouseEvent).clientY,
    });
  });

  header.addEventListener("mouseleave", () => {
    dispatchVtEvent(header, "vertical-tabs:category-hover-end", {
      categoryId: category.id,
    });
  });

  wrapper.appendChild(header);

  const itemsContainer = createEl(doc, "div");
  itemsContainer.className = "vertical-tabs-items";
  for (const pdf of items) {
    itemsContainer.appendChild(
      createItemElement(doc, pdf, category.id, categoryColors, opts),
    );
  }

  // Handle gaps / empty space inside the item list. When the cursor is between
  // items (or below the last item inside the expanded container) the event
  // target is `.vertical-tabs-items`, not an item. We compute the insert index
  // and use the same local shift preview as item rows, so the preview does not
  // jump between item-level and category-level shifts.
  itemsContainer.addEventListener("dragover", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    // Directly over an item: let the item's own listener handle it.
    if ((e.target as Element).closest(".vertical-tabs-item")) return;
    e.preventDefault();
    // The top strip is claimed by the quick-create-category drop zone.
    if (isNewCategoryZonePointer(doc, e.clientY)) return;

    const draggedTabId = getDraggedTabId(doc);
    if (!draggedTabId) return;

    const exclude = getDragExcludeIds(doc);
    // Container preview + outline are applied BEFORE the gap anchor early-exit
    // (original order: the wrapper highlight must not lag behind the gap).
    applyCategoryPreview(doc, wrapper);
    setWrapperDragOver(wrapper, doc);
    applyItemGapPreview(doc, itemsContainer, e, {
      draggedTabId,
      excludeTabIds: exclude,
      emptyIndicator: "top-gap",
    });
  });

  // Drop counterpart of the dragover above. Without it, drops on the gaps
  // (including the top gap shown for the FIRST position) bubble to the
  // wrapper's onDrop and the tab lands at the category END instead of where
  // the indicator showed. The insert index is computed exactly like the
  // dragover preview so the drop result matches what the user saw.
  itemsContainer.addEventListener("drop", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const dragData = e.dataTransfer?.getData("text/plain");
    if (!dragData) return;
    // Category drags are handled by the wrapper's reorder-categories listener.
    if (dragData.startsWith("cat:")) return;
    e.preventDefault();
    e.stopPropagation();
    wrapper.classList.remove("drag-over");
    clearAllItemDropIndicators(doc);

    const visibleItems = getContainerVisibleItems(itemsContainer);
    const insertIndex = computeDropZoneInsertIndex(itemsContainer, e.clientY);
    const action = decideCategoryDropAction(
      insertIndex,
      visibleItems.map((el) => el.dataset.tabId || ""),
    );

    handleItemDrop(doc, {
      eventTarget: itemsContainer,
      assignEventTarget: wrapper,
      categoryId: category.id,
      dragData,
      multiInsertBeforeTabId:
        action.type === "insert-before" ? action.targetTabId : undefined,
      single:
        action.type === "insert-before"
          ? { kind: "reorder", targetTabId: action.targetTabId, before: true }
          : { kind: "assign" },
      smoothCollapseWrapper: wrapper,
      outlineTarget: dropOutlineFadeTargetForElement(wrapper),
      hooks: { markSmoothCollapseAfterDrop, setDropRenderPending },
    });
  });

  // Make the remaining category area (header / truly empty wrapper space) a
  // drop target. When the cursor is over an item or inside the items container,
  // the dedicated listeners above handle the preview.
  const onDragOver = (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    e.preventDefault();
    // The top strip is claimed by the quick-create-category drop zone.
    if (isNewCategoryZonePointer(doc, e.clientY)) return;

    // If the cursor is over an item or inside the items container, dedicated
    // listeners handle the local shift preview; do not fall back to
    // category-level preview here.
    const targetItem = (e.target as Element).closest(".vertical-tabs-item");
    if (targetItem) return;
    if (itemsContainer.contains(e.target as Node)) return;

    // Item drops only: category reorder drags get no dashed outline or
    // category preview (their indicator is the reorder gap).
    const dt = e.dataTransfer;
    const data = dt?.getData("text/plain");
    if (!data || data.startsWith("cat:")) return;

    applyItemCategoryPreview(doc, wrapper, e, {
      draggedTabId: getDraggedTabId(doc) || data,
      excludeTabIds: getDragExcludeIds(doc),
    });
  };
  const onDragLeave = (e: DragEvent) => {
    const related = e.relatedTarget as Node | null;
    // Only remove if we're actually leaving the wrapper.
    if (!wrapper.contains(related)) {
      wrapper.classList.remove("drag-over");
      clearItemShiftPreview(doc);
      clearAllItemDropIndicators(doc);
      // Only tear down category preview when we really leave the sidebar.
      // Moving from this category into another category/drop-zone inside the
      // sidebar should let applyCategoryPreview smoothly release the old
      // container, instead of clearing it instantly and causing a height jump.
      const sidebar = doc.getElementById(SIDEBAR_ID);
      if (!sidebar?.contains(related) && !isDropRenderPending(doc)) {
        clearDropPreview(doc);
      }
    }
  };
  const onDrop = (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    e.preventDefault();
    wrapper.classList.remove("drag-over");
    clearAllItemDropIndicators(doc);
    const dragData = e.dataTransfer?.getData("text/plain");
    if (!dragData) return;
    // Category drags are handled by the reorder-categories listener above.
    if (dragData.startsWith("cat:")) return;

    // Dropping on the header / wrapper area places the tab at the FIRST
    // position of the category, matching the shift-all-rows preview shown
    // during dragover. An empty category falls back to append (its only
    // position).
    const visibleItems = getContainerVisibleItems(itemsContainer);
    const action = decideCategoryDropAction(
      0,
      visibleItems.map((el) => el.dataset.tabId || ""),
    );

    handleItemDrop(doc, {
      eventTarget: wrapper,
      categoryId: category.id,
      dragData,
      multiInsertBeforeTabId:
        action.type === "insert-before" ? action.targetTabId : undefined,
      single:
        action.type === "insert-before"
          ? { kind: "reorder", targetTabId: action.targetTabId, before: true }
          : { kind: "assign" },
      smoothCollapseWrapper: wrapper,
      outlineTarget: dropOutlineFadeTargetForElement(wrapper),
      hooks: { markSmoothCollapseAfterDrop, setDropRenderPending },
    });
  };

  wrapper.addEventListener("dragover", onDragOver);
  wrapper.addEventListener("dragleave", onDragLeave);
  wrapper.addEventListener("drop", onDrop);

  wrapper.appendChild(itemsContainer);

  return wrapper;
}
