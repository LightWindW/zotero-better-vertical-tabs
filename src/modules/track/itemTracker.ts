import { config } from "../../../package.json";
import { dispatchVtEvent } from "../core/events";
import { getItemDisplayTitle } from "../utils/itemTitle";
import {
  clearReleasedReaderState,
  markReaderRestored,
  restoreReaderForTab,
  waitForReaderLoaded,
} from "./readerRelease";
import {
  isReaderRestoreInProgress,
  markPendingSyncTabOrder,
} from "./orderSyncControl";
import { saveLastReadTimes, type VerticalTabsData } from "./dataStore";
import { scheduleZoteroSessionSave } from "./windowSessionOrder";
import type { ItemTabEntry } from "./dataStore";
import {
  clearItemInfoCache,
  invalidateItemInfo,
} from "../render/itemInfoCache";
import { isLibraryTabId } from "../utils/libraryTabs";

export interface OpenedPDF {
  itemId: number;
  parentItemId?: number;
  parentItemType?: string;
  tabId: string;
  type: string;
  title: string;
  openedAt: number;
  /**
   * True for tabs opened after startup restoration has completed. These tabs
   * must never be auto-matched to previous categories by itemId.
   */
  isNew?: boolean;
  /**
   * True when the PDF reader resources for this tab have been released
   * to free memory, but the native Zotero tab is still open.
   */
  readerReleased?: boolean;
}

function vtLog(msg: string): void {
  Zotero.logError(new Error("[BVT-tracker] " + msg));
}

let _notifierID: string | null = null;
let _itemNotifierID: string | null = null;

/**
 * Zotero 11 multi-window: open tabs, selection and startup-restore progress
 * belong to ONE main window. Keyed by Document (stable per window and shared
 * with every DOM/event caller); created lazily so startup scans work before
 * or without startTracking().
 */
interface TrackerWindowState {
  doc: Document;
  openedPDFs: OpenedPDF[];
  selectedTabId: string;
  startupRestoreDone: boolean;
  pendingClosedTabIds: Set<string>;
  syncTabOrderTimer: ReturnType<typeof setTimeout> | null;
}

const _windowStates = new Map<Document, TrackerWindowState>();
const _trackingDocs = new Set<Document>();

const WINDOW_ID_FALLBACK_KEY = "__vtFallbackWindowID";
let _fallbackWindowIDCounter = 0;

/** Stable identifier of a main window (`Zotero_Tabs.windowID` on Zotero 11+). */
export function getWindowID(win: Window): string {
  const rawWindowID = (win as any)?.Zotero_Tabs?.windowID;
  if (typeof rawWindowID === "string" && rawWindowID) {
    return rawWindowID;
  }
  const anyWin = win as unknown as Record<string, unknown>;
  if (typeof anyWin[WINDOW_ID_FALLBACK_KEY] !== "string") {
    _fallbackWindowIDCounter += 1;
    anyWin[WINDOW_ID_FALLBACK_KEY] = `win-fallback-${Date.now()}-${_fallbackWindowIDCounter}`;
  }
  return anyWin[WINDOW_ID_FALLBACK_KEY] as string;
}

function resolveTargetDoc(
  target?: Document | Window | null,
): Document | undefined {
  if (!target) return getMainWindows()[0]?.document;
  if ((target as Document).nodeType !== 9) {
    const doc = (target as Window).document;
    if (doc) return doc;
  }
  return target as Document;
}

function getWindowState(doc: Document): TrackerWindowState {
  let state = _windowStates.get(doc);
  if (!state) {
    state = {
      doc,
      openedPDFs: [],
      selectedTabId: "",
      startupRestoreDone: false,
      pendingClosedTabIds: new Set<string>(),
      syncTabOrderTimer: null,
    };
    _windowStates.set(doc, state);
  }
  return state;
}

function getTargetStates(doc?: Document): TrackerWindowState[] {
  if (doc) return [getWindowState(doc)];
  if (_windowStates.size > 0) return Array.from(_windowStates.values());
  const fallbackDoc = getMainWindows()[0]?.document;
  return fallbackDoc ? [getWindowState(fallbackDoc)] : [];
}

function getAllLiveOpenTabIds(): Set<string> {
  const ids = new Set<string>();
  for (const win of getMainWindows()) {
    for (const id of getLiveOpenTabIds(win.document)) ids.add(id);
  }
  return ids;
}

/** Find the document of the window that owns a given tab ID. */
export function getDocForTabId(tabId: string): Document | undefined {
  if (!tabId) return undefined;
  for (const [doc, state] of _windowStates) {
    if (state.openedPDFs.some((p) => p.tabId === tabId)) return doc;
  }
  for (const win of getMainWindows()) {
    const internal = (win as any)?.Zotero_Tabs?._tabs as any[] | undefined;
    if (internal?.some((t) => String(t.id ?? "") === tabId)) return win.document;
  }
  return undefined;
}

/**
 * Resolve which main window a Zotero tab notifier event belongs to.
 * Zotero 11 attaches `{ [tabId]: { windowID } }` in extraData; fall back to
 * tracked ownership / live _tabs scans for older versions and mocks.
 */
function resolveDocForTabEvent(
  tabId: string,
  extraData?: Record<string, any>,
): Document | undefined {
  const wins = getMainWindows();
  const windowID = extraData?.[tabId]?.windowID as string | undefined;
  if (windowID) {
    const byWindowID = wins.find(
      (w) => (w as any).Zotero_Tabs?.windowID === windowID,
    );
    if (byWindowID) return byWindowID.document;
    // Explicit windowID belongs to an unknown/closing window: never fall back
    // to another window and accidentally mutate its sidebar state.
    return undefined;
  }
  for (const [doc, state] of _windowStates) {
    if (state.openedPDFs.some((p) => p.tabId === tabId)) return doc;
  }
  for (const win of wins) {
    const internal = (win as any)?.Zotero_Tabs?._tabs as any[] | undefined;
    if (internal?.some((t) => String(t.id ?? "") === tabId)) return win.document;
  }
  return wins[0]?.document;
}

let _lastReadTimes: Record<string, number> = {};
let _lastReadItemIds: Record<string, number> = {};
let _itemReadTimes: Record<string, number> = {};
/**
 * Times belonging to tabs from the previous Zotero session. Zotero can emit
 * the tab-added notification after our startup retry loop, with a new tabId;
 * keep these itemId candidates so a late session-restored tab does not look
 * like a newly opened tab and get a Date.now() timestamp.
 */
let _startupItemReadTimes = new Map<
  number,
  Array<{ tabId: string; time: number }>
>();
let _saveLastReadTimesTimer: ReturnType<typeof setTimeout> | null = null;
const SAVE_LAST_READ_TIMES_DELAY_MS = 1000;

/** Tab IDs close-flush timer (pending sets live per window in _windowStates). */
let _pendingClosedFlushTimer: ReturnType<typeof setTimeout> | null = null;
const PENDING_CLOSED_FLUSH_DELAY_MS = 100;

/**
 * 三份 lastReadTimes 记录是一个持久化单元（dataStore.saveLastReadTimes 一次写
 * 三个字段），只写其中一两处的手工同步会留下「有 tab 时间但没有 itemId」或
 * 「同一 item 的时间不一致」的脏状态。下面的 helper 是唯一的三映射写入通道。
 */
/** 记录 (tabId → itemId, time)：三份映射同步写，itemReadTimes 取 merge-max。 */
function rememberLastReadTime(
  tabId: string,
  itemId: number,
  time: number,
): void {
  _lastReadTimes[tabId] = time;
  _lastReadItemIds[tabId] = itemId;
  _itemReadTimes[itemId] = Math.max(_itemReadTimes[itemId] ?? 0, time);
}

/**
 * 忘掉一个 tabId 的 tab 级记录。itemReadTimes 不在这里删：它按 item 共享，
 * 是否清除取决于「还有没有别的标签指向同一个 item」（见 forgetClosedTabTime）。
 */
function forgetTabTime(tabId: string): void {
  delete _lastReadTimes[tabId];
  delete _lastReadItemIds[tabId];
}

export function getMainWindows(): Window[] {
  return Zotero.getMainWindows();
}

export function markStartupRestoreDone(doc?: Document): void {
  const liveTabIds = getAllLiveOpenTabIds();
  for (const tabId of Object.keys(_lastReadTimes)) {
    if (liveTabIds.has(tabId)) continue;
    forgetTabTime(tabId);
  }
  // Every item tab shown in the sidebar needs a persisted timestamp, even if
  // it had no history in the previous JSON (for example, a tab opened before
  // the initial-time persistence was added). During startup handleTabAdded
  // deliberately keeps such timestamps provisional so they cannot overwrite
  // an old timestamp that is still waiting to be migrated by itemId.
  for (const state of getTargetStates(doc)) {
    state.startupRestoreDone = true;
    for (const pdf of state.openedPDFs) {
      if (!liveTabIds.has(pdf.tabId)) continue;
      const storedTime = Math.max(
        _lastReadTimes[pdf.tabId] ?? 0,
        _itemReadTimes[pdf.itemId] ?? 0,
      );
      const time = storedTime || pdf.openedAt || Date.now();
      pdf.openedAt = time;
      rememberLastReadTime(pdf.tabId, pdf.itemId, time);
    }
  }
  // Keep itemReadTimes across the startup boundary. Zotero can restore a tab
  // after this point; deleting an item record here made that late tab look
  // newly opened and reset its label to "just now". Records are removed by
  // the normal tab-close path once a tab is actually closed.
  debouncedSaveLastReadTimes();
}

/**
 * Merge persisted times into memory, keeping the NEWEST timestamp per tabId.
 *
 * This used to be a wholesale replace of the in-memory map. The startup
 * retry loop re-invokes it with the `_data.lastReadTimes` field, which lags
 * behind memory — a replace wiped times that tab selections had written
 * between two restore passes (one of the "times reset to just now after
 * restart" failure modes). Merge-max is safe for the old→new tabId
 * migration because startup-restored tabs never get a fresh timestamp
 * written before the migration runs (see handleTabAdded).
 */
export function loadLastReadTimes(times: Record<string, number>): void {
  for (const [tabId, time] of Object.entries(times)) {
    if (typeof time !== "number") continue;
    const existing = _lastReadTimes[tabId];
    if (existing === undefined || time > existing) {
      _lastReadTimes[tabId] = time;
    }
  }
}

export function getLastReadTimes(): Record<string, number> {
  return { ..._lastReadTimes };
}

export function getLastReadItemIds(): Record<string, number> {
  return { ..._lastReadItemIds };
}

export function getItemReadTimes(): Record<string, number> {
  return { ..._itemReadTimes };
}

/**
 * 三份 lastReadTimes 记录的一致快照（均为浅拷贝）。
 *
 * 持久化与测试都从这里一次取全，避免三处 getter 各取一次快照（写入磁盘时
 * 三份记录必须属于同一时刻，否则 JSON 里会出现互相矛盾的映射）。
 */
export function getLastReadTimesSnapshot(): {
  lastReadTimes: Record<string, number>;
  lastReadItemIds: Record<string, number>;
  itemReadTimes: Record<string, number>;
} {
  return {
    lastReadTimes: getLastReadTimes(),
    lastReadItemIds: getLastReadItemIds(),
    itemReadTimes: getItemReadTimes(),
  };
}

/** Match by stable item identity, independently of session tab IDs. */
export function matchLastReadTime(itemId: number): number | undefined {
  return _itemReadTimes[itemId];
}

export function loadStartupReadTimeCandidates(data: VerticalTabsData): void {
  // Startup retries can run after a tab has already been opened and stamped.
  // Merge persisted values instead of replacing the live map, otherwise a
  // retry reading the still-old `_data` snapshot can roll a newer in-memory
  // time back to the old value (or to zero when the field is absent).
  for (const [itemId, time] of Object.entries(data.itemReadTimes ?? {})) {
    if (!Number.isFinite(time)) continue;
    _itemReadTimes[itemId] = Math.max(_itemReadTimes[itemId] ?? 0, time);
  }
  const candidates = new Map<number, Array<{ tabId: string; time: number }>>();
  const seenTabIds = new Set<string>();
  // Seed with candidates already collected from other windows (multi-window
  // startup calls this once per window's restored data).
  for (const list of _startupItemReadTimes.values()) {
    for (const item of list) seenTabIds.add(item.tabId);
  }
  const add = (itemId: number | undefined, tabId: string | undefined) => {
    if (!itemId || !tabId || seenTabIds.has(tabId)) return;
    const time = data.lastReadTimes?.[tabId];
    if (typeof time !== "number" || !Number.isFinite(time)) return;
    seenTabIds.add(tabId);
    _lastReadItemIds[tabId] = itemId;
    _itemReadTimes[itemId] = Math.max(_itemReadTimes[itemId] ?? 0, time);
    const times = candidates.get(itemId);
    if (times) times.push({ tabId, time });
    else candidates.set(itemId, [{ tabId, time }]);
  };

  // Prefer identities persisted with the times. Category/order data is only
  // a compatibility fallback for older files that still have matching IDs.
  for (const [tabId, itemId] of Object.entries(data.lastReadItemIds ?? {})) {
    add(itemId, tabId);
  }

  for (const category of data.categories ?? []) {
    for (let i = 0; i < category.tabIds.length; i++) {
      add(category.itemIds[i], category.tabIds[i]);
    }
  }
  for (let i = 0; i < data.uncategorizedOrder.length; i++) {
    add(data.uncategorizedItemIds[i], data.uncategorizedOrder[i]);
  }

  for (const [itemId, list] of candidates) {
    const existing = _startupItemReadTimes.get(itemId);
    if (existing) existing.push(...list);
    else _startupItemReadTimes.set(itemId, list);
  }
  // Keep legacy tab-keyed values until the data store can associate them with
  // a live item. A delayed Zotero restore may provide that association after
  // this scan; deleting them here would make recovery impossible.
}

function takeStartupReadTime(
  itemId: number,
  targetTabId: string,
  preferredTime?: number,
): number | undefined {
  const times = _startupItemReadTimes.get(itemId);
  if (!times?.length) return undefined;
  const index =
    preferredTime === undefined
      ? 0
      : times.findIndex((candidate) => candidate.time === preferredTime);
  if (index < 0) return undefined;
  const [candidate] = times.splice(index, 1);
  if (times.length === 0) _startupItemReadTimes.delete(itemId);
  if (candidate.tabId !== targetTabId) {
    forgetTabTime(candidate.tabId);
  }
  return candidate.time;
}

/**
 * 把三份 in-memory 记录作为一次写盘（全模块唯一的 saveLastReadTimes 调用点）。
 * 走 getLastReadTimesSnapshot 保证三份记录取自同一时刻。
 */
function persistLastReadTimes(): void {
  const { lastReadTimes, lastReadItemIds, itemReadTimes } =
    getLastReadTimesSnapshot();
  void saveLastReadTimes(lastReadTimes, lastReadItemIds, itemReadTimes);
}

function debouncedSaveLastReadTimes(): void {
  if (_saveLastReadTimesTimer) {
    clearTimeout(_saveLastReadTimesTimer);
  }
  _saveLastReadTimesTimer = setTimeout(() => {
    _saveLastReadTimesTimer = null;
    persistLastReadTimes();
  }, SAVE_LAST_READ_TIMES_DELAY_MS);
}

/**
 * Force a pending debounced `lastReadTimes` write now.
 *
 * Close paths are debounced (a batch of tab closes must cost one disk write),
 * so shutdown/unload — and tests asserting persisted state — call this instead
 * of waiting for the timer.
 */
export function flushPendingLastReadTimesSave(): void {
  if (!_saveLastReadTimesTimer) return;
  clearTimeout(_saveLastReadTimesTimer);
  _saveLastReadTimesTimer = null;
  persistLastReadTimes();
}

export function setLastReadTime(tabId: string, time: number): void {
  const itemId = _lastReadItemIds[tabId];
  if (itemId) {
    // 三份映射一次写全（itemReadTimes 用 merge-max，与 loadLastReadTimes 的
    // merge-max 语义一致）；所有调用方传入的时间都 ≥ 已存值，故与原来的直接
    // 赋值等价，只是不再散落成三处手工同步。
    rememberLastReadTime(tabId, itemId, time);
    for (const state of _windowStates.values()) {
      for (const pdf of state.openedPDFs) {
        if (pdf.itemId !== itemId) continue;
        pdf.openedAt = time;
        _lastReadTimes[pdf.tabId] = time;
      }
    }
  } else {
    _lastReadTimes[tabId] = time;
  }
  debouncedSaveLastReadTimes();
}

function isItemOpenInAnyWindow(itemId: number): boolean {
  for (const state of _windowStates.values()) {
    if (state.openedPDFs.some((pdf) => pdf.itemId === itemId)) return true;
  }
  return false;
}

function forgetClosedTabTime(tabId: string): void {
  const itemId = _lastReadItemIds[tabId];
  forgetTabTime(tabId);
  if (!itemId || isItemOpenInAnyWindow(itemId)) return;
  delete _itemReadTimes[itemId];
  _startupItemReadTimes.delete(itemId);
  for (const [id, storedItemId] of Object.entries(_lastReadItemIds)) {
    if (storedItemId !== itemId) continue;
    forgetTabTime(id);
  }
}

export function removeLastReadTime(tabId: string): void {
  forgetClosedTabTime(tabId);
  // Close paths used to persist immediately: saveLastReadTimes() is a full
  // readData() + writeData() cycle, so closing N tabs (one close notifier per
  // tab, all flushed by the same 100ms timer) meant N read+write cycles. The
  // shared 1s debounce folds a whole batch into one disk write;
  // stopTracking() still force-flushes a pending write on shutdown/unload, so
  // nothing is lost when the plugin stops.
  debouncedSaveLastReadTimes();
}

/**
 * Synchronously stop tracking the given tabs WITHOUT dispatching
 * tab-closed events.
 *
 * Used by category deletion and by every VT-internal close commit (×,
 * middle-click, context menu, close-others): the exit animation has already
 * finished when this runs, so the closed rows must not come back. Dispatching
 * pdfs-changed here is safe — the tabs are already out of _openedPDFs, so the
 * re-render cannot resurrect them (the flash-back this silence was designed
 * to prevent came from re-rendering BEFORE removal). The re-render is also
 * what refreshes category header counts: tab selection no longer triggers
 * full re-renders (active-changed targeted update), so without this dispatch
 * nothing would update the count. Category data itself is left untouched;
 * the next normal persist writes the cleaned state, and the 100ms
 * close-flush finds nothing to remove and skips its own dispatches.
 * lastReadTimes are cleaned here and written through the shared 1s debounce, so
 * a whole batch (close-others can be many tabs) ends up as one disk write.
 */
export function removeTabsFromTrackingSilently(
  tabIds: string[],
  doc?: Document,
): void {
  let removedAny = false;
  for (const state of getTargetStates(doc)) {
    for (const tabId of tabIds) {
      state.pendingClosedTabIds.delete(tabId);
      const beforeLength = state.openedPDFs.length;
      state.openedPDFs = state.openedPDFs.filter((pdf) => pdf.tabId !== tabId);
      if (state.openedPDFs.length !== beforeLength) {
        forgetClosedTabTime(tabId);
        removedAny = true;
      }
    }
  }
  if (removedAny) {
    // One debounced write for the whole batch (close-others can be many tabs);
    // stopTracking() force-flushes it on shutdown/unload.
    debouncedSaveLastReadTimes();
    dispatchPDFsChanged(doc);
  }
}

export function applyLastReadTimesToOpenedPDFs(doc?: Document): void {
  for (const state of getTargetStates(doc)) {
    let stateChanged = false;
    for (const pdf of state.openedPDFs) {
      const time = Math.max(
        _itemReadTimes[pdf.itemId] ?? 0,
        _lastReadTimes[pdf.tabId] ?? 0,
      );
      if (time === 0) continue;
      if (time !== undefined && time !== pdf.openedAt) {
        pdf.openedAt = time;
        _lastReadTimes[pdf.tabId] = time;
        _lastReadItemIds[pdf.tabId] = pdf.itemId;
        stateChanged = true;
      }
    }
    if (stateChanged) {
      dispatchPDFsChanged(state.doc);
    }
  }
}

/**
 * Return live tabId/itemId entries that were present before startup restoration
 * completed. These are the only tabs eligible for category/order restore on
 * Zotero restart.
 */
export function getNonNewLiveEntries(doc?: Document): ItemTabEntry[] {
  const result: ItemTabEntry[] = [];
  for (const state of getTargetStates(doc)) {
    for (const pdf of state.openedPDFs) {
      if (!pdf.isNew) result.push({ itemId: pdf.itemId, tabId: pdf.tabId });
    }
  }
  return result;
}

/**
 * Zotero_Tabs is a Window property in Zotero 8+, not a global.
 * Access through the provided document's window, or the first main window.
 */
export function getZoteroTabs(
  doc?: Document,
): _ZoteroTypes.Zotero_Tabs | undefined {
  const winFromDoc = doc?.defaultView as _ZoteroTypes.MainWindow | undefined;
  if (winFromDoc?.Zotero_Tabs) {
    return winFromDoc.Zotero_Tabs;
  }
  if (doc) {
    const matched = Zotero.getMainWindows().find((w) => w.document === doc) as
      | _ZoteroTypes.MainWindow
      | undefined;
    if (matched?.Zotero_Tabs) return matched.Zotero_Tabs;
  }
  const win = Zotero.getMainWindows()[0] as _ZoteroTypes.MainWindow | undefined;
  return win?.Zotero_Tabs;
}

/**
 * Return all tab ids currently present in Zotero_Tabs._tabs for the given
 * document's window (or the first main window).
 */
export function getLiveOpenTabIds(doc?: Document): string[] {
  const ztabs = getZoteroTabs(doc);
  const internalTabs = (ztabs as any)?._tabs as any[] | undefined;
  return (internalTabs ?? []).map((t) => String(t.id ?? "")).filter((id) => id);
}

/**
 * Return entries for tabs that are currently open and not assigned to any
 * category. Tabs without a known itemId (e.g. the library tab) are skipped.
 */
export function getLiveUncategorizedEntries(
  data: VerticalTabsData,
  doc?: Document,
): ItemTabEntry[] {
  const ztabs = getZoteroTabs(doc);
  const internalTabs = (ztabs as any)?._tabs as any[] | undefined;
  if (!internalTabs) return [];

  const assignedTabIds = new Set(
    data.categories.flatMap((c) => c.tabIds).filter(Boolean),
  );

  const result: ItemTabEntry[] = [];
  for (const tab of internalTabs) {
    const tabId = String(tab.id ?? "");
    if (!tabId || assignedTabIds.has(tabId)) continue;

    let itemId = 0;
    try {
      const tabInfo = ztabs?.getTabInfo(tabId);
      if (tabInfo?.data?.itemID) {
        itemId = tabInfo.data.itemID;
      }
    } catch {
      // ignore
    }
    if (!itemId) {
      const targetDoc = doc ?? getMainWindows()[0]?.document;
      const pdf = targetDoc
        ? _windowStates.get(targetDoc)?.openedPDFs.find((p) => p.tabId === tabId)
        : undefined;
      itemId = pdf?.itemId ?? 0;
    }

    if (itemId) {
      result.push({ itemId, tabId });
    }
  }
  return result;
}

export function dispatchPDFsChanged(doc?: Document): void {
  if (doc) {
    dispatchVtEvent(doc, "vertical-tabs:pdfs-changed");
    return;
  }
  for (const win of getMainWindows()) {
    dispatchVtEvent(win.document, "vertical-tabs:pdfs-changed");
  }
}

/**
 * Lightweight tab-selection event: only the active-row highlight (and the
 * selected row's relative-time label) need updating — no full list rebuild.
 */
export function dispatchActiveTabChanged(
  tabId: string,
  doc?: Document,
): void {
  if (doc) {
    dispatchVtEvent(doc, "vertical-tabs:active-changed", { tabId });
    return;
  }
  for (const win of getMainWindows()) {
    dispatchVtEvent(win.document, "vertical-tabs:active-changed", { tabId });
  }
}

/**
 * Periodic lightweight tick for the display timers: rows update their
 * relative-time labels in place ("1 分钟前" → "2 分钟前"). Used instead of
 * a full re-render so the DOM — and any in-progress drag/hover state — is
 * left untouched.
 */
export function dispatchTimeTick(): void {
  for (const win of getMainWindows()) {
    dispatchVtEvent(win.document, "vertical-tabs:time-tick");
  }
}

function getSelectedTabIdFromTabs(doc?: Document): string {
  const ztabs = getZoteroTabs(doc);
  if (!ztabs) return "";
  const ztAny = ztabs as unknown as Record<string, unknown>;
  return typeof ztAny.selectedID === "string" ? ztAny.selectedID : "";
}

export function syncSelectedTabId(doc?: Document): boolean {
  const targetDoc = doc ?? getMainWindows()[0]?.document;
  if (!targetDoc) return false;
  const state = getWindowState(targetDoc);
  const prev = state.selectedTabId;
  const selected = getSelectedTabIdFromTabs(targetDoc);
  if (selected) {
    state.selectedTabId = selected;
  }
  return state.selectedTabId !== prev;
}

function updateOpenedAtForTab(tabId: string, state: TrackerWindowState): void {
  const pdf = state.openedPDFs.find((p) => p.tabId === tabId);
  if (!pdf) return;
  const now = Date.now();
  pdf.openedAt = now;
  setLastReadTime(tabId, now);
}

async function handleTabAdded(
  tabId: string,
  targetDoc?: Document,
): Promise<void> {
  if (!tabId || tabId === "undefined") return;
  const doc = targetDoc ?? getMainWindows()[0]?.document;
  if (!doc) return;
  const state = getWindowState(doc);
  const ztabs = getZoteroTabs(doc);
  let tabInfo: ReturnType<NonNullable<typeof ztabs>["getTabInfo"]> | undefined;
  try {
    tabInfo = ztabs?.getTabInfo(tabId);
  } catch {
    tabInfo = undefined;
  }
  if (!tabInfo) return;

  // Track all tab types: reader (PDF), note, etc.
  // Try to get itemId from multiple sources
  let itemId = 0;
  // Source 1: reader._item
  try {
    const reader = Zotero.Reader.getByTabID(tabId);
    if (reader?._item) {
      itemId = reader._item.id;
    }
  } catch {
    // reader not ready yet
  }

  // Source 2: tabInfo.data
  if (!itemId && tabInfo.data?.itemID) {
    itemId = tabInfo.data.itemID;
  }

  if (!itemId) return;

  const existingPdf = state.openedPDFs.find((pdf) => pdf.tabId === tabId);
  if (existingPdf) {
    if (tabInfo.type && existingPdf.type !== tabInfo.type) {
      existingPdf.type = tabInfo.type;
      dispatchPDFsChanged(doc);
    }
    return;
  }

  let parentItemId: number | undefined;
  let parentItemType: string | undefined;
  let item: Zotero.Item | undefined;
  try {
    item = Zotero.Items.get(itemId) as Zotero.Item | undefined;
    if (item) {
      const pid = item.parentItemID;
      parentItemId = typeof pid === "number" ? pid : undefined;
      // Also look up parent item type (cached for reader sandbox icon rendering)
      if (parentItemId !== undefined) {
        const parentItem = Zotero.Items.get(parentItemId);
        if (parentItem) {
          parentItemType = (parentItem as Zotero.Item).itemType;
        }
      }
    }
  } catch {
    // ignore
  }

  const title = item
    ? getItemDisplayTitle(item, tabInfo.title || "")
    : tabInfo.title || "";

  const directTime = _lastReadTimes[tabId];
  _lastReadItemIds[tabId] = itemId;
  if (directTime !== undefined) {
    takeStartupReadTime(itemId, tabId, directTime);
  }
  const candidateTime =
    directTime === undefined ? takeStartupReadTime(itemId, tabId) : undefined;
  const time = Math.max(
    matchLastReadTime(itemId) ?? 0,
    directTime ?? 0,
    candidateTime ?? 0,
  );
  const openedAt = time || Date.now();
  state.openedPDFs.push({
    itemId,
    parentItemId,
    parentItemType,
    tabId,
    type: tabInfo.type,
    title,
    openedAt,
    isNew: state.startupRestoreDone,
    readerReleased: false,
  });
  if (state.startupRestoreDone) {
    dispatchVtEvent(doc, "vertical-tabs:sync-local-change");
  }
  // Genuinely new tab (opened after startup restore completed): persist its
  // initial time right away. Otherwise a tab the user never selects again
  // has nothing stored, and the next restart shows "just now" instead of its
  // real age. Startup-restored tabs are deliberately skipped: their
  // timestamps come from the old→new tabId migration, and a fresh "now"
  // entry would win the merge against the migrated old time.
  if (time > 0 && directTime !== time) {
    // Migrate a restored tab's timestamp to Zotero's new tabId immediately;
    // this also protects it from a later startup cleanup/persist pass.
    setLastReadTime(tabId, time);
  } else if (time === 0 && state.startupRestoreDone) {
    setLastReadTime(tabId, openedAt);
  }

  dispatchPDFsChanged(doc);

  // For reader tabs, the reader loads asynchronously. Show the loaded
  // indicator immediately when initialization starts, and re-render once it
  // is ready so the indicator reflects the final loaded state.
  // Lazy reader tabs (type === "reader-unloaded") are not loaded yet, so do
  // not show the indicator until the user selects the tab.
  if (
    tabInfo.type?.startsWith("reader") &&
    tabInfo.type !== "reader-unloaded"
  ) {
    dispatchVtEvent(doc, "vertical-tabs:reader-loading", { tabId });
    waitForReaderLoaded(tabId, 15000).then((loaded) => {
      if (loaded) {
        dispatchVtEvent(doc, "vertical-tabs:reader-restored", {
          tabId,
        });
      }
    });
  }
}

function handleTabClosed(tabId: string, doc: Document): void {
  // A released reader that is closed must not stay in the released set,
  // otherwise its tabId could be matched by isReaderLoaded later.
  markReaderRestored(tabId);

  if (!tabId) return;

  // Defer the actual removal to filter out transient close/add cycles
  // produced by Zotero.Reader.open() or internal tab rebuilds.
  getWindowState(doc).pendingClosedTabIds.add(tabId);
  schedulePendingClosedFlush();
}

function schedulePendingClosedFlush(): void {
  if (_pendingClosedFlushTimer) return;
  _pendingClosedFlushTimer = setTimeout(() => {
    _pendingClosedFlushTimer = null;
    flushPendingClosedTabs();
  }, PENDING_CLOSED_FLUSH_DELAY_MS);
}

function flushPendingClosedTabs(): void {
  for (const state of _windowStates.values()) {
    if (state.pendingClosedTabIds.size === 0) continue;
    // Only check THIS window's live tabs — a tab still open in another
    // window must never keep a closed tab alive here (or vice versa).
    const liveTabIds = new Set(getLiveOpenTabIds(state.doc));
    for (const tabId of Array.from(state.pendingClosedTabIds)) {
      if (liveTabIds.has(tabId)) {
        // The tab was recreated; keep tracking it.
        state.pendingClosedTabIds.delete(tabId);
      } else {
        actuallyRemoveClosedTab(state.doc, tabId);
      }
    }
  }
}

function actuallyRemoveClosedTab(doc: Document, tabId: string): void {
  const state = getWindowState(doc);
  const beforeLength = state.openedPDFs.length;
  const closedPdf = state.openedPDFs.find((pdf) => pdf.tabId === tabId);
  state.openedPDFs = state.openedPDFs.filter((pdf) => pdf.tabId !== tabId);
  state.pendingClosedTabIds.delete(tabId);
  if (state.openedPDFs.length !== beforeLength) {
    // Notify ONLY this window's categoryManager to prune the closed tabId.
    dispatchVtEvent(doc, "vertical-tabs:tab-closed", {
      tabId,
      itemId: closedPdf?.itemId,
    });
    if (closedPdf) {
      dispatchVtEvent(doc, "vertical-tabs:sync-local-change", {
        itemId: closedPdf.itemId,
      });
    }
    removeLastReadTime(tabId);
    dispatchPDFsChanged(doc);
  }
}

export function startTracking(target?: Document | Window): void {
  const targetDoc = resolveTargetDoc(target);
  if (targetDoc) {
    _trackingDocs.add(targetDoc);
    getWindowState(targetDoc);
  } else {
    for (const win of getMainWindows()) {
      _trackingDocs.add(win.document);
      getWindowState(win.document);
    }
  }

  if (!_notifierID) {
    _notifierID = Zotero.Notifier.registerObserver(
      {
        notify: async (
          event: string,
          type,
          ids,
          extraData?: Record<string, any>,
        ) => {
          if (type !== "tab") return;
          if (
            event === "add" ||
            event === "open" ||
            event === "select" ||
            event === "close"
          ) {
            // Flush Zotero's session.json well before the 5-minute default
            // debounce so dev-runner force-kill restarts keep all open windows.
            scheduleZoteroSessionSave();
          }
          if (event === "add" || event === "open") {
            for (const id of ids) {
              const tabId = String(id);
              const doc = resolveDocForTabEvent(tabId, extraData);
              if (!doc) continue;
              // Bind the owning window at notify time: a tab moved to another
              // window within 200ms will be handled by that window's events.
              setTimeout(() => {
                void handleTabAdded(tabId, doc);
              }, 200);
            }
          } else if (event === "load") {
            for (const id of ids) {
              const tabId = String(id);
              const doc = resolveDocForTabEvent(tabId, extraData);
              if (!doc) continue;
              const state = getWindowState(doc);
              const pdf = state.openedPDFs.find((p) => p.tabId === tabId);
              if (pdf) {
                const info = getZoteroTabs(doc)?.getTabInfo(tabId);
                if (info?.type) pdf.type = info.type;
                else if (pdf.type === "reader-unloaded") pdf.type = "reader";
              }
              dispatchVtEvent(doc, "vertical-tabs:reader-restored", { tabId });
              dispatchPDFsChanged(doc);
            }
          } else if (event === "select") {
            for (const id of ids) {
              const tabId = String(id);
              const doc = resolveDocForTabEvent(tabId, extraData);
              if (!doc) continue;
              const state = getWindowState(doc);
              // The reading clock starts when a tab is LEFT. Use this window's
              // previous selection and startup-restore flag only.
              const prevTabId = state.selectedTabId;
              if (
                prevTabId &&
                prevTabId !== tabId &&
                state.startupRestoreDone
              ) {
                updateOpenedAtForTab(prevTabId, state);
              }
              state.selectedTabId = tabId;
              const pdf = state.openedPDFs.find((p) => p.tabId === tabId);
              if (pdf?.readerReleased) {
                void restoreReaderForTab(tabId).then(() => {
                  dispatchPDFsChanged(doc);
                });
              } else {
                let tabInfo;
                try {
                  tabInfo = getZoteroTabs(doc)?.getTabInfo(tabId);
                } catch {
                  tabInfo = undefined;
                }
                if (tabInfo?.type?.startsWith("reader")) {
                  dispatchVtEvent(doc, "vertical-tabs:reader-loading", {
                    tabId,
                  });
                  waitForReaderLoaded(tabId, 15000).then((loaded) => {
                    if (loaded) {
                      if (pdf?.type === "reader-unloaded") {
                        pdf.type = "reader";
                      }
                      dispatchVtEvent(doc, "vertical-tabs:reader-restored", {
                        tabId,
                      });
                    }
                  });
                }
                // Targeted highlight update only in the window where the
                // selection actually changed.
                dispatchActiveTabChanged(tabId, doc);
              }
            }
          } else if (event === "close") {
            for (const id of ids) {
              const tabId = String(id);
              const doc = resolveDocForTabEvent(tabId, extraData);
              if (doc) handleTabClosed(tabId, doc);
            }
          }
        },
      },
      ["tab"],
      `${config.addonRef}-vertical-tabs-tracker`,
      100,
    );
  }

  // Also listen for item modifications to update tab titles in sidebar
  if (!_itemNotifierID) {
    _itemNotifierID = Zotero.Notifier.registerObserver(
      {
        notify: async (event, type, ids) => {
          if (type !== "item" || event !== "modify") return;
          const itemIds = new Set(ids as number[]);
          const changedDocs = new Set<Document>();
          for (const [doc, state] of _windowStates) {
            for (const pdf of state.openedPDFs) {
              // Check both the item itself and its parent
              const matches =
                itemIds.has(pdf.itemId) ||
                (pdf.parentItemId !== undefined && itemIds.has(pdf.parentItemId));
              if (matches) {
                invalidateItemInfo(pdf.itemId);
                if (pdf.parentItemId !== undefined) {
                  invalidateItemInfo(pdf.parentItemId);
                }
                const tabItem = Zotero.Items.get(pdf.itemId) as
                  | Zotero.Item
                  | false;
                if (tabItem) {
                  const newTitle = getItemDisplayTitle(tabItem);
                  if (newTitle && newTitle !== pdf.title) {
                    pdf.title = newTitle;
                    changedDocs.add(doc);
                  }
                }
              }
            }
          }
          for (const doc of changedDocs) {
            dispatchPDFsChanged(doc);
          }
        },
      },
      ["item"],
      `${config.addonRef}-vertical-tabs-item-tracker`,
      100,
    );
  }

  // Sync active tab immediately for the window(s) being tracked.
  const syncDocs = targetDoc ? [targetDoc] : Array.from(_trackingDocs);
  for (const doc of syncDocs) {
    if (syncSelectedTabId(doc)) {
      dispatchPDFsChanged(doc);
    }
  }
}

function stopAllTracking(): void {
  if (_notifierID) {
    Zotero.Notifier.unregisterObserver(_notifierID);
    _notifierID = null;
  }
  if (_itemNotifierID) {
    Zotero.Notifier.unregisterObserver(_itemNotifierID);
    _itemNotifierID = null;
  }
  if (_saveLastReadTimesTimer) {
    // Force-flush the debounced close-path write: shutdown/unload must not
    // lose the last second of lastReadTimes state.
    flushPendingLastReadTimesSave();
  }
  if (_pendingClosedFlushTimer) {
    clearTimeout(_pendingClosedFlushTimer);
    _pendingClosedFlushTimer = null;
  }
  for (const state of _windowStates.values()) {
    if (state.syncTabOrderTimer) clearTimeout(state.syncTabOrderTimer);
  }
  _windowStates.clear();
  _trackingDocs.clear();
  _lastReadTimes = {};
  _lastReadItemIds = {};
  _itemReadTimes = {};
  _startupItemReadTimes = new Map();
  clearReleasedReaderState();
  clearItemInfoCache();
}

/**
 * Stop tracking one window (window unload / per-window disable) or, with no
 * argument, stop tracking everywhere (plugin shutdown / tests).
 */
export function stopTracking(target?: Document | Window): void {
  if (!target) {
    stopAllTracking();
    return;
  }
  const doc = resolveTargetDoc(target);
  if (!doc) {
    stopAllTracking();
    return;
  }
  const state = _windowStates.get(doc);
  if (state?.syncTabOrderTimer) clearTimeout(state.syncTabOrderTimer);
  _windowStates.delete(doc);
  _trackingDocs.delete(doc);
  if (_trackingDocs.size === 0 && (_notifierID || _itemNotifierID)) {
    stopAllTracking();
  }
}

export function getOpenedPDFs(doc?: Document): OpenedPDF[] {
  if (doc) return [...(_windowStates.get(doc)?.openedPDFs ?? [])];
  const all: OpenedPDF[] = [];
  for (const state of _windowStates.values()) all.push(...state.openedPDFs);
  return all;
}

export function getSelectedTabId(doc?: Document): string {
  const targetDoc = doc ?? getMainWindows()[0]?.document;
  if (!targetDoc) return "";
  const liveSelected = getSelectedTabIdFromTabs(targetDoc);
  if (liveSelected) return liveSelected;
  return _windowStates.get(targetDoc)?.selectedTabId ?? "";
}

export function getOpenedPDFByTabId(
  tabId: string,
  doc?: Document,
): OpenedPDF | undefined {
  if (doc) {
    return _windowStates.get(doc)?.openedPDFs.find((pdf) => pdf.tabId === tabId);
  }
  for (const state of _windowStates.values()) {
    const pdf = state.openedPDFs.find((p) => p.tabId === tabId);
    if (pdf) return pdf;
  }
  return undefined;
}

export function setReaderReleased(tabId: string, released: boolean): void {
  const pdf = getOpenedPDFByTabId(tabId);
  if (pdf) {
    pdf.readerReleased = released;
    // Keep memory state aligned with the native tab type. When releasing we
    // flip to "reader-unloaded" so Zotero's lazy-load path is used on next
    // select. When restoring, the type is flipped back to "reader" after the
    // reader finishes loading.
    if (released && pdf.type === "reader") {
      pdf.type = "reader-unloaded";
    }
  }
}

function getScanDocs(doc?: Document): Document[] {
  if (doc) return [doc];
  const docs = getMainWindows().map((w) => w.document);
  return docs.length > 0 ? docs : [];
}

export async function refreshOpenedPDFs(doc?: Document): Promise<void> {
  try {
    for (const targetDoc of getScanDocs(doc)) {
      const winState = getWindowState(targetDoc);
      winState.openedPDFs = [];
      const ztabs = getZoteroTabs(targetDoc);
      if (!ztabs) continue;
      const ztAny = ztabs as unknown as Record<string, unknown>;

      const internalTabs = ztAny._tabs as any[] | undefined;
      const promises: Promise<void>[] = [];
      if (internalTabs && internalTabs.length > 0) {
        for (const tab of internalTabs) {
          const tabId = String(tab.id ?? "");
          if (tabId) promises.push(handleTabAdded(tabId, targetDoc));
        }
        await Promise.all(promises);
      } else {
        // Fallback: getState()
        const stateTabs = (ztabs.getState?.() ?? []) as any[];
        for (const tab of stateTabs) {
          const tabId = String(tab.id ?? "");
          if (tabId) promises.push(handleTabAdded(tabId, targetDoc));
        }
        await Promise.all(promises);
      }
      syncSelectedTabId(targetDoc);
      dispatchPDFsChanged(targetDoc);
    }
  } catch (error) {
    vtLog("refreshOpenedPDFs: FAILED " + String(error));
  }
}

export async function scanOpenedTabs(doc?: Document): Promise<void> {
  try {
    for (const targetDoc of getScanDocs(doc)) {
      const ztabs = getZoteroTabs(targetDoc);
      if (!ztabs) continue;
      const ztAny = ztabs as unknown as Record<string, unknown>;

      const internalTabs = ztAny._tabs as any[] | undefined;
      const promises: Promise<void>[] = [];
      if (internalTabs && internalTabs.length > 0) {
        for (const tab of internalTabs) {
          const tabId = String(tab.id ?? "");
          if (tabId) promises.push(handleTabAdded(tabId, targetDoc));
        }
        await Promise.all(promises);
      } else {
        const stateTabs = (ztabs.getState?.() ?? []) as any[];
        for (const tab of stateTabs) {
          const tabId = String(tab.id ?? "");
          if (tabId) promises.push(handleTabAdded(tabId, targetDoc));
        }
        await Promise.all(promises);
      }
      if (syncSelectedTabId(targetDoc)) {
        dispatchPDFsChanged(targetDoc);
      }
    }
  } catch (error) {
    vtLog("scanOpenedTabs: FAILED " + String(error));
  }
}

// ── Tab order sync with Zotero's native tab bar ──

const MAX_SYNC_RETRIES = 5;

function buildDesiredTabOrder(
  categories: { order: number; tabIds: string[] }[],
  uncategorizedOrder: string[],
  internalTabs: any[],
  ztabs?: any,
): string[] {
  const seen = new Set<string>();

  // Zotero 11: pinned tabs come first, library tabs can be multiple and can
  // be closed or pinned — `internalTabs[0]` is no longer necessarily the
  // single library tab. Keep pinned and all library tabs in their native
  // order; VT only governs the order of normal (item) tabs.
  const fixed: string[] = [];
  for (const tab of internalTabs) {
    const id = String(tab.id ?? "");
    if (id && (tab.pinned || isLibraryTabId(ztabs, id))) {
      fixed.push(id);
      seen.add(id);
    }
  }

  const desired: string[] = [];
  const sorted = [...categories].sort((a, b) => a.order - b.order);
  for (const cat of sorted) {
    for (const tabId of cat.tabIds) {
      if (tabId && !seen.has(tabId)) {
        desired.push(tabId);
        seen.add(tabId);
      }
    }
  }
  for (const tabId of uncategorizedOrder) {
    if (tabId && !seen.has(tabId)) {
      desired.push(tabId);
      seen.add(tabId);
    }
  }

  // Add remaining normal tabs not in VT order at the end
  for (const tab of internalTabs) {
    const tid = String(tab.id ?? "");
    if (tid && !seen.has(tid)) {
      desired.push(tid);
      seen.add(tid);
    }
  }

  return [...fixed, ...desired];
}

function getTabIds(tabs: any[] | undefined): string[] {
  return (tabs ?? []).map((t) => String(t.id ?? ""));
}

function doSyncTabOrderToNative(
  categories: { order: number; tabIds: string[] }[],
  uncategorizedOrder: string[],
  attempt: number,
  options?: { doc?: Document; pendingTabIds?: string[] },
): void {
  const ztabs = getZoteroTabs(options?.doc);
  if (!ztabs) return;

  let internalTabs = (ztabs as any)?._tabs as any[] | undefined;
  if (!internalTabs || internalTabs.length < 2) return;

  let currentIds = getTabIds(internalTabs);
  const currentIdSet = new Set(currentIds);

  // Build the full desired order from VT data, then restrict it to tabs that
  // are actually open in this window. Closed/stale tabIds must not push open
  // tabs to the wrong positions.
  const fullDesiredOrder = buildDesiredTabOrder(
    categories,
    uncategorizedOrder,
    internalTabs,
    ztabs,
  );
  const desiredOpenOrder: string[] = [];
  const seen = new Set<string>();
  for (const id of fullDesiredOrder) {
    if (id && currentIdSet.has(id) && !seen.has(id)) {
      desiredOpenOrder.push(id);
      seen.add(id);
    }
  }
  // Append any open tabs not in the VT order at the end, so nothing is lost.
  for (const id of currentIds) {
    if (id && !seen.has(id)) {
      desiredOpenOrder.push(id);
      seen.add(id);
    }
  }

  const pendingTabIds = options?.pendingTabIds ?? [];
  const missingPending = pendingTabIds.filter((id) => !currentIdSet.has(id));
  const doc = options?.doc ?? getMainWindows()[0]?.document;

  // If newly opened tabs haven't been added yet, schedule a retry.
  if (missingPending.length > 0 && doc) {
    if (attempt < MAX_SYNC_RETRIES) {
      const winState = getWindowState(doc);
      winState.syncTabOrderTimer = setTimeout(() => {
        winState.syncTabOrderTimer = null;
        doSyncTabOrderToNative(
          categories,
          uncategorizedOrder,
          attempt + 1,
          { ...options, doc },
        );
      }, 200);
      return;
    }
  }

  // Pinned tabs and all library tabs keep their native positions; Zotero 11
  // rejects move() below the first unpinned index, and VT must not shuffle
  // library tabs away from the upper section's mirrored order.
  const fixedIds = new Set<string>();
  let minIndex = 0;
  (internalTabs ?? []).forEach((tab, index) => {
    const id = String(tab.id ?? "");
    if (tab.pinned) {
      fixedIds.add(id);
      minIndex = Math.max(minIndex, index + 1);
    } else if (isLibraryTabId(ztabs, id)) {
      fixedIds.add(id);
    }
  });

  // Skip if already correct
  if (arraysEqual(desiredOpenOrder, currentIds)) {
    return;
  }

  // Try the public move() API first. Re-fetch _tabs each time in case move()
  // replaces the internal array rather than mutating it in place.
  if (typeof ztabs.move === "function") {
    try {
      for (
        let targetIdx = 0;
        targetIdx < desiredOpenOrder.length;
        targetIdx++
      ) {
        internalTabs = (ztabs as any)?._tabs as any[] | undefined;
        if (!internalTabs) break;
        const tabId = desiredOpenOrder[targetIdx];
        if (fixedIds.has(tabId)) continue;
        const currentIdx = internalTabs.findIndex(
          (t) => String(t.id ?? "") === tabId,
        );
        if (currentIdx < 0) continue;
        const safeTargetIdx = Math.max(
          minIndex,
          Math.min(targetIdx, internalTabs.length - 1),
        );
        if (currentIdx !== safeTargetIdx) {
          ztabs.move(tabId, safeTargetIdx);
        }
      }
    } catch (err) {
      ztoolkit.log("[vt-sync] move() failed:", err);
    }
  }

  // Re-fetch _tabs after move() in case it swapped the array.
  internalTabs = (ztabs as any)?._tabs as any[] | undefined;
  currentIds = getTabIds(internalTabs);

  // Fallback / ensure: rebuild the current _tabs array in the desired order,
  // preserving the native prefix of pinned and library tabs.
  if (
    internalTabs &&
    internalTabs.length >= 2 &&
    !arraysEqual(desiredOpenOrder, currentIds)
  ) {
    try {
      const fixedOrdered: any[] = [];
      const restById = new Map<string, any>();
      for (const tab of internalTabs) {
        const id = String(tab.id ?? "");
        if (!id) continue;
        if (fixedIds.has(id)) fixedOrdered.push(tab);
        else restById.set(id, tab);
      }
      const orderedTabs = [...fixedOrdered];
      const placed = new Set<string>();
      for (const id of desiredOpenOrder) {
        const tab = restById.get(id);
        if (tab && !placed.has(id)) {
          orderedTabs.push(tab);
          placed.add(id);
        }
      }
      for (const [id, tab] of restById) {
        if (!placed.has(id)) orderedTabs.push(tab);
      }
      internalTabs.splice(0, internalTabs.length, ...orderedTabs);
    } catch (err) {
      ztoolkit.log("[vt-sync] rebuild failed:", err);
    }
  }

  // Refresh both internal state and the visible tab bar.
  try {
    (ztabs as any)?._update?.();
  } catch (err) {
    ztoolkit.log("[vt-sync] _update() failed:", err);
  }
  try {
    (ztabs as any)?._updateTabBar?.();
  } catch (err) {
    ztoolkit.log("[vt-sync] _updateTabBar() failed:", err);
  }
}

/**
 * Reorder Zotero's native horizontal tabs to match VT's vertical order.
 * Debounced — multiple rapid calls only trigger one actual reorder.
 * Retries briefly if newly opened tabs have not yet appeared in _tabs.
 */
export function syncTabOrderToNative(
  categories: { order: number; tabIds: string[] }[],
  uncategorizedOrder: string[],
  options?: { doc?: Document; pendingTabIds?: string[] },
): void {
  if (isReaderRestoreInProgress()) {
    markPendingSyncTabOrder();
    return;
  }

  const doc = options?.doc ?? getMainWindows()[0]?.document;
  if (!doc) return;
  const winState = getWindowState(doc);
  if (winState.syncTabOrderTimer) clearTimeout(winState.syncTabOrderTimer);
  winState.syncTabOrderTimer = setTimeout(() => {
    winState.syncTabOrderTimer = null;
    doSyncTabOrderToNative(categories, uncategorizedOrder, 0, {
      ...options,
      doc,
    });
  }, 50);
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
