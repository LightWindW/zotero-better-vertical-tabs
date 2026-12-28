/**
 * In-place row refresh helpers (extracted from uiRenderer.ts).
 *
 * These functions update EXISTING rows without rebuilding the categories DOM,
 * so CSS transitions (reader indicator fade, active highlight) and in-progress
 * interactions (drag, selection, hover card) survive: relative-time labels
 * (minute tick), the active row on tab selection, and the reader-loaded
 * indicator on reader load/release. renderEvents.ts calls them; nothing here
 * imports renderEvents/uiRenderer, so the dependency stays one-way.
 */

import { getOpenedPDFByTabId } from "../track/itemTracker";
import {
  getLoadedReaderTabIds,
  isShowReaderLoadedIndicatorEnabled,
} from "../track/readerRelease";
import { updateActiveCategoryHighlight } from "./categoryHighlight";
import { formatRowTime } from "./itemRow";

/**
 * Update the reader-loaded indicator class on existing tab rows without
 * rebuilding the whole categories DOM, so opacity transitions play smoothly.
 * The loaded set is snapshotted once per pass (O(N+R) instead of O(N×R)).
 */
export function updateReaderLoadedIndicators(doc: Document): void {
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
export function setReaderLoadedIndicatorForTab(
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
export function refreshRelativeTimes(doc: Document): void {
  doc.querySelectorAll(".vertical-tabs-item").forEach((el: Element) => {
    const row = el as HTMLElement;
    const tabId = row.dataset.tabId;
    if (!tabId) return;
    const timeEl = row.querySelector(".vertical-tabs-item-time");
    if (!timeEl) return;
    const pdf = getOpenedPDFByTabId(tabId, doc);
    if (pdf) {
      timeEl.textContent = formatRowTime(pdf, doc);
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
export function updateActiveTabRow(doc: Document, tabId: string): void {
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
    const pdf = getOpenedPDFByTabId(tabId, doc);
    const timeEl = row.querySelector(".vertical-tabs-item-time");
    if (pdf && timeEl) {
      timeEl.textContent = formatRowTime(pdf, doc);
    }
    updateActiveCategoryHighlight(doc);
  };
  const win = doc.defaultView;
  state.frame = win ? win.requestAnimationFrame(addIncoming) : 0;
  if (!win) addIncoming();
}
