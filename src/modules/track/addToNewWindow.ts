/**
 * "Add to New Window" actions for VT context menus (Zotero 11 multi-window).
 *
 * All three actions open window B with `Zotero.openMainWindow({ sessionState })`
 * and let Zotero's own `Zotero_Tabs.restoreState()` create the native tabs:
 * - A fresh main window opened WITHOUT sessionState starts with a default
 *   "我的文库" library tab. Passing `sessionState.tabs` replaces that initial
 *   tab set entirely (`_loadPane()` skips `openInitialLibraryTab()` whenever
 *   `restoreState` creates tabs). For normal-tab and category moves we therefore
 *   prepend an unselected default "我的文库" library entry to `sessionTabs`,
 *   keeping B's library section present at the top of the sidebar while only
 *   the first migrated item tab is selected/loaded.
 * - `restoreState` adds `reader-unloaded` / `note-unloaded` / `library-unloaded`
 *   tabs and only passes `select: true` to `Zotero_Tabs.add()` for entries with
 *   `selected: true`. Setting `selected: true` ONLY on the first entry means only
 *   the first PDF loads; every other migrated tab stays lazy/unloaded.
 * - `__bvtLayoutData: createDefaultData()` in `sessionState` tells BVT's own
 *   startup layout loader that B's layout is an explicit fresh empty layout, so
 *   B never claims a persisted window slot or matches another window's record.
 * - After B's tabs are confirmed live in `Zotero_Tabs._tabs`, we map their new
 *   tabIds by `data.itemID` (in order, deduplicated), write B's VT sidebar
 *   layout once, and only then remove the migrated tabs from A (after A's
 *   exit animation, or via native library close so the library row fades out).
 *
 * Circular-dependency discipline: imported by `contextMenu.ts` and
 * `categoryManager.ts`. Never import `itemRow.ts`, `uiRenderer.ts` or
 * `libraryTabsSection.ts` here — render rebuilds go through the drag render
 * gate and the document's scheduled render handler, and library-tab rows sync
 * themselves via their native tab notifier/observer (which also drives the
 * row fade-out animation when A's library tab is closed).
 */

import {
  addCategoryAtTop,
  cleanStaleTabIds,
  createDefaultData,
  deleteCategory,
  insertItemsIntoCategoryAt,
  insertUncategorizedItemsAt,
  ItemTabEntry,
  VerticalTabsData,
} from "./dataStore";
import {
  commitWindowData,
  getData,
  getWindowLayoutSnapshot,
} from "./categoryManager";
import {
  getLiveOpenTabIds,
  getOpenedPDFs,
  getZoteroTabs,
  removeTabsFromTrackingSilently,
  scanOpenedTabs,
} from "./itemTracker";
import {
  setCategoryHandoffRenderHold,
  takeDeferredRender,
} from "../render/dragRenderGate";
import { animateTabsExit } from "../render/tabExit";
import { animateCategoryExit } from "../render/categoryExit";
import { clearTabSelection } from "../drag/multiSelect";
import { canCloseLibraryTab, isLibraryTabId } from "../utils/libraryTabs";
import { SIDEBAR_ID } from "../render/styles";

const WINDOW_OPEN_TIMEOUT_MS = 15000;
const WINDOW_POLL_INTERVAL_MS = 100;

/** Per-source-document re-entrancy guard (menu double-click / rapid re-trigger). */
const _inFlightDocs = new Set<Document>();

interface OriginItem {
  oldTabId: string;
  itemId: number;
}

interface MappedPair {
  itemId: number;
  oldTabId: string;
  newTabId: string;
}

interface ReadyWindow {
  win: any;
  doc: Document;
  ztabs: any;
}

interface OpenNewWindowOptions {
  sessionTabs: any[];
  expectedItemIds: number[];
  requireLibraryTab?: boolean;
}

function logError(error: unknown, context: string): void {
  try {
    Zotero.logError(new Error(`[BVT] ${context}: ${String(error)}`));
  } catch {
    // Logging must never break cleanup.
  }
}

function cloneJsonSafe<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function getMainWindowsSafe(): any[] {
  try {
    return (Zotero.getMainWindows?.() ?? []) as any[];
  } catch {
    return [];
  }
}

function isWindowAlive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  const win = doc.defaultView as (Window & { closed?: boolean }) | null;
  if (!win) return false;
  try {
    return !win.closed && !!doc.documentElement?.isConnected;
  } catch {
    return false;
  }
}

function findTab(ztabs: any, tabId: string): any | undefined {
  const tabs = ztabs?._tabs as any[] | undefined;
  return tabs?.find((t) => String(t?.id ?? "") === tabId);
}

function getLibraryTabIds(ztabs: any): string[] {
  const tabs = ztabs?._tabs as any[] | undefined;
  if (!tabs) return [];
  return tabs
    .filter((t) => isLibraryTabId(ztabs, String(t?.id ?? "")))
    .map((t) => String(t.id));
}

function unwrapWindow(raw: any): any {
  try {
    return raw?.wrappedJSObject ?? raw;
  } catch {
    return raw;
  }
}

function focusWindow(win: any): void {
  if (!win) return;
  try {
    // Gecko windowState: STATE_NORMAL = 1, STATE_MINIMIZED = 2.
    if (typeof win.windowState === "number" && win.windowState === 2) {
      win.windowState = 1;
    }
  } catch {
    // Ignore windowState access errors.
  }
  try {
    if (typeof win.focus === "function") win.focus();
  } catch {
    // Ignore focus denial.
  }
}

/**
 * True once Zotero's `_sessionPaneState` restore finished (or when this window
 * wasn't opened with a session state). `ZoteroPane.getState()` deliberately
 * returns `null` while `_sessionPaneStateRestored` is still false.
 */
function isSessionRestoreDone(win: any): boolean {
  try {
    const zp = win?.ZoteroPane;
    if (!zp || typeof zp.getState !== "function") return true;
    return zp.getState() !== null;
  } catch {
    return false;
  }
}

/** Check that every expected item occurrence is present among B's non-library tabs. */
function hasExpectedItemTabs(ztabs: any, expectedItemIds: number[]): boolean {
  if (!expectedItemIds.length) return true;
  const tabs = (ztabs?._tabs as any[] | undefined) ?? [];
  const remaining = new Map<number, number>();
  for (const id of expectedItemIds) {
    if (id) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }
  if (remaining.size === 0) return true;
  for (const tab of tabs) {
    const id = String(tab?.id ?? "");
    if (!id || isLibraryTabId(ztabs, id)) continue;
    const itemID = Number(tab?.data?.itemID) || 0;
    const left = remaining.get(itemID);
    if (left && left > 0) remaining.set(itemID, left - 1);
  }
  for (const left of remaining.values()) {
    if (left > 0) return false;
  }
  return true;
}

function isBWindowReady(
  win: any,
  options: OpenNewWindowOptions,
): { doc: Document; ztabs: any } | null {
  try {
    if (!win || win.closed) return null;
    const doc = win.document as Document | undefined;
    if (!doc) return null;
    const ztabs = win.Zotero_Tabs ?? getZoteroTabs(doc);
    if (!ztabs) return null;
    // BVT per-window layout initialized for THIS exact document, sidebar DOM
    // and render handler installed, and Zotero's sessionState restore done.
    if (getWindowLayoutSnapshot(doc) === undefined) return null;
    if (!doc.getElementById(SIDEBAR_ID)) return null;
    if (typeof (doc as any).__verticalTabsRenderHandler !== "function") {
      return null;
    }
    if (!isSessionRestoreDone(win)) return null;
    if (options.requireLibraryTab && getLibraryTabIds(ztabs).length < 1) {
      return null;
    }
    if (!hasExpectedItemTabs(ztabs, options.expectedItemIds)) {
      return null;
    }
    return { doc, ztabs };
  } catch {
    return null;
  }
}

/**
 * Open window B restoring `sessionState.tabs` natively and wait until both
 * Zotero's tab restoration and BVT's own sidebar init are complete. Returns
 * null on timeout without touching A's tabs or layout.
 */
async function openAndAwaitNewWindow(
  docA: Document,
  options: OpenNewWindowOptions,
): Promise<ReadyWindow | null> {
  const winA = docA.defaultView as any;
  const beforeWins = new Set<any>(getMainWindowsSafe());
  const geometry = {
    screenX: Number(winA?.screenX ?? 0) + 32,
    screenY: Number(winA?.screenY ?? 0) + 32,
    width: Number(winA?.outerWidth ?? 1200) || 1200,
    height: Number(winA?.outerHeight ?? 800) || 800,
  };

  let settings: any;
  try {
    settings = winA?.ZoteroPane?.getWindowSettings?.();
  } catch {
    settings = undefined;
  }

  const sessionState: Record<string, any> = {
    type: "pane",
    geometry,
    tabs: options.sessionTabs,
    __bvtLayoutData: createDefaultData(),
  };
  if (settings !== undefined) sessionState.settings = cloneJsonSafe(settings);

  let candidate: any = null;
  try {
    const raw = (Zotero as any).openMainWindow({ sessionState });
    candidate = unwrapWindow(raw);
  } catch (error) {
    logError(error, "openMainWindow failed");
    return null;
  }

  const deadline = Date.now() + WINDOW_OPEN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timerWin = docA.defaultView ?? (globalThis as unknown as Window);
      timerWin.setTimeout(resolve, WINDOW_POLL_INTERVAL_MS);
    });

    let matched: any = null;
    const allWins = getMainWindowsSafe();
    if (candidate) {
      matched = allWins.find(
        (w) =>
          w === candidate ||
          w === unwrapWindow(candidate) ||
          candidate === unwrapWindow(w) ||
          (w?.document && w.document === candidate?.document),
      );
    }
    if (!matched) {
      matched = allWins.find((w) => !beforeWins.has(w));
    }
    if (matched && isWindowAlive(matched.document)) {
      candidate = matched;
    } else if (!candidate) {
      continue;
    }

    const ready = isBWindowReady(candidate, options);
    if (ready) {
      focusWindow(candidate);
      return { win: candidate, doc: ready.doc, ztabs: ready.ztabs };
    }
  }

  logError(
    new Error("Timed out waiting for new window Zotero/BVT session init"),
    "openAndAwaitNewWindow",
  );
  return null;
}

/** Release the render gate and run one clean coalesced render on this doc. */
function releaseHoldAndScheduleRender(doc: Document): void {
  try {
    setCategoryHandoffRenderHold(doc, false);
  } catch {
    // Ignore.
  }
  try {
    takeDeferredRender(doc);
  } catch {
    // Ignore.
  }
  try {
    const schedule = (doc as any).__verticalTabsRenderHandler as
      | (() => void)
      | undefined;
    if (typeof schedule === "function") schedule();
  } catch (error) {
    logError(error, "schedule render after release");
  }
}

function buildItemEntries(
  doc: Document,
  tabIds: string[],
  options?: { onlyClosable?: boolean },
): OriginItem[] {
  const pdfs = getOpenedPDFs(doc);
  const liveIds = new Set(getLiveOpenTabIds(doc));
  const ztabs = getZoteroTabs(doc) as any;
  const result: OriginItem[] = [];
  const seen = new Set<string>();
  for (const tabId of tabIds) {
    if (!tabId || seen.has(tabId)) continue;
    if (liveIds.size > 0 && !liveIds.has(tabId)) continue;
    if (isLibraryTabId(ztabs, tabId)) continue;
    const srcTab = findTab(ztabs, tabId);
    if (options?.onlyClosable && (!srcTab || srcTab.closable === false)) {
      continue;
    }
    const pdf = pdfs.find((p) => p.tabId === tabId);
    let itemId = pdf?.itemId ?? 0;
    if (!itemId) {
      try {
        const tabInfo = ztabs?.getTabInfo?.(tabId);
        itemId = Number(tabInfo?.data?.itemID) || 0;
      } catch {
        // Ignore.
      }
    }
    if (!itemId && srcTab?.data?.itemID) {
      itemId = Number(srcTab.data.itemID) || 0;
    }
    if (!itemId) {
      const row = doc.querySelector<HTMLElement>(
        `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
      );
      itemId = Number(row?.dataset.itemId) || 0;
    }
    if (!itemId) continue;
    seen.add(tabId);
    result.push({ oldTabId: tabId, itemId });
  }
  return result;
}

/**
 * Build `sessionState.tabs` entries via Zotero's own `transfer` hooks so loaded
 * readers keep `primaryViewState` (current page) and titles/states survive.
 * `selected` is true ONLY on the first entry: only that PDF is loaded.
 */
function buildItemSessionTabs(sourceZtabs: any, origin: OriginItem[]): any[] {
  return origin.map((entry, index) => {
    const srcTab = findTab(sourceZtabs, entry.oldTabId);
    const rawType = String(srcTab?.type || "reader");
    const contentType = rawType.split("-")[0] || "reader";
    let transferred: any = null;
    try {
      const hook = sourceZtabs?.tabHooks?.transfer?.[contentType];
      if (typeof hook === "function") {
        // Bind `this` to Zotero_Tabs (transfer.library calls this._captureLibraryTabState).
        transferred = hook.call(sourceZtabs, srcTab);
      }
    } catch (error) {
      logError(error, `transfer hook failed for tab ${entry.oldTabId}`);
    }

    const type =
      typeof transferred?.type === "string" && transferred.type
        ? transferred.type
        : contentType;
    const title =
      typeof transferred?.title === "string" && transferred.title
        ? transferred.title
        : String(srcTab?.title || "");
    const data =
      transferred?.data && typeof transferred.data === "object"
        ? cloneJsonSafe(transferred.data)
        : { itemID: entry.itemId };
    if (!data.itemID) data.itemID = entry.itemId;

    return {
      type,
      title,
      data,
      selected: index === 0,
      pinned: !!srcTab?.pinned,
    };
  });
}

/**
 * Default "我的文库" library entry for B's sessionState.tabs. Unselected so the
 * first migrated PDF still loads first, and `library-unloaded` keeps its view
 * lazy until the user clicks it. `title` uses Zotero's root-library label.
 */
function buildDefaultLibrarySessionTab(): Record<string, any> {
  let title = "";
  try {
    title = String(Zotero.getString("pane.collections.library") || "");
  } catch {
    title = "";
  }
  return {
    type: "library",
    title,
    // Zotero renders native library tab icons from `tab.data.icon` (CSSIcon).
    // Without it the native `.tab-icon` is an empty node and so is the clone
    // in the VT sidebar. `library` is Zotero's own default user-library icon.
    data: { icon: "library" },
    selected: false,
    pinned: false,
  };
}

/**
 * Match B's restored non-library tabs to `origin` in order, consuming each B
 * tabId once (handles duplicate itemIDs and pinned-tab native reordering).
 */
function mapMovedPairsInB(
  docB: Document,
  targetZtabs: any,
  origin: OriginItem[],
): MappedPair[] {
  const liveIds = new Set(getLiveOpenTabIds(docB));
  const candidates = ((targetZtabs?._tabs as any[]) ?? [])
    .map((t) => ({
      id: String(t?.id ?? ""),
      itemID: Number(t?.data?.itemID) || 0,
      library: isLibraryTabId(targetZtabs, String(t?.id ?? "")),
    }))
    .filter((c) => c.id && c.itemID && !c.library && liveIds.has(c.id));

  const claimed = new Set<string>();
  const pairs: MappedPair[] = [];
  for (const entry of origin) {
    const hit = candidates.find(
      (c) => !claimed.has(c.id) && c.itemID === entry.itemId,
    );
    if (!hit) continue;
    claimed.add(hit.id);
    pairs.push({
      itemId: entry.itemId,
      oldTabId: entry.oldTabId,
      newTabId: hit.id,
    });
  }
  return pairs;
}

/**
 * Write B's sidebar layout with the mapped B tabIds (holding renders so B's
 * sidebar appears with the finished layout in one pass), then release and
 * render B.
 */
async function commitTargetLayout(
  docB: Document,
  buildTargetData: (
    dataB: VerticalTabsData,
    moved: ItemTabEntry[],
  ) => VerticalTabsData,
  origin: OriginItem[],
): Promise<MappedPair[]> {
  let holdB = false;
  try {
    setCategoryHandoffRenderHold(docB, true);
    holdB = true;
    await scanOpenedTabs(docB).catch(() => {});

    const pairs = mapMovedPairsInB(docB, getZoteroTabs(docB), origin);
    const liveInB = new Set(getLiveOpenTabIds(docB));
    const moved: ItemTabEntry[] = pairs
      .filter((p) => liveInB.has(p.newTabId))
      .map((p) => ({ itemId: p.itemId, tabId: p.newTabId }));
    const baseB = getWindowLayoutSnapshot(docB) ?? createDefaultData();
    const nextB = buildTargetData(baseB, moved);
    await commitWindowData(docB, nextB, { syncNativeOrder: true });
    return pairs;
  } finally {
    if (holdB) releaseHoldAndScheduleRender(docB);
  }
}

/** Close specific native tabs in A that are confirmed restored in B. */
function closeSourceTabsNow(docA: Document, oldTabIds: string[]): string[] {
  const sourceZtabs = getZoteroTabs(docA) as any;
  if (!sourceZtabs) return [];
  for (const id of oldTabIds) {
    try {
      const tab = findTab(sourceZtabs, id);
      if (!tab || tab.closable === false) continue;
      sourceZtabs.close(id, {
        skipHistory: true,
        skipFocus: true,
        skipWindowClose: true,
      });
    } catch (error) {
      logError(error, `close source tab ${id} failed`);
    }
  }
  const liveNow = new Set(getLiveOpenTabIds(docA));
  const departed = oldTabIds.filter((id) => !liveNow.has(id));
  if (departed.length) {
    removeTabsFromTrackingSilently(departed, docA);
  }
  return departed;
}

async function commitSourceLayoutAfterClose(
  docA: Document,
  candidateOldIds: string[],
  categoryIdInA?: string,
): Promise<void> {
  closeSourceTabsNow(docA, candidateOldIds);
  const liveIdsA = new Set(getLiveOpenTabIds(docA));
  let nextA = cleanStaleTabIds(
    getWindowLayoutSnapshot(docA) ?? getData(docA),
    liveIdsA,
  );
  if (categoryIdInA) {
    const catInA = nextA.categories.find((c) => c.id === categoryIdInA);
    // Delete the shell once all its tabs moved (or it was already empty).
    if (catInA && catInA.tabIds.length === 0) {
      nextA = deleteCategory(nextA, categoryIdInA);
    }
  }
  clearTabSelection(docA);
  await commitWindowData(docA, nextA, { syncNativeOrder: true });
}

/**
 * Play A's collapse/fade exit BEFORE closing A's native tabs and committing
 * A's cleaned layout, holding A renders across the animation so the exiting
 * rows are never rebuilt mid-flight. Hold is always released once.
 */
async function animateAndCommitSourceExit(
  docA: Document,
  pairs: MappedPair[],
  allOriginOldIds: string[],
  categoryIdInA?: string,
): Promise<void> {
  const closeIds = pairs.map((p) => p.oldTabId);
  if (!isWindowAlive(docA)) return;
  // Only collapse the whole category wrapper when everything in it (or its
  // empty shell) is moving; otherwise collapse just the departing rows.
  const wholeCategory =
    !!categoryIdInA && closeIds.length === allOriginOldIds.length;
  const candidateIds = closeIds;

  setCategoryHandoffRenderHold(docA, true);
  try {
    await new Promise<void>((resolve) => {
      let started = false;
      let watchdog: any = null;
      const win = docA.defaultView ?? (globalThis as any);
      const finish = () => {
        if (started) return;
        started = true;
        if (watchdog !== null && win?.clearTimeout) {
          win.clearTimeout(watchdog);
        }
        if (!isWindowAlive(docA)) {
          resolve();
          return;
        }
        void commitSourceLayoutAfterClose(docA, candidateIds, categoryIdInA)
          .catch((error) =>
            logError(error, "commit source layout after close failed"),
          )
          .finally(() => resolve());
      };
      if (win?.setTimeout) {
        watchdog = win.setTimeout(() => finish(), 1200);
      }
      try {
        if (wholeCategory && categoryIdInA) {
          animateCategoryExit(docA, categoryIdInA, finish);
        } else {
          animateTabsExit(docA, candidateIds, finish);
        }
      } catch (error) {
        logError(error, "source exit animation failed");
        finish();
      }
    });
  } finally {
    releaseHoldAndScheduleRender(docA);
  }
}

/**
 * Move normal tabs (single tab or multi-select) from window A to a new window B.
 * Only the first tab (in sidebar visual order) is selected and loads its PDF;
 * all others are restored as unloaded tabs in B. A closes its originals after
 * B is confirmed and the exit animation finishes.
 */
export async function moveItemsToNewWindow(
  docA: Document,
  tabIds: string[],
): Promise<void> {
  if (!isWindowAlive(docA) || _inFlightDocs.has(docA)) return;
  const origin = buildItemEntries(docA, tabIds, { onlyClosable: true });
  if (!origin.length) return;
  const sourceZtabs = getZoteroTabs(docA) as any;
  const sessionTabs = [
    buildDefaultLibrarySessionTab(),
    ...buildItemSessionTabs(sourceZtabs, origin),
  ];

  _inFlightDocs.add(docA);
  try {
    const target = await openAndAwaitNewWindow(docA, {
      sessionTabs,
      expectedItemIds: origin.map((o) => o.itemId),
      requireLibraryTab: true,
    });
    if (!target || !isWindowAlive(docA)) return;

    const pairs = await commitTargetLayout(
      target.doc,
      (dataB, moved) => insertUncategorizedItemsAt(dataB, moved, null),
      origin,
    );
    if (!pairs.length) {
      logError(
        new Error("No migrated item tabs were confirmed in new window"),
        "moveItemsToNewWindow",
      );
      return;
    }

    await animateAndCommitSourceExit(
      docA,
      pairs,
      origin.map((o) => o.oldTabId),
    );
    if (isWindowAlive(target.doc)) focusWindow(target.win);
  } catch (error) {
    logError(error, "moveItemsToNewWindow failed");
  } finally {
    _inFlightDocs.delete(docA);
  }
}

/**
 * Move a whole category from window A to a new window B (recreated at the top
 * of B's sidebar with its name, color and collapsed state). Only B's first
 * tab loads its PDF; A's original category plays the category exit animation
 * and is deleted once its tabs are closed.
 */
export async function moveCategoryToNewWindow(
  docA: Document,
  categoryId: string,
): Promise<void> {
  if (!isWindowAlive(docA) || _inFlightDocs.has(docA)) return;
  const dataA = getWindowLayoutSnapshot(docA) ?? getData(docA);
  const category = dataA.categories.find((c) => c.id === categoryId);
  if (!category) return;
  const origin = buildItemEntries(docA, category.tabIds, {
    onlyClosable: true,
  });
  const meta = {
    name: category.name,
    color: category.color,
    collapsed: category.collapsed,
  };
  const sourceZtabs = getZoteroTabs(docA) as any;
  const sessionTabs = [
    buildDefaultLibrarySessionTab(),
    ...buildItemSessionTabs(sourceZtabs, origin),
  ];

  _inFlightDocs.add(docA);
  try {
    const target = await openAndAwaitNewWindow(docA, {
      sessionTabs,
      expectedItemIds: origin.map((o) => o.itemId),
      requireLibraryTab: true,
    });
    if (!target || !isWindowAlive(docA)) return;

    const pairs = await commitTargetLayout(
      target.doc,
      (dataB, moved) => {
        const { data: addedData, categoryId: newCatId } = addCategoryAtTop(
          dataB,
          meta.name,
        );
        const withMeta: VerticalTabsData = {
          ...addedData,
          categories: addedData.categories.map((c) =>
            c.id === newCatId
              ? {
                  ...c,
                  ...(meta.color !== undefined ? { color: meta.color } : {}),
                  ...(meta.collapsed !== undefined
                    ? { collapsed: meta.collapsed }
                    : {}),
                }
              : c,
          ),
        };
        return insertItemsIntoCategoryAt(withMeta, newCatId, moved, null);
      },
      origin,
    );

    // For a non-empty category, never delete A's shell when nothing reached B.
    if (origin.length > 0 && pairs.length === 0) {
      logError(
        new Error("No category tabs were confirmed in new window"),
        "moveCategoryToNewWindow",
      );
      return;
    }

    await animateAndCommitSourceExit(
      docA,
      pairs,
      origin.map((o) => o.oldTabId),
      categoryId,
    );
    if (isWindowAlive(target.doc)) focusWindow(target.win);
  } catch (error) {
    logError(error, "moveCategoryToNewWindow failed");
  } finally {
    _inFlightDocs.delete(docA);
  }
}

/**
 * Move a library tab into a new window B from its context menu (only duplicate
 * and keep the original in A when A has fewer than 2 library tabs or the tab
 * is non-closable).
 *
 * B restores the target library tab directly from `sessionState` (preserving
 * `state`, `icon`, `title` and `data.unpinned`, so Zotero's `libraryView.load`
 * opens the exact collection/search view and never a default "我的文库").
 * Only after that tab is confirmed live in B do we close A's original (when
 * movable), which `libraryTabsSection` removes with its native row fade-out.
 */
export async function moveLibraryTabToNewWindow(
  docA: Document,
  libTabId: string,
): Promise<void> {
  if (!isWindowAlive(docA) || _inFlightDocs.has(docA)) return;
  const sourceZtabs = getZoteroTabs(docA) as any;
  if (!sourceZtabs || !isLibraryTabId(sourceZtabs, libTabId)) return;
  const srcTab = findTab(sourceZtabs, libTabId);
  if (!srcTab) return;

  try {
    sourceZtabs._captureLibraryTabState?.(srcTab);
  } catch {
    // Fall back to the last saved tab.data.state.
  }

  let transferred: any = null;
  try {
    const hook = sourceZtabs?.tabHooks?.transfer?.library;
    if (typeof hook === "function")
      transferred = hook.call(sourceZtabs, srcTab);
  } catch (error) {
    logError(error, "library transfer hook failed");
  }

  const title: string =
    (typeof transferred?.title === "string" && transferred.title) ||
    srcTab.title ||
    "";
  const baseData =
    transferred?.data && typeof transferred.data === "object"
      ? cloneJsonSafe(transferred.data)
      : {};
  const data: Record<string, any> = {
    ...baseData,
    icon: baseData.icon ?? srcTab.data?.icon,
    state:
      baseData.state !== undefined
        ? baseData.state
        : srcTab.data?.state !== undefined
          ? cloneJsonSafe(srcTab.data.state)
          : undefined,
  };

  const pinned = !!srcTab.pinned;
  if (pinned) {
    delete data.unpinned;
  } else {
    // Preserve Zotero's unpinned marker on restore.
    data.unpinned = true;
  }
  // Keep an explicit icon even for `library-unloaded` sources that never
  // opened a view (Zotero only fills `data.icon` in `_update` for live views).
  if (data.icon === undefined) data.icon = "library";
  if (data.state === undefined) delete data.state;

  const libCountA = getLibraryTabIds(sourceZtabs).length;
  const closableInA =
    canCloseLibraryTab(sourceZtabs, libTabId, libCountA) &&
    srcTab.closable !== false;
  // Moving to a new window removes A's original row (including pinned library
  // tabs — Zotero's raw `tab.closable` stays true for pinned library tabs and
  // `ztabs.close` accepts them as long as A keeps another library tab).
  const keepInA = !closableInA;

  const sessionTab = {
    type: "library",
    title,
    data,
    selected: true,
    pinned,
  };

  _inFlightDocs.add(docA);
  try {
    const target = await openAndAwaitNewWindow(docA, {
      sessionTabs: [sessionTab],
      expectedItemIds: [],
      requireLibraryTab: true,
    });
    if (!target) return;

    const { win: winB, doc: docB, ztabs: targetZtabs } = target;
    const targetLibIds = getLibraryTabIds(targetZtabs).filter(
      (id) => !!findTab(targetZtabs, id),
    );
    const targetLibId = targetLibIds[0] || null;
    if (!targetLibId || !findTab(targetZtabs, targetLibId)) {
      logError(
        new Error("Target library tab was not created in new window"),
        "moveLibraryTabToNewWindow",
      );
      return;
    }

    try {
      targetZtabs.select?.(targetLibId);
    } catch {
      // Ignore selection errors.
    }

    // Target tab confirmed in B: now remove A's original when moving (the
    // library section's own sync animates the row height/opacity to 0).
    if (!keepInA && isWindowAlive(docA)) {
      try {
        const stillInA = findTab(sourceZtabs, libTabId);
        const currentLibCountA = getLibraryTabIds(sourceZtabs).length;
        if (
          stillInA &&
          stillInA.closable !== false &&
          canCloseLibraryTab(sourceZtabs, libTabId, currentLibCountA)
        ) {
          sourceZtabs.close(libTabId, {
            skipHistory: true,
            skipFocus: true,
            skipWindowClose: true,
          });
        }
      } catch (error) {
        logError(error, "close source library tab failed");
      }
      // Re-assert removal if the tab still lingered in `_tabs` (e.g. a native
      // listener vetoed or deferred it), and let native notifier/observer sync.
      const checkTimer = docA.defaultView?.setTimeout(() => {
        if (!isWindowAlive(docA)) return;
        try {
          if (
            findTab(sourceZtabs, libTabId) &&
            getLibraryTabIds(sourceZtabs).length >= 2
          ) {
            const tab = findTab(sourceZtabs, libTabId);
            if (tab && tab.closable !== false) {
              sourceZtabs.close(libTabId, {
                skipHistory: true,
                skipFocus: true,
                skipWindowClose: true,
              });
            }
          }
        } catch (error) {
          logError(error, "retry close source library tab failed");
        }
      }, 400);
      void checkTimer;
    }

    if (isWindowAlive(docB)) focusWindow(winB);
  } catch (error) {
    logError(error, "moveLibraryTabToNewWindow failed");
  } finally {
    _inFlightDocs.delete(docA);
  }
}
