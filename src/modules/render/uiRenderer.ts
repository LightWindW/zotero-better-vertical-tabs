import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import type { VerticalTabsData } from "../track/dataStore";
import type { OpenedPDF } from "../track/itemTracker";
import {
  getLoadedReaderTabIds,
  isShowReaderLoadedIndicatorEnabled,
} from "../track/readerRelease";
import { getSubtitleFields } from "./subtitleFields";
import { updateActiveCategoryHighlight } from "./categoryHighlight";
import { clearTabSelection } from "../drag/multiSelect";
import { getCategoriesContainer } from "../sidebar/sidebar";
import { createEl } from "./dom";
import { createItemElement } from "./itemRow";
import type { RowRenderOptions } from "./itemRow";
import { createCategoryElement } from "./categoryView";
import {
  attachCategoryContainerDragEvents,
  attachDropZoneDragEvents,
} from "./dropHandlers";
import {
  RENDER_HELD_KEY,
  RENDER_HOLD_KEY,
  startRenderEvents,
} from "./renderEvents";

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

/**
 * Synchronously rebuild the categories list from ALREADY-committed `data` and
 * `pdfs`, bypassing renderEvents' rAF coalescing and async `getData()`.
 *
 * Used by cross-window category handoff: the real category wrapper must exist
 * in the DOM at its final slot in the exact same frame the flying clone card is
 * removed (zero blank frame and no second async render cutting off the smooth
 * unfold animation). Callers must have released the drag render hold and
 * consumed/cancelled pending deferred or scheduled renders first.
 */
export function renderCategoriesSynchronously(
  doc: Document,
  data: VerticalTabsData,
  pdfs: OpenedPDF[],
): void {
  const container = getCategoriesContainer(doc);
  if (!container) return;
  renderCategories(doc, container, data, pdfs);
}

export function subscribeToRenderEvents(
  doc: Document,
  getData: () => Promise<VerticalTabsData>,
  getPDFs: () => OpenedPDF[],
  getDataSync?: () => VerticalTabsData,
): void {
  startRenderEvents(doc, getData, getPDFs, renderCategories, getDataSync);
}

export { unsubscribeFromRenderEvents } from "./renderEvents";

export {
  setupCategoryDarkMode,
  teardownCategoryDarkMode,
} from "./categoryTheme";
