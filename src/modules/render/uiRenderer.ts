import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { getCategoriesContainer, SIDEBAR_ID } from "../sidebar/sidebar";
import type { VerticalTabsData } from "../track/dataStore";
import type { OpenedPDF } from "../track/itemTracker";
import { getOpenedPDFByTabId } from "../track/itemTracker";
import {
  getLoadedReaderTabIds,
  isShowReaderLoadedIndicatorEnabled,
} from "../track/readerRelease";
import { clearItemTypeImageSrc, getItemInfo } from "./itemInfoCache";
import { getSubtitleFields } from "./subtitleFields";
import { dispatchVtEvent } from "../core/events";
import {
  HIGHLIGHT_CLASS,
  updateActiveCategoryHighlight,
} from "./categoryHighlight";
import {
  COLLAPSE_ANIMATION_MS,
  toggleCategoryCollapseAnimated,
} from "./categoryCollapse";
import { isInternalVtDrag } from "../drag/dropTarget";
import { decideCategoryDropAction } from "../drag/categoryDropAction";
import { clearDropPreview, clearItemShiftPreview } from "../drag/dropPreview";
import { applyCategoryPreview } from "../drag/categoryPreview";
import {
  computeDropZoneInsertIndex,
  getContainerVisibleItems,
} from "../drag/dropContainerUtils";
import { getDraggedTabId } from "../drag/itemDragState";
import {
  consumeDropOutlineFade,
  playDropOutlineFade,
} from "../drag/dropOutlineFade";
import { isNewCategoryZonePointer } from "../drag/newCategoryDrop";
import {
  applyItemGapPreview,
  handleItemDrop,
  type ItemDropSingle,
} from "../drag/itemPreview";
import {
  consumeNewCategoryEntrance,
  playNewCategoryEntrance,
} from "./categoryEntrance";
import {
  consumeCategoryColorFade,
  playCategoryColorFade,
} from "./categoryColorFade";
import { consumeMultiTabRelease, playMultiTabRelease } from "./multiTabRelease";
import {
  clearTabSelection,
  consumeSelectionFadeOut,
  replaySelectionFadeOut,
} from "../drag/multiSelect";
import { getMultiDragTabIds } from "../drag/multiDrag";
import {
  applyCategoryGapPreview,
  clearCategoryGapPreview,
} from "../drag/categoryGapPreview";
import {
  consumeCategoryRelease,
  playCategoryRelease,
} from "../drag/categoryRelease";
import { clearAllItemDropIndicators } from "../drag/dropZoneIndicator";
import { watchDarkMode } from "./colorUtils";
import {
  isDragRenderLocked,
  markRenderDeferred,
  takeDeferredRender,
} from "./dragRenderGate";
import { createEl } from "./dom";
import {
  consumeSmoothCollapseAfterDrop,
  createItemElement,
  formatRowTime,
  getDragExcludeIds,
  isDropRenderPending,
  markSmoothCollapseAfterDrop,
  RENDER_FRAME_KEY,
  RENDER_SCHEDULED_KEY,
  setDropRenderPending,
} from "./itemRow";
import type { RowRenderOptions } from "./itemRow";
import {
  createCategoryElement,
  dispatchCategoryReorderAtGap,
} from "./categoryView";

const RENDER_HOLD_KEY = "__vtRenderHoldCount";
const RENDER_HELD_KEY = "__vtRenderHeldPending";

/**
 * Hold/release re-renders around a multi-step operation (category import):
 * the steps (opening each tab) would each render an intermediate state —
 * tabs trickling into the uncategorized area before jumping into the new
 * category — which shreds the entrance animation. While held, render events
 * are collapsed into a single "pending" flag; release renders once.
 */
export function holdRenders(doc: Document): void {
  const count = ((doc as any)[RENDER_HOLD_KEY] as number | undefined) ?? 0;
  (doc as any)[RENDER_HOLD_KEY] = count + 1;
}

export function releaseRenders(doc: Document): void {
  const count =
    (((doc as any)[RENDER_HOLD_KEY] as number | undefined) ?? 0) - 1;
  (doc as any)[RENDER_HOLD_KEY] = Math.max(0, count);
  if (count <= 0 && (doc as any)[RENDER_HELD_KEY]) {
    delete (doc as any)[RENDER_HELD_KEY];
    const scheduleRender = (doc as any).__verticalTabsRenderHandler as
      | (() => void)
      | undefined;
    scheduleRender?.();
  }
}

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
 * Document-level click-to-clear for the multi selection: any click that does
 * not land on a VT tab row clears the selection (per the confirmed
 * edge-case behavior — "any other position", including outside the sidebar).
 * Bound once per document, in the CAPTURE phase on BOTH mousedown and click:
 * Zotero's own handlers (and some VT buttons) stopPropagation on click,
 * which would otherwise prevent the event from ever reaching a bubble-phase
 * document listener.
 *
 * Rebind-safety across plugin hot reloads: expando flags on the document
 * SURVIVE a reload while the old JS compartment (and its listeners) dies.
 * A boolean "bound" flag left by a previous load would permanently block
 * re-binding, so we key off a per-load token object instead, and remove the
 * previous handler best-effort (it may be a dead object — never throw).
 */
const SELECTION_LISTENER_TOKEN = {};

function attachSelectionEvents(doc: Document): void {
  if ((doc as any).__vtSelectionToken === SELECTION_LISTENER_TOKEN) return;
  (doc as any).__vtSelectionToken = SELECTION_LISTENER_TOKEN;
  try {
    const old = (doc as any).__vtSelectionHandler as
      | ((e: MouseEvent) => void)
      | undefined;
    if (old) {
      doc.removeEventListener("mousedown", old, true);
      doc.removeEventListener("click", old, true);
    }
  } catch {
    // Previous handler is a dead object from a nuked compartment — the
    // browser drops it with the compartment, nothing to remove.
  }
  const handler = (e: MouseEvent) => {
    const target = e.target as Element | null;
    if (target?.closest?.(".vertical-tabs-item")) return;
    clearTabSelection(doc);
  };
  doc.addEventListener("mousedown", handler, true);
  doc.addEventListener("click", handler, true);
  (doc as any).__vtSelectionHandler = handler;
}

/** Remove the document-level selection listeners (destroy/disable flow). */
export function destroySelectionEvents(doc: Document): void {
  try {
    const handler = (doc as any).__vtSelectionHandler as
      | ((e: MouseEvent) => void)
      | undefined;
    if (handler) {
      doc.removeEventListener("mousedown", handler, true);
      doc.removeEventListener("click", handler, true);
    }
  } catch {
    // dead object — already gone with its compartment
  }
  delete (doc as any).__vtSelectionHandler;
  delete (doc as any).__vtSelectionToken;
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
function attachCategoryContainerDragEvents(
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
    // Only the area ABOVE the first category; elsewhere the wrapper and
    // container handlers are in charge.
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

function attachDropZoneDragEvents(doc: Document, dropZone: HTMLElement): void {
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
        clearDropPreview(doc);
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

function renderCategories(
  doc: Document,
  container: HTMLElement,
  data: VerticalTabsData,
  pdfs: OpenedPDF[],
): void {
  // Categories are rendered from persisted data, including collapsed state.
  // This avoids losing manual fold/unfold state when VT collapses/expands.
  container.innerHTML = "";

  // Container-level category-reorder handlers (end-of-list gap + drop), bound
  // once — the container element itself persists across re-renders.
  attachCategoryContainerDragEvents(doc, container);
  // Sidebar-level click-to-clear for the multi selection, bound once per doc.
  attachSelectionEvents(doc);

  // Categories only contain currently open tabs, so match purely by tabId.
  const assignedTabIds = new Set(
    data.categories.flatMap((c) => c.tabIds).filter(Boolean),
  );

  const categorizedPdfs = data.categories.map((category) => {
    const items = pdfs.filter((pdf) => category.tabIds.includes(pdf.tabId));
    // Sort items by category tabIds order
    const orderMap = new Map(category.tabIds.map((id, i) => [id, i]));
    items.sort((a, b) => {
      const ai = orderMap.get(a.tabId) ?? 9999;
      const bi = orderMap.get(b.tabId) ?? 9999;
      return ai - bi;
    });
    return { category, items };
  });
  const uncategorizedPdfs = pdfs.filter(
    (pdf) => !assignedTabIds.has(pdf.tabId),
  );

  // Sort uncategorized by persisted order, new items go to end
  const orderMap = new Map(data.uncategorizedOrder.map((id, i) => [id, i]));
  uncategorizedPdfs.sort((a, b) => {
    const ai = orderMap.get(a.tabId) ?? 9999;
    const bi = orderMap.get(b.tabId) ?? 9999;
    return ai - bi;
  });

  // Only show empty state when there are no categories AND no opened tabs.
  // Render it as a full-height drop zone so external/internal drags still have
  // a target and the uncategorized drop-zone border is visible.
  if (data.categories.length === 0 && pdfs.length === 0) {
    const dropZone = createEl(doc, "div");
    dropZone.className =
      "vertical-tabs-drop-zone vertical-tabs-drop-zone-empty";

    const empty = createEl(doc, "div");
    empty.className = "vertical-tabs-empty";
    empty.textContent = getString("vertical-tabs-empty");
    // 双保险：展开/折叠动画期间侧栏宽度在变，空列表文案必须保持一行。
    // 内联样式不依赖 styles.ts 的注入顺序；淡入淡出仍由 CSS 的 opacity 控制。
    empty.style.cssText =
      "white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" +
      " min-width: 0; max-width: 100%;";
    dropZone.appendChild(empty);

    attachDropZoneDragEvents(doc, dropZone);

    container.appendChild(dropZone);
    return;
  }

  // Read per-render values once instead of per row (Zotero.Prefs lookup and
  // a Zotero.Reader registry scan used to run for every single row created).
  const showReaderIndicator = isShowReaderLoadedIndicatorEnabled();
  const rowOpts: RowRenderOptions = {
    showExtra: !!Zotero.Prefs.get(
      `${config.prefsPrefix}.verticalTabs.showExtra`,
      true,
    ),
    showReaderIndicator,
    loadedReaderTabIds: showReaderIndicator
      ? getLoadedReaderTabIds()
      : new Set<string>(),
    subtitleFields: getSubtitleFields(),
  };

  const sortedCategories = [...data.categories].sort(
    (a, b) => a.order - b.order,
  );

  for (const category of sortedCategories) {
    const items =
      categorizedPdfs.find((entry) => entry.category.id === category.id)
        ?.items || [];
    const collapsed = category.collapsed ?? false;
    container.appendChild(
      createCategoryElement(doc, category, items, collapsed, rowOpts),
    );
  }

  if (uncategorizedPdfs.length > 0) {
    // Separator line between categories and uncategorized items
    if (sortedCategories.length > 0) {
      const sep = createEl(doc, "div");
      sep.className = "vertical-tabs-separator";
      container.appendChild(sep);
    }

    // Drop zone: dropping here removes item from all categories
    const dropZone = createEl(doc, "div");
    dropZone.className = "vertical-tabs-drop-zone";
    attachDropZoneDragEvents(doc, dropZone);

    // Render uncategorized items in the drop zone
    for (const pdf of uncategorizedPdfs) {
      dropZone.appendChild(
        createItemElement(doc, pdf, null, undefined, rowOpts),
      );
    }
    container.appendChild(dropZone);
  } else if (sortedCategories.length > 0) {
    // Show drop zone even when empty, so items can be removed from categories
    const dropZone = createEl(doc, "div");
    dropZone.className = "vertical-tabs-drop-zone";
    attachDropZoneDragEvents(doc, dropZone);

    const sep = createEl(doc, "div");
    sep.className = "vertical-tabs-separator";
    container.appendChild(sep);
    container.appendChild(dropZone);
  }

  // Sync the reader-tab folded-category highlight after rebuilding DOM.
  updateActiveCategoryHighlight(doc);
}

let _searchQuery = "";

/**
 * Update the reader-loaded indicator class on existing tab rows without
 * rebuilding the whole categories DOM, so opacity transitions play smoothly.
 * The loaded set is snapshotted once per pass (O(N+R) instead of O(N×R)).
 */
function updateReaderLoadedIndicators(doc: Document): void {
  const enabled = isShowReaderLoadedIndicatorEnabled();
  const loaded = enabled ? getLoadedReaderTabIds() : new Set<string>();
  doc.querySelectorAll(".vertical-tabs-item").forEach((el: Element) => {
    const row = el as HTMLElement;
    const tabId = row.dataset.tabId;
    const tabType = row.dataset.tabType;
    if (!tabId || !tabType?.startsWith("reader")) return;
    if (loaded.has(tabId)) {
      row.classList.add("reader-loaded");
    } else {
      row.classList.remove("reader-loaded");
    }
  });
}

/**
 * Show or hide the reader-loaded indicator for a specific tab row without
 * rebuilding the whole categories DOM, so opacity transitions play smoothly.
 */
function setReaderLoadedIndicatorForTab(
  doc: Document,
  tabId: string,
  show: boolean,
): void {
  const row = doc.querySelector(
    `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
  ) as HTMLElement | null;
  if (!row) return;
  if (!isShowReaderLoadedIndicatorEnabled()) {
    row.classList.remove("reader-loaded");
    return;
  }
  if (show) {
    row.classList.add("reader-loaded");
  } else {
    row.classList.remove("reader-loaded");
  }
}

/**
 * In-place refresh of every row's relative-time label (the periodic display
 * timers' "aging" pass). Replaces the old full re-render per timer tick, so
 * the DOM — and any in-progress drag session, selection, or hover card — is
 * left untouched.
 */
function refreshRelativeTimes(doc: Document): void {
  doc.querySelectorAll(".vertical-tabs-item").forEach((el: Element) => {
    const row = el as HTMLElement;
    const tabId = row.dataset.tabId;
    if (!tabId) return;
    const timeEl = row.querySelector(".vertical-tabs-item-time");
    if (!timeEl) return;
    const pdf = getOpenedPDFByTabId(tabId);
    if (pdf) {
      timeEl.textContent = formatRowTime(pdf);
    }
  });
}

/**
 * Targeted active-row update for tab selection: move the .active class onto
 * the newly selected row and refresh its relative-time label, without
 * rebuilding the whole list. The folded-category highlight bar tracks the
 * active row, so it is recomputed too. Falls back gracefully when the row
 * does not exist (e.g. the library tab was selected): every row loses
 * .active, matching what a full render would produce.
 */
function updateActiveTabRow(doc: Document, tabId: string): void {
  // Selection notifications can arrive in quick succession while Zotero is
  // still switching reader documents.  Do the outgoing fade immediately and
  // schedule only the latest incoming row; otherwise an older queued update
  // can put the white highlight back on the previous tab.
  const stateKey = "__verticalTabsActiveRowState";
  const state = ((doc as any)[stateKey] ??= {
    generation: 0,
    frame: 0,
  }) as { generation: number; frame: number };
  state.generation += 1;
  const generation = state.generation;
  if (state.frame) {
    doc.defaultView?.cancelAnimationFrame(state.frame);
    state.frame = 0;
  }

  const activeRows = Array.from(
    doc.querySelectorAll(".vertical-tabs-item.active"),
  ) as HTMLElement[];
  for (const row of activeRows) row.classList.remove("active");
  // Commit removal before adding the next row so CSS gets a real fade-out /
  // fade-in pair even when the two rows are changed in the same event tick.
  if (activeRows.length > 0) {
    void (doc.documentElement as HTMLElement | null)?.offsetHeight;
  }

  if (!tabId) {
    updateActiveCategoryHighlight(doc);
    return;
  }

  const addIncoming = () => {
    state.frame = 0;
    if (generation !== state.generation) return;
    const row = doc.querySelector(
      `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
    ) as HTMLElement | null;
    if (!row) {
      updateActiveCategoryHighlight(doc);
      return;
    }
    row.classList.add("active");
    const pdf = getOpenedPDFByTabId(tabId);
    const timeEl = row.querySelector(".vertical-tabs-item-time");
    if (pdf && timeEl) {
      timeEl.textContent = formatRowTime(pdf);
    }
    updateActiveCategoryHighlight(doc);
  };
  const win = doc.defaultView;
  state.frame = win ? win.requestAnimationFrame(addIncoming) : 0;
  if (!win) addIncoming();
}

export function subscribeToRenderEvents(
  doc: Document,
  getData: () => Promise<VerticalTabsData>,
  getPDFs: () => OpenedPDF[],
): void {
  const renderOnce = async () => {
    const container = getCategoriesContainer(doc);
    if (!container) return;
    const data = await getData();
    // The data load is async: a drag may have STARTED while it was in flight.
    // Committing the rebuild now would recreate the rows and make the dragged
    // row reappear at its original position (the first-drag-after-startup
    // case). Park the render for the drag's dragend instead.
    if (isDragRenderLocked(doc)) {
      markRenderDeferred(doc);
      return;
    }
    let pdfs = getPDFs();
    // Filter by search query (matches title or publication info)
    if (_searchQuery) {
      pdfs = pdfs.filter((pdf) => {
        const item = Zotero.Items.get(pdf.parentItemId ?? pdf.itemId);
        const info = item ? getItemInfo(item as Zotero.Item) : null;
        const searchText = [
          pdf.title,
          info?.title,
          info?.journal,
          info?.university,
          info?.extra,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return searchText.includes(_searchQuery);
      });
    }
    renderCategories(doc, container, data, pdfs);
    // Multi-tab flow FIRST: the cascade pins rows at opacity 0, and any
    // earlier reflow (the consumers below all force one) would commit the
    // fresh rows at opacity 1 and turn the intended fade-in into a
    // barely-visible 1→0→1 dip. Single drops mark BOTH this and the outline
    // fade, so the order matters.
    const multiRelease = consumeMultiTabRelease(doc);
    if (multiRelease) playMultiTabRelease(doc, container, multiRelease);
    // Replay the selection fade-out on the fresh rows: the plain-click
    // navigation just re-rendered and would otherwise have cut the 0.2s
    // fade short when the old rows were destroyed.
    const selectionFadeOut = consumeSelectionFadeOut(doc);
    if (selectionFadeOut) replaySelectionFadeOut(container, selectionFadeOut);
    // Replay the dashed-outline fade-out on the freshly rendered drop target:
    // the drop-triggered re-render destroys the outlined element, which would
    // otherwise make the outline vanish instantly. Consumed by the FIRST
    // render after the drop, for internal and external drops alike.
    const outlineFadeTarget = consumeDropOutlineFade(doc);
    if (outlineFadeTarget) playDropOutlineFade(container, outlineFadeTarget);
    // Quick-create flow: slide-down + fade-in entrance for the new category.
    const entranceId = consumeNewCategoryEntrance(doc);
    if (entranceId) playNewCategoryEntrance(doc, container, entranceId);
    // Color-change flow: cross-fade the category background from the old
    // color to the new one on the freshly rendered wrapper.
    const colorFade = consumeCategoryColorFade(doc);
    if (colorFade) playCategoryColorFade(doc, container, colorFade);
    // Category reorder flow: release animation for the moved category (fade
    // the header in at the gap position, then expand if it was expanded).
    const catRelease = consumeCategoryRelease(doc);
    if (catRelease) playCategoryRelease(doc, container, catRelease);
    if (isDropRenderPending(doc)) {
      clearDropPreview(doc);
      setDropRenderPending(doc, false);
      const smoothCollapseId = consumeSmoothCollapseAfterDrop(doc);
      if (smoothCollapseId) {
        const target = container.querySelector(
          `.vertical-tabs-category[data-category-id="${CSS.escape(smoothCollapseId)}"]`,
        ) as HTMLElement | null;
        if (target) {
          // The drop landed in a collapsed (preview-expanded) category.
          // Recreate the expanded state the user was looking at — chevron at
          // 90deg, items at natural height — and commit it with a reflow, then
          // play the standard collapse animation instead of snapping shut.
          // Everything runs synchronously before the next paint, so no
          // intermediate expanded frame is ever shown; the persisted
          // collapsed state stays untouched.
          target.classList.remove("collapsed");
          // The folded-header highlight bar should stay hidden while the
          // category is (temporarily) expanded: remove it before the first
          // paint and bring it back — fading in — once the collapse
          // animation completes. updateActiveCategoryHighlight recomputes
          // from the live DOM, so it stays correct if the user re-expands
          // or another render happens in between.
          target.classList.remove(HIGHLIGHT_CLASS);
          doc.defaultView?.setTimeout(() => {
            if (target.isConnected) updateActiveCategoryHighlight(doc);
          }, COLLAPSE_ANIMATION_MS);
          void target.offsetHeight;
          toggleCategoryCollapseAnimated(doc, target);
        }
      }
    }

    // Post-render signal for listeners that must inspect the fresh DOM
    // (hoverCard retargets or hides its card once the rows are rebuilt).
    dispatchVtEvent(doc, "vertical-tabs:rendered");
  };

  // Coalesce bursts of render events into one render per animation frame:
  // a single user action (drop, tab close, startup restore, …) often fires
  // several pdfs-changed/data-changed events in the same tick, and each used
  // to trigger its own full rebuild.
  const scheduleRender = () => {
    // Freeze the row DOM for the duration of a drag: a rebuild would recreate
    // the rows without the collapsed drag-source class (and without the drag
    // previews), making the dragged row reappear at its original position. Park
    // the render and replay it after dragend.
    if (isDragRenderLocked(doc)) {
      markRenderDeferred(doc);
      return;
    }
    // Renders held by holdRenders (e.g. during a category import) coalesce
    // into a single render on release.
    if ((doc as any)[RENDER_HOLD_KEY]) {
      (doc as any)[RENDER_HELD_KEY] = true;
      return;
    }
    if ((doc as any)[RENDER_SCHEDULED_KEY]) return;
    (doc as any)[RENDER_SCHEDULED_KEY] = true;
    const win = doc.defaultView;
    const run = () => {
      delete (doc as any)[RENDER_SCHEDULED_KEY];
      delete (doc as any)[RENDER_FRAME_KEY];
      void renderOnce();
    };
    if (win) {
      (doc as any)[RENDER_FRAME_KEY] = win.requestAnimationFrame(run);
    } else {
      run();
    }
  };

  const readerIndicatorHandler = () => updateReaderLoadedIndicators(doc);
  const readerLoadingHandler = ((e: CustomEvent) => {
    const tabId = (e.detail?.tabId as string) || "";
    if (tabId) {
      setReaderLoadedIndicatorForTab(doc, tabId, true);
    }
  }) as EventListener;
  const readerReleasedHandler = ((e: CustomEvent) => {
    const tabId = (e.detail?.tabId as string) || "";
    if (tabId) {
      setReaderLoadedIndicatorForTab(doc, tabId, false);
    }
  }) as EventListener;
  // Collapse/expand should not rebuild the categories DOM: we want the
  // existing content to be clipped by the width animation instead of
  // vanishing instantly. Only render when becoming visible (initial load).
  // The container persists across collapse/expand, so "has children" means
  // "has been rendered": a hover expand must NOT rebuild the rows mid width
  // animation — fresh DOM is born in its final state and the margin/padding/
  // highlight transitions can never play (expand used to snap while collapse
  // glided). Empty-list renders still append the empty drop-zone, so the
  // check is reliable even with zero PDFs.
  const visibilityHandler = ((e: CustomEvent) => {
    if (e.detail?.visible === false) return;
    const container = getCategoriesContainer(doc);
    if (container && container.children.length > 0) return;
    scheduleRender();
  }) as EventListener;
  const searchHandler = ((e: CustomEvent) => {
    _searchQuery = (e.detail?.query as string) || "";
    scheduleRender();
  }) as EventListener;
  // Tab selection: targeted .active-class update — no list rebuild.
  const activeChangedHandler = ((e: CustomEvent) => {
    updateActiveTabRow(doc, (e.detail?.tabId as string) || "");
  }) as EventListener;
  // Display timers: in-place relative-time refresh — no list rebuild.
  const timeTickHandler = (() => {
    refreshRelativeTimes(doc);
  }) as EventListener;

  doc.addEventListener("vertical-tabs:pdfs-changed", scheduleRender);
  doc.addEventListener("vertical-tabs:data-changed", scheduleRender);
  doc.addEventListener("vertical-tabs:reader-loading", readerLoadingHandler);
  doc.addEventListener("vertical-tabs:reader-released", readerReleasedHandler);
  doc.addEventListener("vertical-tabs:reader-restored", readerIndicatorHandler);
  doc.addEventListener("vertical-tabs:visibility-changed", visibilityHandler);
  doc.addEventListener("vertical-tabs:search", searchHandler);
  doc.addEventListener("vertical-tabs:active-changed", activeChangedHandler);
  doc.addEventListener("vertical-tabs:time-tick", timeTickHandler);

  (doc as any).__verticalTabsRenderHandler = scheduleRender;
  (doc as any).__verticalTabsVisibilityHandler = visibilityHandler;
  (doc as any).__verticalTabsSearchHandler = searchHandler;
  (doc as any).__verticalTabsActiveChangedHandler = activeChangedHandler;
  (doc as any).__verticalTabsTimeTickHandler = timeTickHandler;
  (doc as any).__verticalTabsReaderLoadingHandler = readerLoadingHandler;
  (doc as any).__verticalTabsReaderReleasedHandler = readerReleasedHandler;
  (doc as any).__verticalTabsReaderRestoredHandler = readerIndicatorHandler;
}

export function unsubscribeFromRenderEvents(doc: Document): void {
  const renderHandler = (doc as any).__verticalTabsRenderHandler;
  const visibilityHandler = (doc as any).__verticalTabsVisibilityHandler;
  const searchHandler = (doc as any).__verticalTabsSearchHandler;
  const activeChangedHandler = (doc as any).__verticalTabsActiveChangedHandler;
  const readerLoadingHandler = (doc as any).__verticalTabsReaderLoadingHandler;
  const readerReleasedHandler = (doc as any)
    .__verticalTabsReaderReleasedHandler;
  const readerRestoredHandler = (doc as any)
    .__verticalTabsReaderRestoredHandler;
  if (renderHandler) {
    doc.removeEventListener("vertical-tabs:pdfs-changed", renderHandler);
    doc.removeEventListener("vertical-tabs:data-changed", renderHandler);
    delete (doc as any).__verticalTabsRenderHandler;
  }
  if (visibilityHandler) {
    doc.removeEventListener(
      "vertical-tabs:visibility-changed",
      visibilityHandler,
    );
    delete (doc as any).__verticalTabsVisibilityHandler;
  }
  if (searchHandler) {
    doc.removeEventListener("vertical-tabs:search", searchHandler);
    delete (doc as any).__verticalTabsSearchHandler;
  }
  if (activeChangedHandler) {
    doc.removeEventListener(
      "vertical-tabs:active-changed",
      activeChangedHandler,
    );
    delete (doc as any).__verticalTabsActiveChangedHandler;
  }
  const timeTickHandler = (doc as any).__verticalTabsTimeTickHandler;
  if (timeTickHandler) {
    doc.removeEventListener("vertical-tabs:time-tick", timeTickHandler);
    delete (doc as any).__verticalTabsTimeTickHandler;
  }
  if (readerLoadingHandler) {
    doc.removeEventListener(
      "vertical-tabs:reader-loading",
      readerLoadingHandler,
    );
    delete (doc as any).__verticalTabsReaderLoadingHandler;
  }
  if (readerReleasedHandler) {
    doc.removeEventListener(
      "vertical-tabs:reader-released",
      readerReleasedHandler,
    );
    delete (doc as any).__verticalTabsReaderReleasedHandler;
  }
  if (readerRestoredHandler) {
    doc.removeEventListener(
      "vertical-tabs:reader-restored",
      readerRestoredHandler,
    );
    delete (doc as any).__verticalTabsReaderRestoredHandler;
  }
  delete (doc as any)[RENDER_SCHEDULED_KEY];
  delete (doc as any)[RENDER_FRAME_KEY];
  delete (doc as any)[RENDER_HOLD_KEY];
  delete (doc as any)[RENDER_HELD_KEY];
  takeDeferredRender(doc);
  _searchQuery = "";
}

// ── Dark mode real-time category color update ──

/**
 * Update all category wrapper backgrounds based on current dark/light mode.
 * Safe to call on any document (main window or reader sandbox).
 */
function applyCategoryColors(doc: Document, isDark: boolean): void {
  const wrappers = doc.querySelectorAll(".vertical-tabs-category");
  wrappers.forEach((wrapper: Element) => {
    const el = wrapper as HTMLElement;
    const light = el.dataset.vtColorLight;
    const dark = el.dataset.vtColorDark;
    if (isDark && dark) {
      el.style.background = dark;
      el.style.borderRadius = "4px";
    } else if (!isDark && light) {
      el.style.background = light;
      el.style.borderRadius = "4px";
    } else {
      el.style.background = "";
      el.style.borderRadius = "";
    }
  });

  // Sync close-button gradient backgrounds for colored categories.
  doc.querySelectorAll(".vertical-tabs-item-close").forEach((btn: Element) => {
    const el = btn as HTMLElement;
    const light = el.dataset.vtColorLight;
    const dark = el.dataset.vtColorDark;
    if (isDark && dark) {
      el.style.setProperty("--vt-close-bg", dark);
    } else if (!isDark && light) {
      el.style.setProperty("--vt-close-bg", light);
    } else {
      el.style.removeProperty("--vt-close-bg");
    }
  });
}

/**
 * Install a matchMedia listener that keeps category colors in sync with
 * the system dark/light mode. Stores cleanup on `doc.__vtDarkModeCleanup`.
 */
export function setupCategoryDarkMode(doc: Document): void {
  const existing = (doc as any).__vtDarkModeCleanup as (() => void) | undefined;
  if (existing) existing();

  const cleanup = watchDarkMode(doc, (isDark) => {
    applyCategoryColors(doc, isDark);
    // Item-type icons are theme-aware: drop the cached srcs and re-render so
    // every row picks up the new theme's icons (tab selection no longer
    // triggers full re-renders, so nothing else would refresh them).
    clearItemTypeImageSrc();
    dispatchVtEvent(doc, "vertical-tabs:data-changed");
  });
  (doc as any).__vtDarkModeCleanup = cleanup;
}

/**
 * Remove the matchMedia listener installed by setupCategoryDarkMode.
 */
export function teardownCategoryDarkMode(doc: Document): void {
  const cleanup = (doc as any).__vtDarkModeCleanup as (() => void) | undefined;
  if (cleanup) {
    cleanup();
    delete (doc as any).__vtDarkModeCleanup;
  }
}

export { getItemInfo } from "./itemInfoCache";
export type { ItemInfo } from "./itemInfoCache";
