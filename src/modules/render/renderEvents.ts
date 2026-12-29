/**
 * Render event subscription + the coalesced re-render driver (extracted from
 * uiRenderer.ts).
 *
 * Owns the document-level render triggers (`pdfs-changed` / `data-changed`),
 * the rAF coalescing + drag/hold gates, the single render pass that calls the
 * (callback-provided) `renderCategories` assembler and then replays the
 * cross-render animations in the exact order they used to, the handler statics
 * stored on the document, and their teardown. Also owns the in-place refresh
 * event handlers (selection / reader indicator / minute tick) via rowRefresh.
 *
 * The assembler is passed in as a callback so this module never imports
 * uiRenderer (which re-exports the public subscribe/unsubscribe entries and
 * would otherwise form a cycle).
 */

import { getCategoriesContainer } from "../sidebar/sidebar";
import type { VerticalTabsData } from "../track/dataStore";
import type { OpenedPDF } from "../track/itemTracker";
import { isDocWindowClosing } from "../track/windowSessionOrder";
import { getItemInfo } from "./itemInfoCache";
import { dispatchVtEvent } from "../core/events";
import {
  HIGHLIGHT_CLASS,
  updateActiveCategoryHighlight,
} from "./categoryHighlight";
import {
  COLLAPSE_ANIMATION_MS,
  cancelCategoryCollapseAnimation,
  toggleCategoryCollapseAnimated,
} from "./categoryCollapse";
import { isFloatDragActive, runAfterFloatDrag } from "../drag/floatDragCard";
import { clearDropPreview } from "../drag/dropPreview";
import {
  consumeDropOutlineFade,
  playDropOutlineFade,
} from "../drag/dropOutlineFade";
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
  consumeSelectionFadeOut,
  replaySelectionFadeOut,
} from "../drag/multiSelect";
import {
  consumeCategoryRelease,
  playCategoryRelease,
} from "../drag/categoryRelease";
import {
  isDragRenderLocked,
  markRenderDeferred,
  takeDeferredRender,
} from "./dragRenderGate";
import {
  consumeSmoothCollapseAfterDrop,
  isDropRenderPending,
  RENDER_FRAME_KEY,
  RENDER_SCHEDULED_KEY,
  setDropRenderPending,
} from "./itemRow";
import {
  refreshRelativeTimes,
  setReaderLoadedIndicatorForTab,
  updateActiveTabRow,
  updateReaderLoadedIndicators,
} from "./rowRefresh";

/** Hold-count expando keys; uiRenderer's holdRenders/releaseRenders share them. */
export const RENDER_HOLD_KEY = "__vtRenderHoldCount";
export const RENDER_HELD_KEY = "__vtRenderHeldPending";
const SEARCH_QUERY_KEY = "__vtSearchQuery";

/**
 * Per-document search filter. This used to be a module-level string, which
 * made one window's search filter every other window's render (all main
 * windows share this module instance). Stored on the document instead, so
 * each window filters only its own list.
 */
function getSearchQuery(doc: Document): string {
  return ((doc as any)[SEARCH_QUERY_KEY] as string | undefined) ?? "";
}

const DEFERRED_COLLAPSE_ID_KEY = "__vtDeferredCollapseCategoryId";

function setSearchQuery(doc: Document, query: string): void {
  (doc as any)[SEARCH_QUERY_KEY] = query;
}

/**
 * Drop into a collapsed (preview-expanded) category left the category open so
 * the dragged tab can fly into its slot. Make a freshly rendered wrapper look
 * the same — expanded, highlight hidden — without starting a height
 * transition. The persisted data stays collapsed; the real fold runs later.
 */
function expandCategoryForDropFlight(wrapper: HTMLElement): void {
  const items = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (items) {
    // Freeze height transitions BEFORE touching classes/height, so CSS's
    // base `height 0.45s` transition never animates from the collapsed 0px
    // state and leaves the box caught short of its full content height.
    items.style.setProperty("transition", "none", "important");
  }
  cancelCategoryCollapseAnimation(wrapper, { reset: true });
  if (items) {
    items.style.removeProperty("height");
    items.style.removeProperty("padding-top");
    items.style.removeProperty("padding-bottom");
  }
  wrapper.classList.remove("collapsed", "vt-category-preview");
  wrapper.classList.remove(HIGHLIGHT_CLASS);
  if (items) {
    void items.offsetHeight;
    // Measure the natural expanded border-box height with transitions off,
    // then pin it explicitly (with transitions still frozen) for the whole
    // landing flight so every row — including the last one — is visible.
    let naturalHeight = items.getBoundingClientRect().height;
    const view = items.ownerDocument?.defaultView;
    const cs = view?.getComputedStyle(items);
    const padTop = parseFloat(cs?.paddingTop || "") || 0;
    const padBottom = parseFloat(cs?.paddingBottom || "") || 0;
    let rowsSum = padTop + padBottom;
    const rows = Array.from(
      items.querySelectorAll(".vertical-tabs-item"),
    ) as HTMLElement[];
    for (const row of rows) {
      const rcs = view?.getComputedStyle(row);
      const mt = parseFloat(rcs?.marginTop || "") || 0;
      const mb = parseFloat(rcs?.marginBottom || "") || 0;
      rowsSum += row.getBoundingClientRect().height + mt + mb;
    }
    naturalHeight = Math.max(naturalHeight, rowsSum);
    items.style.boxSizing = "border-box";
    items.style.height = `${Math.ceil(naturalHeight)}px`;
  }
  void wrapper.offsetHeight;
}

/**
 * Keep the collapsed category open while the dropped tab's floating card is
 * still flying to its slot, then play the normal collapse animation after the
 * handoff has completed (on arrival), restoring the folded highlight.
 */
function collapseCategoryAfterDropFlight(
  doc: Document,
  categoryId: string,
): void {
  (doc as any)[DEFERRED_COLLAPSE_ID_KEY] = categoryId;
  runAfterFloatDrag(doc, () => {
    if ((doc as any)[DEFERRED_COLLAPSE_ID_KEY] !== categoryId) return;
    delete (doc as any)[DEFERRED_COLLAPSE_ID_KEY];
    const container = getCategoriesContainer(doc);
    const wrapper = container?.querySelector(
      `.vertical-tabs-category[data-category-id="${CSS.escape(categoryId)}"]`,
    ) as HTMLElement | null;
    if (!wrapper || wrapper.classList.contains("collapsed")) return;
    const items = wrapper.querySelector(
      ":scope > .vertical-tabs-items",
    ) as HTMLElement | null;
    if (items) {
      // Release the pinned flight height/transition-freeze before measuring
      // inside toggleCategoryCollapseAnimated so the fold starts from the
      // full expanded height and transitions smoothly to 0.
      items.style.removeProperty("transition");
      items.style.removeProperty("height");
      void items.offsetHeight;
    }
    toggleCategoryCollapseAnimated(doc, wrapper);
    doc.defaultView?.setTimeout(() => {
      if (wrapper.isConnected) updateActiveCategoryHighlight(doc);
    }, COLLAPSE_ANIMATION_MS);
  });
}

/** The DOM assembler passed in by uiRenderer.ts. */
export type RenderCategoriesFn = (
  doc: Document,
  container: HTMLElement,
  data: VerticalTabsData,
  pdfs: OpenedPDF[],
) => void;

export function startRenderEvents(
  doc: Document,
  getData: () => Promise<VerticalTabsData>,
  getPDFs: () => OpenedPDF[],
  renderCategories: RenderCategoriesFn,
  getDataSync?: () => VerticalTabsData,
): void {
  const renderCategoriesAndPostProcess = (data: VerticalTabsData) => {
    if (isDocWindowClosing(doc)) return;
    const container = getCategoriesContainer(doc);
    if (!container) return;
    let pdfs = getPDFs();
    // Filter by search query (matches title or publication info)
    const query = getSearchQuery(doc);
    if (query) {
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
        return searchText.includes(query);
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
          if (isFloatDragActive(doc)) {
            // The dropped tab is still flying into its slot inside this
            // preview-expanded category. Keep the category open until the
            // floating card has landed, then fold it — collapsing on release
            // would close the slot before the tab arrives.
            expandCategoryForDropFlight(target);
            collapseCategoryAfterDropFlight(doc, smoothCollapseId);
          } else {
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
    }

    // A second render during the same landing flight (another data event
    // coalesced into a new frame) rebuilds the wrapper from persisted data in
    // its collapsed state. Re-apply the temporary expanded visual so the
    // category stays open until the flight finishes and the deferred collapse
    // can run on arrival.
    const deferredCollapseId = (doc as any)[DEFERRED_COLLAPSE_ID_KEY] as
      | string
      | undefined;
    if (deferredCollapseId && isFloatDragActive(doc)) {
      const deferred = container.querySelector(
        `.vertical-tabs-category[data-category-id="${CSS.escape(deferredCollapseId)}"]`,
      ) as HTMLElement | null;
      if (deferred) expandCategoryForDropFlight(deferred);
    }

    // Post-render signal for listeners that must inspect the fresh DOM
    // (hoverCard retargets or hides its card once the rows are rebuilt).
    dispatchVtEvent(doc, "vertical-tabs:rendered");
  };

  const renderOnce = async () => {
    if (isDocWindowClosing(doc)) return;
    const container = getCategoriesContainer(doc);
    if (!container) return;
    const data = await getData();
    // Re-check after the async read: the window may have closed while getData()
    // was awaiting IO — never touch DOM on a tearing-down document.
    if (isDocWindowClosing(doc)) return;
    // The data load is async: a drag may have STARTED while it was in flight.
    // Committing the rebuild now would recreate the rows and make the dragged
    // row reappear at its original position (the first-drag-after-startup
    // case). Park the render for the drag's dragend instead.
    if (isDragRenderLocked(doc)) {
      markRenderDeferred(doc);
      return;
    }
    renderCategoriesAndPostProcess(data);
  };

  // Synchronous committed-data render used by local item LAND handoff at drag
  // release: builds the real target rows immediately (while isFloatDragActive
  // is still true so release cascades are skipped and collapsed targets stay
  // open for the flight) and cancels any queued rAF render so it never rebuilds
  // over the flight afterwards.
  (doc as any).__verticalTabsRenderSyncNow = () => {
    if (!getDataSync || isDocWindowClosing(doc)) return;
    const win = doc.defaultView;
    const frameId = (doc as any)[RENDER_FRAME_KEY] as number | undefined;
    if (frameId !== undefined && win) win.cancelAnimationFrame(frameId);
    delete (doc as any)[RENDER_FRAME_KEY];
    delete (doc as any)[RENDER_SCHEDULED_KEY];
    takeDeferredRender(doc);
    renderCategoriesAndPostProcess(getDataSync());
  };

  // Coalesce bursts of render events into one render per animation frame:
  // a single user action (drop, tab close, startup restore, …) often fires
  // several pdfs-changed/data-changed events in the same tick, and each used
  // to trigger its own full rebuild.
  const scheduleRender = () => {
    if (isDocWindowClosing(doc)) return;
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
    setSearchQuery(doc, (e.detail?.query as string) || "");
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
  delete (doc as any).__verticalTabsRenderSyncNow;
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
  const pendingRaf = (doc as any)[RENDER_FRAME_KEY] as number | undefined;
  if (typeof pendingRaf === "number") {
    try {
      doc.defaultView?.cancelAnimationFrame(pendingRaf);
    } catch {
      // Window already closed — ignore.
    }
  }
  delete (doc as any)[RENDER_SCHEDULED_KEY];
  delete (doc as any)[RENDER_FRAME_KEY];
  delete (doc as any)[RENDER_HOLD_KEY];
  delete (doc as any)[RENDER_HELD_KEY];
  takeDeferredRender(doc);
  delete (doc as any)[SEARCH_QUERY_KEY];
}
