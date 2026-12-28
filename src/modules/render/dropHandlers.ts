/**
 * Drop-zone / category-container / sidebar drop handlers (extracted from
 * uiRenderer.ts in a later monolith-slimming wave).
 *
 * These are the listeners that make the "outside any category" areas accept
 * drops: the uncategorized drop-zone (empty state + list), the container area
 * below the last category (category reorder end gap), and the sidebar strip
 * above the first category ("before first" reorder position). The per-item and
 * per-category-wrapper listeners live in itemRow.ts / categoryView.ts; the
 * item-drop commit itself is shared through ../drag/itemPreview.
 */

import { getCategoriesContainer, SIDEBAR_ID } from "../sidebar/sidebar";
import { isLibrarySectionPointer } from "../sidebar/libraryTabsSection";
import { isInternalVtDrag } from "../drag/dropTarget";
import { decideCategoryDropAction } from "../drag/categoryDropAction";
import { clearDropPreview, clearItemShiftPreview } from "../drag/dropPreview";
import { applyCategoryPreview } from "../drag/categoryPreview";
import {
  computeDropZoneInsertIndex,
  getContainerVisibleItems,
} from "../drag/dropContainerUtils";
import { getDraggedTabId } from "../drag/itemDragState";
import { isNewCategoryZonePointer } from "../drag/newCategoryDrop";
import {
  applyItemGapPreview,
  handleItemDrop,
  type ItemDropSingle,
} from "../drag/itemPreview";
import { getMultiDragTabIds } from "../drag/multiDrag";
import {
  applyCategoryGapPreview,
  clearCategoryGapPreview,
} from "../drag/categoryGapPreview";
import { clearAllItemDropIndicators } from "../drag/dropZoneIndicator";
import { dispatchCategoryReorderAtGap } from "./categoryView";
import {
  getDragExcludeIds,
  isDropRenderPending,
  markSmoothCollapseAfterDrop,
  setDropRenderPending,
} from "./itemRow";

function getLastCategoryWrapper(container: HTMLElement): HTMLElement | null {
  const wrappers = container.querySelectorAll(
    ":scope > .vertical-tabs-category",
  );
  return wrappers.length
    ? (wrappers[wrappers.length - 1] as HTMLElement)
    : null;
}

function getFirstCategoryWrapper(doc: Document): HTMLElement | null {
  const container = getCategoriesContainer(doc);
  return (
    (container?.querySelector(
      ":scope > .vertical-tabs-category",
    ) as HTMLElement | null) ?? null
  );
}

/**
 * Container-level handlers for the "move to END" position of category
 * reorder drags: the area below the last category wrapper shows the gap
 * after it and accepts the drop (gaps between categories are handled by the
 * per-wrapper listeners). Attached once per container (it persists across
 * re-renders).
 *
 * Also binds SIDEBAR-level handlers (once): the area above the first
 * category (header / home button) is a valid "before first" position — no
 * forbidden cursor, the green bar sits at the very top.
 */
export function attachCategoryContainerDragEvents(
  doc: Document,
  container: HTMLElement,
): void {
  if (container.dataset.vtCatReorderBound) return;
  container.dataset.vtCatReorderBound = "1";

  container.addEventListener("dragover", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const data = e.dataTransfer?.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    const last = getLastCategoryWrapper(container);
    if (!last) return;
    // Always allow the drop over the container — the visual gap hits the
    // container directly (shifted elements' hit areas move with them), and
    // the rule is: wherever the green bar shows, dropping must work.
    e.preventDefault();
    // Below the last wrapper's (visual) bottom the target is the end gap;
    // everywhere else the per-wrapper handlers are in charge.
    if (e.clientY > last.getBoundingClientRect().bottom) {
      applyCategoryGapPreview(doc, last, "after");
    }
  });

  container.addEventListener("drop", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const data = e.dataTransfer?.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    const last = getLastCategoryWrapper(container);
    if (!last) return;
    e.preventDefault();
    // Gap intentionally left in place (see the wrapper's cat: drop).
    dispatchCategoryReorderAtGap(doc, data.slice(4), null);
  });

  container.addEventListener("dragleave", (e: DragEvent) => {
    // Moving into the header/home area keeps the drag alive — the
    // sidebar-level handler re-targets the gap to "before first" instead.
    const sidebar = doc.getElementById(SIDEBAR_ID);
    const related = e.relatedTarget as Node | null;
    if (sidebar && related && sidebar.contains(related)) return;
    clearCategoryGapPreview(doc, true);
  });

  const sidebar = doc.getElementById(SIDEBAR_ID) as HTMLElement | null;
  if (!sidebar || sidebar.dataset.vtCatReorderBound) return;
  sidebar.dataset.vtCatReorderBound = "1";

  sidebar.addEventListener("dragover", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const data = e.dataTransfer?.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    const first = getFirstCategoryWrapper(doc);
    if (!first) return;
    // Only the area ABOVE the first category and BELOW the library section;
    // elsewhere the wrapper and container handlers are in charge.
    if (isLibrarySectionPointer(doc, e.clientY)) return;
    if (e.clientY >= first.getBoundingClientRect().top) return;
    e.preventDefault();
    applyCategoryGapPreview(doc, first, "before");
  });

  sidebar.addEventListener("drop", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    const data = e.dataTransfer?.getData("text/plain");
    if (!data?.startsWith("cat:")) return;
    const first = getFirstCategoryWrapper(doc);
    if (!first) return;
    if (isLibrarySectionPointer(doc, e.clientY)) return;
    if (e.clientY >= first.getBoundingClientRect().top) return;
    e.preventDefault();
    dispatchCategoryReorderAtGap(
      doc,
      data.slice(4),
      first.dataset.categoryId ?? null,
    );
  });

  sidebar.addEventListener("dragleave", (e: DragEvent) => {
    if (sidebar.contains(e.relatedTarget as Node)) return;
    clearCategoryGapPreview(doc, true);
  });
}

export function attachDropZoneDragEvents(
  doc: Document,
  dropZone: HTMLElement,
): void {
  dropZone.addEventListener("dragover", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    e.preventDefault();
    // The top strip is claimed by the quick-create-category drop zone.
    if (isNewCategoryZonePointer(doc, e.clientY)) return;
    // Category reorder drags get no dashed outline (the gap preview is the
    // only indicator for them).
    const draggedTabId = getDraggedTabId(doc);
    if (!draggedTabId) return;
    // Original order (kept): clear the category outlines and mark this
    // drop-zone BEFORE the container preview. This is deliberately not
    // setWrapperDragOver (that helper early-exits on the fast path).
    doc
      .querySelectorAll(".vertical-tabs-category.drag-over")
      .forEach((el: Element) => el.classList.remove("drag-over"));
    dropZone.classList.add("drag-over");

    const targetItem = (e.target as Element).closest(".vertical-tabs-item");
    if (targetItem) return;

    const exclude = getDragExcludeIds(doc);
    applyCategoryPreview(doc, dropZone);
    applyItemGapPreview(doc, dropZone, e, {
      draggedTabId,
      excludeTabIds: exclude,
      emptyIndicator: "drop-zone",
    });
  });

  dropZone.addEventListener("dragleave", (e: DragEvent) => {
    const related = e.relatedTarget as Node | null;
    if (!dropZone.contains(related)) {
      dropZone.classList.remove("drag-over");
      clearItemShiftPreview(doc);
      clearAllItemDropIndicators(doc);
      // Only tear down category preview when we really leave the sidebar.
      // Moving from the drop-zone into a category should let the next
      // dragover smoothly transition the height instead of jumping.
      const sidebar = doc.getElementById(SIDEBAR_ID);
      if (!sidebar?.contains(related) && !isDropRenderPending(doc)) {
        clearDropPreview(doc, true);
      }
    }
  });

  dropZone.addEventListener("drop", (e: DragEvent) => {
    if (!isInternalVtDrag(e.dataTransfer)) return;
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    clearAllItemDropIndicators(doc);
    const dragData = e.dataTransfer?.getData("text/plain");
    if (!dragData) return;
    // Category reorder drags bubble up to the container-level end-drop
    // handler; they are not item drops.
    if (dragData.startsWith("cat:")) return;

    // Multi-tab drop: contiguous block into the uncategorized list.
    let multiInsertBeforeTabId: string | undefined;
    let single: ItemDropSingle | null = null;
    if (getMultiDragTabIds(doc)?.length) {
      const visibleItems = getContainerVisibleItems(dropZone);
      const insertIndex = computeDropZoneInsertIndex(dropZone, e.clientY);
      const action = decideCategoryDropAction(
        insertIndex,
        visibleItems.map((el) => el.dataset.tabId || ""),
      );
      multiInsertBeforeTabId =
        action.type === "insert-before" ? action.targetTabId : undefined;
    } else {
      const visibleItems = getContainerVisibleItems(dropZone);
      if (visibleItems.length === 0) {
        // Empty drop-zone: move the item into uncategorized at the end.
        single = { kind: "reorder", targetTabId: "", before: false };
      } else {
        const insertIndex = computeDropZoneInsertIndex(dropZone, e.clientY);
        const appendToEnd = insertIndex >= visibleItems.length;
        const targetTabId = appendToEnd
          ? visibleItems[visibleItems.length - 1].dataset.tabId
          : visibleItems[insertIndex].dataset.tabId;
        if (targetTabId && targetTabId !== dragData) {
          single = { kind: "reorder", targetTabId, before: !appendToEnd };
        }
      }
    }

    handleItemDrop(doc, {
      eventTarget: dropZone,
      categoryId: "__uncategorized__",
      dragData,
      multiInsertBeforeTabId,
      single,
      // The uncategorized drop path does not mark a smooth collapse.
      outlineTarget: { type: "drop-zone" },
      hooks: { markSmoothCollapseAfterDrop, setDropRenderPending },
    });
  });
}
