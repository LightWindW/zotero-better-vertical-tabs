import { config } from "../../../package.json";
import { getCurrentSessionOrderIndex } from "./windowSessionOrder";

const DATA_VERSION = 3;
const DATA_FILE_NAME = `BVT-vertical-tabs.json`;
let _dataWriteQueue: Promise<void> = Promise.resolve();

function enqueueDataWrite<T>(write: () => Promise<T>): Promise<T> {
  const pending = _dataWriteQueue.then(write);
  _dataWriteQueue = pending.then(
    () => undefined,
    () => undefined,
  );
  return pending;
}

export interface Category {
  id: string;
  name: string;
  order: number;
  itemIds: number[];
  tabIds: string[];
  color?: string;
  collapsed?: boolean;
}

export interface VerticalTabsData {
  version: number;
  categories: Category[];
  uncategorizedOrder: string[]; // tabIds for uncategorized items order
  uncategorizedItemIds: number[]; // parallel itemIds for restart restore
  lastReadTimes: Record<string, number>; // tabId -> timestamp
  // Store the identity beside the time: tab IDs change on Zotero restart,
  // and category/order entries may already belong to a newer session.
  lastReadItemIds?: Record<string, number>; // tabId -> itemId
  itemReadTimes?: Record<string, number>; // itemId -> timestamp
}

/**
 * Zotero 11 multi-window: each main window owns its independent sidebar
 * layout. Records are stored per `Zotero_Tabs.windowID` inside the same JSON
 * file; the legacy top-level fields mirror the primary window so cross-device
 * sync and older builds keep working.
 */
export interface PersistedWindowRecord {
  windowID: string;
  /**
   * 0-based position of this window in Zotero's session restore order (panes
   * sorted by `lastActivated` ascending — the exact order of `session.json`
   * `_state.windows`). Lets a restart pair windows 1:1 by restore order instead
   * of guessing by item overlap.
   */
  sessionIndex?: number;
  /** Stable cross-device sync identity for this window (survives restarts). */
  syncWindowId?: string;
  data: VerticalTabsData;
}

export interface ClosedWindowEntry {
  id: string;
  closedAt: number;
  /** OS PID of the Zotero process in which this window was closed. */
  processID?: number;
  /** Runtime windowID whose layout record belongs to this window. */
  recordWindowID?: string;
  /** Cross-device sync identity to restore when this window is reopened. */
  syncWindowId?: string;
  /** ZoteroPane.getState() snapshot used with Zotero.openMainWindow(). */
  sessionState: Record<string, any>;
  /** Sidebar layout snapshot (categories/order/colors) at close time. */
  layoutData?: VerticalTabsData;
}

export interface PersistedVerticalTabsData extends VerticalTabsData {
  windows?: PersistedWindowRecord[];
  closedWindows?: ClosedWindowEntry[];
}

function getDataFilePath(): string {
  const storageDir = Zotero.getStorageDirectory();
  return PathUtils.join(storageDir.path, DATA_FILE_NAME);
}

/** Exposed so "clear VT data" writes the same file the loader reads. */
export function getDataFilePathForReset(): string {
  return getDataFilePath();
}

export function createDefaultData(): VerticalTabsData {
  return {
    version: DATA_VERSION,
    categories: [],
    uncategorizedOrder: [],
    uncategorizedItemIds: [],
    lastReadTimes: {},
  };
}

export interface ItemSnapshot {
  itemId: number;
  title: string;
  type?: string;
  data?: any;
  parentItemId?: number;
}

export interface CategorySnapshot {
  name: string;
  itemIds: number[];
  color?: string;
  itemSnapshots?: ItemSnapshot[];
}

export function createCategorySnapshot(
  data: VerticalTabsData,
  categoryId: string,
  itemSnapshots?: ItemSnapshot[],
): CategorySnapshot | undefined {
  const category = data.categories.find((c) => c.id === categoryId);
  if (!category) return undefined;

  return {
    name: category.name,
    itemIds: [...category.itemIds],
    color: category.color,
    itemSnapshots,
  };
}

export function importCategoryFromSnapshot(
  data: VerticalTabsData,
  snapshot: CategorySnapshot,
  tabIds?: string[],
): VerticalTabsData {
  const newCategory: Category = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    name: snapshot.name,
    order: 0,
    itemIds: [...snapshot.itemIds],
    tabIds: tabIds ?? [],
    collapsed: false,
    color: snapshot.color,
  };

  return {
    ...data,
    categories: [
      newCategory,
      ...data.categories.map((c) => ({ ...c, order: c.order + 1 })),
    ],
  };
}

export async function loadData(): Promise<VerticalTabsData> {
  await _dataWriteQueue;
  return readData();
}

function migrateDataObject(parsed: any): VerticalTabsData {
  // Migrate old data: drop empty tabId slots and any trackedItems residue.
  const categories: Category[] = Array.isArray(parsed?.categories)
    ? parsed.categories.map((cat: any) => {
        const rawItemIds: number[] = Array.isArray(cat.itemIds)
          ? cat.itemIds
          : [];
        const rawTabIds: string[] = Array.isArray(cat.tabIds)
          ? cat.tabIds
          : [];
        const itemIds: number[] = [];
        const tabIds: string[] = [];
        const len = Math.min(rawItemIds.length, rawTabIds.length);
        for (let i = 0; i < len; i++) {
          if (rawTabIds[i]) {
            itemIds.push(rawItemIds[i]);
            tabIds.push(rawTabIds[i]);
          }
        }
        return {
          id: cat.id,
          name: cat.name,
          order: cat.order ?? 0,
          itemIds,
          tabIds,
          color: cat.color || undefined,
          collapsed: cat.collapsed ?? false,
        };
      })
    : [];

  const rawUncategorizedOrder = Array.isArray(parsed?.uncategorizedOrder)
    ? parsed.uncategorizedOrder.filter((id: any) => id)
    : [];

  return {
    version: DATA_VERSION,
    categories,
    uncategorizedOrder: rawUncategorizedOrder,
    uncategorizedItemIds: Array.isArray(parsed?.uncategorizedItemIds)
      ? parsed.uncategorizedItemIds.slice(0, rawUncategorizedOrder.length)
      : rawUncategorizedOrder.map(() => 0),
    lastReadTimes:
      typeof parsed?.lastReadTimes === "object" && parsed.lastReadTimes
        ? { ...parsed.lastReadTimes }
        : {},
    lastReadItemIds:
      typeof parsed?.lastReadItemIds === "object" && parsed.lastReadItemIds
        ? { ...parsed.lastReadItemIds }
        : {},
    itemReadTimes: parsed?.itemReadTimes ?? {},
  };
}

async function readData(): Promise<PersistedVerticalTabsData> {
  const path = getDataFilePath();
  try {
    if (!(await IOUtils.exists(path))) {
      return createDefaultData();
    }
    const raw = await IOUtils.readUTF8(path);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return createDefaultData();
    }
    const base = migrateDataObject(parsed);
    const windows: PersistedWindowRecord[] = Array.isArray(parsed.windows)
      ? parsed.windows
          .filter(
            (entry: any) =>
              entry &&
              typeof entry.windowID === "string" &&
              entry.data &&
              typeof entry.data === "object",
          )
          .map((entry: any) => ({
            windowID: entry.windowID,
            ...(typeof entry.sessionIndex === "number"
              ? { sessionIndex: entry.sessionIndex }
              : {}),
            ...(typeof entry.syncWindowId === "string" && entry.syncWindowId
              ? { syncWindowId: entry.syncWindowId }
              : {}),
            data: migrateDataObject(entry.data),
          }))
      : [];
    const closedWindows: ClosedWindowEntry[] = Array.isArray(
      parsed.closedWindows,
    )
      ? parsed.closedWindows
          .filter(
            (entry: any) =>
              entry &&
              typeof entry.id === "string" &&
              entry.sessionState &&
              typeof entry.sessionState === "object" &&
              Array.isArray(entry.sessionState.tabs),
          )
          .map((entry: any) => ({
            id: entry.id,
            closedAt: typeof entry.closedAt === "number" ? entry.closedAt : 0,
            ...(typeof entry.processID === "number"
              ? { processID: entry.processID }
              : {}),
            ...(typeof entry.recordWindowID === "string" && entry.recordWindowID
              ? { recordWindowID: entry.recordWindowID }
              : {}),
            ...(typeof entry.syncWindowId === "string" && entry.syncWindowId
              ? { syncWindowId: entry.syncWindowId }
              : {}),
            sessionState: entry.sessionState,
            ...(entry.layoutData && typeof entry.layoutData === "object"
              ? { layoutData: migrateDataObject(entry.layoutData) }
              : {}),
          }))
      : [];
    return { ...base, windows, closedWindows };
  } catch (error) {
    ztoolkit.log("Failed to load vertical tabs data:", error);
    return createDefaultData();
  }
}

export function saveData(data: VerticalTabsData): Promise<void> {
  return enqueueDataWrite(() => writeData(data));
}

/** Load both the legacy (top-level) data and all per-window records. */
export async function loadPersistedWindows(): Promise<{
  legacy: VerticalTabsData;
  windows: PersistedWindowRecord[];
}> {
  await _dataWriteQueue;
  const parsed = await readData();
  return { legacy: parsed, windows: parsed.windows ?? [] };
}

/**
 * Persist one window's layout without overwriting other windows' records.
 * Also refreshes the legacy top-level fields when this is the primary window
 * (or when window IDs are unavailable, e.g. pre-Zotero-11 or unit tests).
 */
export function saveWindowData(
  windowID: string,
  data: VerticalTabsData,
  sessionIndex?: number,
  sourceRecordWindowID?: string,
  syncWindowId?: string,
): Promise<void> {
  return enqueueDataWrite(async () => {
    const current = await readData();
    let records = [...(current.windows ?? [])];
    const idx = records.findIndex((r) => r.windowID === windowID);
    const sourceIdx = sourceRecordWindowID
      ? records.findIndex((r) => r.windowID === sourceRecordWindowID)
      : -1;
    const priorRecord =
      idx >= 0 ? records[idx] : sourceIdx >= 0 ? records[sourceIdx] : undefined;
    const resolvedSessionIndex =
      sessionIndex ??
      priorRecord?.sessionIndex ??
      findCurrentSessionOrderByWindowID(windowID);
    const resolvedSyncWindowId = syncWindowId ?? priorRecord?.syncWindowId;
    const nextRecord: PersistedWindowRecord = {
      windowID,
      ...(typeof resolvedSessionIndex === "number"
        ? { sessionIndex: resolvedSessionIndex }
        : {}),
      ...(resolvedSyncWindowId ? { syncWindowId: resolvedSyncWindowId } : {}),
      data,
    };
    if (sourceIdx >= 0 && sourceIdx !== idx) {
      // Window restarted with a fresh Zotero windowID: rebind its claimed
      // persisted record in place instead of appending a duplicate per restart.
      records[sourceIdx] = nextRecord;
      if (idx >= 0) {
        records = records.filter((_, i) => i !== idx);
      }
    } else if (idx >= 0) {
      records[idx] = nextRecord;
    } else {
      records.push(nextRecord);
    }
    // Keep a bounded history so closed-window records do not grow forever,
    // without pruning other live windows' not-yet-reloaded records mid-session.
    const capped = records.slice(-20);

    const primaryWin = Zotero.getMainWindows()[0] as any;
    const primaryWindowID = primaryWin?.Zotero_Tabs?.windowID as
      | string
      | undefined;
    const isPrimary = !windowID || !primaryWindowID || primaryWindowID === windowID;

    const next: PersistedVerticalTabsData = isPrimary
      ? { ...current, ...data, windows: capped }
      : {
          ...current,
          lastReadTimes: {
            ...current.lastReadTimes,
            ...data.lastReadTimes,
          },
          lastReadItemIds: {
            ...current.lastReadItemIds,
            ...data.lastReadItemIds,
          },
          itemReadTimes: {
            ...current.itemReadTimes,
            ...data.itemReadTimes,
          },
          windows: capped,
        };
    await writeData(next);
  });
}

/** Record a manually closed window for restoration at the next Zotero start. */
export function appendClosedWindowRecord(
  entry: ClosedWindowEntry,
): Promise<void> {
  return enqueueDataWrite(async () => {
    const current = await readData();
    const list = (current.closedWindows ?? []).filter(
      (e) =>
        e.id !== entry.id &&
        !(
          entry.recordWindowID &&
          e.recordWindowID &&
          e.recordWindowID === entry.recordWindowID
        ),
    );
    list.push(entry);
    const capped = list.slice(-20);
    await writeData({ ...current, closedWindows: capped });
  });
}

/**
 * Atomically remove and return the closed-window entries matching `include`,
 * keeping any other entries in the file.
 */
export function takeClosedWindowRecords(
  include: (entry: ClosedWindowEntry) => boolean,
): Promise<ClosedWindowEntry[]> {
  return enqueueDataWrite(async () => {
    const current = await readData();
    const all = current.closedWindows ?? [];
    const taken = all.filter(include);
    const remaining = all.filter((e) => !include(e));
    await writeData({ ...current, closedWindows: remaining });
    return taken;
  });
}

/**
 * Permanently remove a window's persisted layout records and any pending
 * closed-window restore entries referencing it ("解散本窗口").
 */
function sessionTabKeyMultiset(tabs: any[] | undefined): string[] {
  if (!Array.isArray(tabs)) return [];
  return tabs
    .map((t: any) => {
      const type = String(t?.type ?? "").replace(/-unloaded$/, "");
      return `${type}:${t?.data?.itemID ?? 0}`;
    })
    .sort();
}

export function deleteWindowLayoutRecords(
  recordIDs: string[],
  matchSessionState?: { tabs?: any[] },
): Promise<void> {
  const ids = new Set(recordIDs.filter(Boolean));
  const matchTabs = matchSessionState
    ? sessionTabKeyMultiset(matchSessionState.tabs)
    : null;
  const matchNonLibrary = matchSessionState?.tabs?.some(
    (t: any) => (t?.data?.itemID ?? 0) > 0,
  );
  if (ids.size === 0 && !matchTabs?.length) return Promise.resolve();
  return enqueueDataWrite(async () => {
    const current = await readData();
    const windows = (current.windows ?? []).filter(
      (r) => !ids.has(r.windowID),
    );
    const closedWindows = (current.closedWindows ?? []).filter((e) => {
      if (e.recordWindowID && ids.has(e.recordWindowID)) return false;
      if (matchTabs?.length && matchNonLibrary) {
        const candidate = sessionTabKeyMultiset(e.sessionState?.tabs);
        if (
          candidate.length === matchTabs.length &&
          candidate.every((k, i) => k === matchTabs[i])
        ) {
          return false;
        }
      }
      return true;
    });
    await writeData({ ...current, windows, closedWindows });
  });
}

/**
 * Keep only the given live window records and drop every queued closed-window
 * restore entry ("删除所有保存的窗口"). Top-level legacy fields are preserved.
 */
export function clearSavedWindowsExcept(
  keepRecordIDs: string[],
): Promise<void> {
  const keep = new Set(keepRecordIDs.filter(Boolean));
  return enqueueDataWrite(async () => {
    const current = await readData();
    const windows = (current.windows ?? []).filter((r) =>
      keep.has(r.windowID),
    );
    await writeData({ ...current, windows, closedWindows: [] });
  });
}

function findCurrentSessionOrderByWindowID(
  windowID: string,
): number | undefined {
  try {
    for (const w of Zotero.getMainWindows() as Window[]) {
      const wid = (w as any)?.Zotero_Tabs?.windowID;
      if (wid === windowID) return getCurrentSessionOrderIndex(w);
    }
  } catch {
    // Ignore windows not yet fully constructed.
  }
  return undefined;
}

let _sessionOrderSyncTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSessionOrderSync(delayMs = 300): void {
  if (_sessionOrderSyncTimer) clearTimeout(_sessionOrderSyncTimer);
  _sessionOrderSyncTimer = setTimeout(() => {
    _sessionOrderSyncTimer = null;
    void syncWindowSessionOrder().catch(() => {});
  }, delayMs);
}

/**
 * Refresh `sessionIndex` on records belonging to currently open windows so the
 * saved order tracks `lastActivated` changes (user focusing a different window)
 * even when no category content changed. Historical records of closed windows
 * are left untouched.
 */
export function syncWindowSessionOrder(): Promise<void> {
  return enqueueDataWrite(async () => {
    const current = await readData();
    const records = current.windows ?? [];
    if (records.length === 0) return;

    const orderByWindowID = new Map<string, number>();
    try {
      for (const w of Zotero.getMainWindows() as Window[]) {
        const wid = (w as any)?.Zotero_Tabs?.windowID;
        const orderIdx = getCurrentSessionOrderIndex(w);
        if (typeof wid === "string" && wid && typeof orderIdx === "number") {
          orderByWindowID.set(wid, orderIdx);
        }
      }
    } catch {
      return;
    }

    let changed = false;
    const nextRecords = records.map((r) => {
      const nextOrder = orderByWindowID.get(r.windowID);
      if (nextOrder === undefined || r.sessionIndex === nextOrder) return r;
      changed = true;
      return { ...r, sessionIndex: nextOrder };
    });
    if (!changed) return;
    await writeData({ ...current, windows: nextRecords });
  });
}

async function writeData(data: PersistedVerticalTabsData): Promise<void> {
  const path = getDataFilePath();
  try {
    // Compact JSON: the file is rewritten on every persist/lastReadTimes
    // save, and the pretty-print indent roughly doubles its size (and the IO
    // time) for no consumer benefit — nothing reads it by hand.
    const lastReadItemIds = { ...data.lastReadItemIds };
    const remember = (tabId: string, itemId: number) => {
      if (itemId && data.lastReadTimes[tabId] !== undefined) {
        lastReadItemIds[tabId] = itemId;
      }
    };
    for (const category of data.categories) {
      category.tabIds.forEach((tabId, i) =>
        remember(tabId, category.itemIds[i]),
      );
    }
    data.uncategorizedOrder.forEach((tabId, i) =>
      remember(tabId, data.uncategorizedItemIds[i]),
    );
    for (const tabId of Object.keys(lastReadItemIds)) {
      if (data.lastReadTimes[tabId] === undefined)
        delete lastReadItemIds[tabId];
    }
    const lastReadTimes: Record<string, number> = {};
    const itemReadTimes = { ...data.itemReadTimes };
    for (const [tabId, itemId] of Object.entries(lastReadItemIds)) {
      const time = data.lastReadTimes[tabId];
      if (!Number.isFinite(time)) continue;
      lastReadTimes[tabId] = time;
      itemReadTimes[itemId] = Math.max(itemReadTimes[itemId] ?? 0, time);
    }
    await IOUtils.writeUTF8(
      path,
      JSON.stringify({
        ...data,
        lastReadTimes,
        lastReadItemIds,
        itemReadTimes,
        ...((data as PersistedVerticalTabsData).windows
          ? { windows: (data as PersistedVerticalTabsData).windows }
          : {}),
      }),
    );
  } catch (error) {
    ztoolkit.log("Failed to save vertical tabs data:", error);
  }
}

/**
 * Save only the lastReadTimes field without touching other in-memory changes.
 * This is safe to call frequently (e.g. on tab selection) because it merges
 * with the existing file content.
 */
export function saveLastReadTimes(
  lastReadTimes: Record<string, number>,
  lastReadItemIds?: Record<string, number>,
  itemReadTimes?: Record<string, number>,
): Promise<void> {
  return enqueueDataWrite(async () => {
    const data = await readData();
    await writeData({
      ...data,
      lastReadTimes,
      lastReadItemIds: lastReadItemIds ?? data.lastReadItemIds,
      itemReadTimes: itemReadTimes ?? data.itemReadTimes,
    });
  });
}

export function createCategory(data: VerticalTabsData, name: string): Category {
  const maxOrder = data.categories.reduce(
    (max, category) => Math.max(max, category.order),
    -1,
  );
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    name: name.trim(),
    order: maxOrder + 1,
    itemIds: [],
    tabIds: [],
    collapsed: false,
  };
}

export function addCategory(
  data: VerticalTabsData,
  name: string,
): VerticalTabsData {
  const category = createCategory(data, name);
  return {
    ...data,
    categories: [...data.categories, category],
  };
}

/**
 * Create a category and place it at the TOP of the list (used by the
 * quick-create drop zone, whose zone sits above the first category).
 * Returns the new data and the new category's id so the caller can insert
 * the dragged items by id.
 */
export function addCategoryAtTop(
  data: VerticalTabsData,
  name: string,
): { data: VerticalTabsData; categoryId: string } {
  let next = addCategory(data, name);
  const newCategory = next.categories[next.categories.length - 1];
  const firstOther = next.categories.find((c) => c.id !== newCategory.id);
  if (firstOther) {
    next = reorderCategories(next, newCategory.id, firstOther.id);
  }
  return { data: next, categoryId: newCategory.id };
}

export function renameCategory(
  data: VerticalTabsData,
  categoryId: string,
  newName: string,
): VerticalTabsData {
  return {
    ...data,
    categories: data.categories.map((category) =>
      category.id === categoryId
        ? { ...category, name: newName.trim() }
        : category,
    ),
  };
}

export function deleteCategory(
  data: VerticalTabsData,
  categoryId: string,
): VerticalTabsData {
  return {
    ...data,
    categories: data.categories.filter(
      (category) => category.id !== categoryId,
    ),
  };
}

export function assignItemToCategory(
  data: VerticalTabsData,
  itemId: number,
  categoryId: string,
  tabId?: string,
): VerticalTabsData {
  if (tabId) {
    // Tab-specific move: only remove the pair matching this tabId from other
    // categories. The target category also drops any existing pair with the
    // same tabId before appending, which handles within-category reorder.
    const categories = data.categories.map((category) => {
      const cleaned = filterPairs(category, (entry) => entry.tabId !== tabId);
      if (category.id !== categoryId) return cleaned;
      return insertPairsAt(cleaned, cleaned.tabIds.length, [{ itemId, tabId }]);
    });
    return { ...data, categories };
  }

  // Item-level assignment without a tabId is no longer supported: categories
  // only track currently open tabs, so every assignment must identify a real
  // tab. Log a warning and leave the data unchanged.
  ztoolkit.log(
    "[vt-dataStore] assignItemToCategory called without tabId for itemId:",
    itemId,
  );
  return data;
}

export function removeItemFromAllCategories(
  data: VerticalTabsData,
  itemId: number,
  tabId?: string,
): VerticalTabsData {
  if (tabId) {
    // Tab-specific removal: only drop the pair matching this tabId.
    return {
      ...data,
      categories: data.categories.map((category) =>
        filterPairs(category, (entry) => entry.tabId !== tabId),
      ),
    };
  }

  // Item-level removal: drop all pairs for this itemId.
  return {
    ...data,
    categories: data.categories.map((category) =>
      filterPairs(category, (entry) => entry.itemId !== itemId),
    ),
  };
}

/**
 * itemId paired with a tabId inside a category.
 *
 * `tabIds` and `itemIds` are parallel arrays: the only valid pairing is by the
 * same index. The reorder-item handler used to read `itemIds[0]`, which belongs
 * to the category's first row, so moving/reordering any other row persisted a
 * wrong tabId <-> itemId pair (wrong item title/icon after a restart).
 */
export function findItemIdForTab(
  data: VerticalTabsData,
  tabId: string,
): number | undefined {
  for (const category of data.categories) {
    const index = category.tabIds.indexOf(tabId);
    if (index >= 0) return category.itemIds[index];
  }
  return undefined;
}

export function reorderItemInCategory(
  data: VerticalTabsData,
  categoryId: string,
  tabId: string,
  insertBeforeTabId: string | null, // null = move to end
): VerticalTabsData {
  return {
    ...data,
    categories: data.categories.map((category) => {
      if (category.id !== categoryId) return category;
      const index = category.tabIds.indexOf(tabId);
      if (index < 0) return category;

      const moved: ItemTabEntry = {
        itemId: category.itemIds[index],
        tabId,
      };
      const cleaned = filterPairs(category, (_entry, i) => i !== index);
      return insertPairsAt(
        cleaned,
        resolvePairInsertIndex(cleaned.tabIds, insertBeforeTabId),
        [moved],
      );
    }),
  };
}

export function reorderUncategorized(
  data: VerticalTabsData,
  tabId: string,
  itemId: number,
  insertBeforeTabId: string | null,
): VerticalTabsData {
  const order = data.uncategorizedOrder.filter((id) => id !== tabId);
  const itemIds = data.uncategorizedItemIds.filter(
    (_, i) => data.uncategorizedOrder[i] !== tabId,
  );
  insertUncategorizedPairsAt(
    order,
    itemIds,
    resolvePairInsertIndex(order, insertBeforeTabId),
    [{ itemId, tabId }],
  );
  return { ...data, uncategorizedOrder: order, uncategorizedItemIds: itemIds };
}

export interface ItemTabEntry {
  itemId: number;
  tabId: string;
}

// ── Parallel `itemIds`/`tabIds` helpers ──
//
// Categories (and the uncategorized list) store the two sides of every row as
// parallel arrays. All pair mutations below go through these helpers so the
// arrays can never drift apart; the public functions keep their exact
// signatures and ordering semantics.

function pairEntries(category: Category): ItemTabEntry[] {
  const entries: ItemTabEntry[] = [];
  for (let i = 0; i < category.tabIds.length; i++) {
    entries.push({ itemId: category.itemIds[i], tabId: category.tabIds[i] });
  }
  return entries;
}

function withPairs(category: Category, entries: ItemTabEntry[]): Category {
  return {
    ...category,
    itemIds: entries.map((entry) => entry.itemId),
    tabIds: entries.map((entry) => entry.tabId),
  };
}

/** Keep the pairs matching `keep` (predicate gets the pair and index). */
function filterPairs(
  category: Category,
  keep: (entry: ItemTabEntry, index: number) => boolean,
): Category {
  return withPairs(
    category,
    pairEntries(category).filter((entry, index) => keep(entry, index)),
  );
}

/** Insert a contiguous block of pairs at `insertAt` (appends at the end). */
function insertPairsAt(
  category: Category,
  insertAt: number,
  entries: ItemTabEntry[],
): Category {
  const pairs = pairEntries(category);
  pairs.splice(insertAt, 0, ...entries);
  return withPairs(category, pairs);
}

/** Resolve `insertBeforeTabId` to an insertion index (end when unknown). */
function resolvePairInsertIndex(
  tabIds: string[],
  insertBeforeTabId?: string | null,
): number {
  if (!insertBeforeTabId) return tabIds.length;
  const index = tabIds.indexOf(insertBeforeTabId);
  return index >= 0 ? index : tabIds.length;
}

/**
 * Same pair-filtering for the uncategorized parallel arrays.
 * `itemIdFallback` reproduces the callers' previous `?? 0` coercion (omitted →
 * the recorded value is kept as-is).
 */
function filterUncategorizedPairs(
  data: VerticalTabsData,
  keep: (tabId: string, index: number) => boolean,
  itemIdFallback?: number,
): { uncategorizedOrder: string[]; uncategorizedItemIds: number[] } {
  const uncategorizedOrder: string[] = [];
  const uncategorizedItemIds: number[] = [];
  for (let i = 0; i < data.uncategorizedOrder.length; i++) {
    const tabId = data.uncategorizedOrder[i];
    if (!keep(tabId, i)) continue;
    uncategorizedOrder.push(tabId);
    uncategorizedItemIds.push(data.uncategorizedItemIds[i] ?? itemIdFallback);
  }
  return { uncategorizedOrder, uncategorizedItemIds };
}

/** Splice a block of pairs into the uncategorized parallel arrays. */
function insertUncategorizedPairsAt(
  uncategorizedOrder: string[],
  uncategorizedItemIds: number[],
  insertAt: number,
  entries: ItemTabEntry[],
): void {
  uncategorizedOrder.splice(
    insertAt,
    0,
    ...entries.map((entry) => entry.tabId),
  );
  uncategorizedItemIds.splice(
    insertAt,
    0,
    ...entries.map((entry) => entry.itemId),
  );
}

/**
 * Insert a contiguous block of items into a category at a specific position.
 * Items are first removed from all other categories and from the uncategorized
 * list, then inserted at the computed index in the target category.
 */
export function insertItemsIntoCategoryAt(
  data: VerticalTabsData,
  categoryId: string,
  entries: ItemTabEntry[],
  insertBeforeTabId?: string | null,
): VerticalTabsData {
  const tabIdsToMove = new Set(entries.map((e) => e.tabId));

  const cleanCategories = data.categories.map((category) => {
    // Remove any existing pair whose tabId is being inserted, keeping the two
    // arrays parallel. itemId-level deduplication is intentionally not done so
    // that multiple tabs for the same item can coexist independently.
    const cleaned = filterPairs(
      category,
      (entry) => !tabIdsToMove.has(entry.tabId),
    );
    if (category.id !== categoryId) return cleaned;
    return insertPairsAt(
      cleaned,
      resolvePairInsertIndex(cleaned.tabIds, insertBeforeTabId),
      entries,
    );
  });

  return {
    ...data,
    categories: cleanCategories,
    ...filterUncategorizedPairs(data, (tabId) => !tabIdsToMove.has(tabId), 0),
  };
}

/**
 * Insert a contiguous block of items into the uncategorized list at a specific
 * position. Items are first removed from all categories by tabId only, so
 * multiple tabs for the same item remain independent.
 */
export function insertUncategorizedItemsAt(
  data: VerticalTabsData,
  entries: ItemTabEntry[],
  insertBeforeTabId?: string | null,
): VerticalTabsData {
  const tabIdsToMove = new Set(entries.map((e) => e.tabId));

  const newCategories = data.categories.map((category) =>
    filterPairs(category, (entry) => !tabIdsToMove.has(entry.tabId)),
  );

  const { uncategorizedOrder: order, uncategorizedItemIds: itemIds } =
    filterUncategorizedPairs(data, (tabId) => !tabIdsToMove.has(tabId), 0);
  insertUncategorizedPairsAt(
    order,
    itemIds,
    resolvePairInsertIndex(order, insertBeforeTabId),
    entries,
  );

  return {
    ...data,
    categories: newCategories,
    uncategorizedOrder: order,
    uncategorizedItemIds: itemIds,
  };
}

export function reorderCategories(
  data: VerticalTabsData,
  categoryId: string,
  insertBeforeCategoryId: string | null,
): VerticalTabsData {
  const categories = [...data.categories];
  const idx = categories.findIndex((c) => c.id === categoryId);
  if (idx < 0) return data;
  const [moved] = categories.splice(idx, 1);

  let insertAt: number;
  if (insertBeforeCategoryId) {
    insertAt = categories.findIndex((c) => c.id === insertBeforeCategoryId);
    if (insertAt < 0) insertAt = categories.length;
  } else {
    insertAt = categories.length;
  }

  categories.splice(insertAt, 0, moved);

  return {
    ...data,
    categories: categories.map((c, i) => ({ ...c, order: i })),
  };
}

/**
 * Remove closed or empty tabIds from categories and uncategorizedOrder.
 * Since categories only track currently open tabs, closed tabId/itemId pairs
 * are removed entirely instead of being replaced with empty strings.
 */
export function cleanStaleTabIds(
  data: VerticalTabsData,
  liveTabIds: Set<string>,
): VerticalTabsData {
  const cleanedLastReadTimes: Record<string, number> = {};
  for (const tabId of Object.keys(data.lastReadTimes)) {
    if (tabId && liveTabIds.has(tabId)) {
      cleanedLastReadTimes[tabId] = data.lastReadTimes[tabId];
    }
  }

  return {
    ...data,
    categories: data.categories.map((category) =>
      filterPairs(
        category,
        (entry) => !!entry.tabId && liveTabIds.has(entry.tabId),
      ),
    ),
    ...filterUncategorizedPairs(
      data,
      (tabId) => !!tabId && liveTabIds.has(tabId),
    ),
    lastReadTimes: cleanedLastReadTimes,
  };
}

/**
 * Make sure all currently open uncategorized tabs are represented in
 * uncategorizedOrder, preserving the existing relative order and appending any
 * missing tabs at the end.
 */
export function reconcileUncategorizedOrder(
  data: VerticalTabsData,
  liveEntries: ItemTabEntry[],
): VerticalTabsData {
  const existing = new Set(data.uncategorizedOrder);
  const appended: ItemTabEntry[] = [];
  for (const entry of liveEntries) {
    if (!existing.has(entry.tabId)) {
      appended.push(entry);
    }
  }
  if (appended.length === 0) return data;
  return {
    ...data,
    uncategorizedOrder: [
      ...data.uncategorizedOrder,
      ...appended.map((e) => e.tabId),
    ],
    uncategorizedItemIds: [
      ...data.uncategorizedItemIds,
      ...appended.map((e) => e.itemId),
    ],
  };
}

/**
 * Restore category/uncategorized tabIds after a Zotero restart.
 *
 * Zotero may assign new tabIds on session restore, so the JSON records need to
 * be matched by itemId. For each stale (closed/non-live) tabId we look for a
 * currently open tab with the same itemId that has not already been consumed by
 * another restored slot; if found we replace the tabId, otherwise we drop the
 * pair. Live tabIds that are already in the data are kept as-is.
 *
 * This is intentionally run only once at startup. Tabs opened after startup are
 * marked as new and are never restored by this function.
 */
export function restoreCategoryTabIdsAndOrder(
  data: VerticalTabsData,
  liveEntries: ItemTabEntry[],
): VerticalTabsData {
  const liveTabIds = new Set(liveEntries.map((e) => e.tabId));
  const liveTabIdsByItemId = new Map<number, string[]>();
  for (const { itemId, tabId } of liveEntries) {
    const list = liveTabIdsByItemId.get(itemId);
    if (list) {
      list.push(tabId);
    } else {
      liveTabIdsByItemId.set(itemId, [tabId]);
    }
  }

  // Live tabIds already present in the data are reserved and should not be
  // re-assigned to another restored slot.
  const consumedLiveTabIds = new Set<string>();
  for (const category of data.categories) {
    for (const tabId of category.tabIds) {
      if (liveTabIds.has(tabId)) {
        consumedLiveTabIds.add(tabId);
      }
    }
  }

  // Track old tabId -> new tabId mappings so lastReadTimes can be restored too.
  const tabIdMapping = new Map<string, string>();

  let categoriesChanged = false;
  const newCategories = data.categories.map((category) => {
    const kept: ItemTabEntry[] = [];
    for (let i = 0; i < category.tabIds.length; i++) {
      const itemId = category.itemIds[i];
      const tabId = category.tabIds[i];
      if (liveTabIds.has(tabId)) {
        kept.push({ itemId, tabId });
        continue;
      }
      categoriesChanged = true;
      const replacement = findReplacementTabId(
        itemId,
        liveTabIdsByItemId,
        consumedLiveTabIds,
      );
      if (!replacement) continue;
      kept.push({ itemId, tabId: replacement });
      consumedLiveTabIds.add(replacement);
      tabIdMapping.set(tabId, replacement);
    }
    if (kept.length !== category.tabIds.length) categoriesChanged = true;
    return withPairs(category, kept);
  });

  // Restore uncategorized order the same way.
  const newUncategorized: ItemTabEntry[] = [];
  let uncategorizedChanged = false;
  for (let i = 0; i < data.uncategorizedOrder.length; i++) {
    const tabId = data.uncategorizedOrder[i];
    let itemId = data.uncategorizedItemIds[i];
    if (!itemId) {
      // Old data may not have recorded itemIds for uncategorized tabs; try to
      // recover from the current live entries.
      const liveEntry = liveEntries.find((e) => e.tabId === tabId);
      if (liveEntry) itemId = liveEntry.itemId;
    }

    if (liveTabIds.has(tabId)) {
      newUncategorized.push({ itemId, tabId });
      continue;
    }
    const replacement = itemId
      ? findReplacementTabId(itemId, liveTabIdsByItemId, consumedLiveTabIds)
      : undefined;
    if (!replacement) {
      uncategorizedChanged = true;
      continue;
    }
    newUncategorized.push({ itemId, tabId: replacement });
    consumedLiveTabIds.add(replacement);
    tabIdMapping.set(tabId, replacement);
    uncategorizedChanged = true;
  }

  if (!categoriesChanged && !uncategorizedChanged) return data;

  // Migrate lastReadTimes keys using the same tabId mapping.
  const newLastReadTimes: Record<string, number> = {};
  for (const [tabId, time] of Object.entries(data.lastReadTimes)) {
    const mappedTabId = tabIdMapping.get(tabId);
    if (mappedTabId) {
      newLastReadTimes[mappedTabId] = time;
    } else if (liveTabIds.has(tabId)) {
      newLastReadTimes[tabId] = time;
    }
    // Closed tabs drop out of lastReadTimes.
  }

  return {
    ...data,
    categories: newCategories,
    uncategorizedOrder: newUncategorized.map((entry) => entry.tabId),
    uncategorizedItemIds: newUncategorized.map((entry) => entry.itemId),
    lastReadTimes: newLastReadTimes,
  };
}

function findReplacementTabId(
  itemId: number,
  liveTabIdsByItemId: Map<number, string[]>,
  consumedLiveTabIds: Set<string>,
): string | undefined {
  const candidates = liveTabIdsByItemId.get(itemId);
  if (!candidates) return undefined;
  for (const tabId of candidates) {
    if (!consumedLiveTabIds.has(tabId)) {
      return tabId;
    }
  }
  return undefined;
}
