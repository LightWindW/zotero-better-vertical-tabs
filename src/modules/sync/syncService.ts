import { config } from "../../../package.json";
import { dispatchVtEvent } from "../core/events";
import {
  getData,
  applySyncedData,
  getWindowLayoutSnapshot,
} from "../track/categoryManager";
import {
  getDataFilePathForReset,
  type VerticalTabsData,
} from "../track/dataStore";
import {
  getMainWindows,
  getOpenedPDFs,
  getZoteroTabs,
  removeTabsFromTrackingSilently,
  scanOpenedTabs,
  syncTabOrderToNative,
} from "../track/itemTracker";
import {
  getDocSyncWindowId,
  getOrCreateDocSyncWindowId,
  getWindowSessionRestoreIndex,
  isDocDissolving,
  isWindowDissolving,
  setDocSyncWindowId,
} from "../track/windowSessionOrder";
import { openItemAsNewTab } from "../track/tabOpener";
import {
  loadSavedCategories,
  saveSavedCategories,
  type SavedCategory,
} from "../save/savedCategoryStore";
import {
  deleteCardFigure,
  getCardFigureDigest,
  importCardFigureBytes,
  listCardFigureItemIds,
  readCardFigureBytes,
} from "../ui/cardFigure";
import {
  createEmptySyncDocument,
  hasExpiredTombstones,
  mergeSyncDocuments,
  parseSyncDocument,
  syncTabId,
  type SyncCategoryRecord,
  type SyncDocument,
  type SyncFigureRecord,
  type SyncRecord,
  type SyncSavedCategoryRecord,
  type SyncTabRecord,
  type SyncWindowCategory,
  type SyncWindowRecord,
  type SyncWindowTab,
} from "./syncModel";
import {
  getSyncFilePath,
  getSyncFiguresDirectory,
  getSyncStorageDirectory,
  isSyncEnabled,
  migrateDefaultSyncLocation,
  refreshSyncIconVisibility,
  shouldSyncSavedCategories,
  shouldSyncUncategorized,
} from "./syncPreferences";
import { setSyncCloudFileUpdatedAt } from "./syncStatus";
import { getString } from "../../utils/locale";
import { setPref } from "../../utils/prefs";
import { showToast } from "../ui/toast";

const LOCAL_STATE_FILE_NAME = "BVT-sync-local-state.json";
const SYNC_DEBOUNCE_MS = 30_000;
const SYNC_POLL_MS = 60_000;
const SYNC_WATCH_DEBOUNCE_MS = 2_500;
const SYNC_INTERACTION_RETRY_MS = 1_000;
const PREF_NAMESPACE = config.prefsPrefix;

interface LocalSyncState {
  deviceId: string;
  dirty: boolean;
  lastImportedAt: number;
  syncUncategorized: boolean;
  syncSavedCategories: boolean;
  pendingFigureIds: number[];
  /** Window sync IDs explicitly removed locally (dissolve or permanent close). */
  removedWindowIds: string[];
  baseline: SyncDocument;
}

type SyncAction = "check" | "download" | "flush" | "upload";

const attachedDocuments = new Map<Document, EventListener[]>();
let localState: LocalSyncState | null = null;
let localStateWriteQueue: Promise<void> = Promise.resolve();
let syncQueue: Promise<void> = Promise.resolve();
let applyingSync = 0;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let watchTimer: ReturnType<typeof setTimeout> | null = null;
let interactionTimer: ReturnType<typeof setTimeout> | null = null;
let watcher: any = null;
let watchedDirectory = "";
let focusWindow: Window | null = null;
let lastObservedFileMtime = 0;
let preferenceObserverIds: symbol[] = [];
let lastFileUpdatedAt = 0;
let quitStarted = false;
let closeUpload: Promise<void> | null = null;
let shutdownCleanup: (() => void) | null = null;
/** In-memory mirror of removed window IDs so close hooks see removals immediately. */
const explicitlyRemovedWindowIds = new Set<string>();

/** Capture tabs before window teardown, then bypass the upload debounce. */
export function flushSyncBeforeClose(): Promise<void> {
  if (closeUpload) return closeUpload;
  if (!isSyncEnabled() || !localState || !attachedDocuments.size) {
    return Promise.resolve();
  }
  stopPolling();
  const state = localState;
  // collectLocalDocument reads tabs/categories before its first await.
  const snapshot = collectLocalDocument(state);
  const pending = syncQueue.then(async () => {
    const raw = await snapshot;
    const candidate = makeLocalCandidate(state, raw, Date.now());
    if (!state.dirty && sameDocumentContent(candidate, state.baseline)) return;
    // Keep dirty persisted if reading or writing the shared location fails.
    state.dirty = true;
    await saveLocalState();
    const shared = await readSharedDocument(state.deviceId);
    const merged = mergeSyncDocuments(candidate, shared, { now: Date.now() });
    const written = await writeSharedDocument(merged, state);
    // Remote changes have not been applied to the closing UI. Retain the local
    // snapshot as baseline and force a fresh merge on the next startup.
    state.baseline = candidate;
    state.lastImportedAt = 0;
    state.dirty = false;
    lastFileUpdatedAt = written.updatedAt;
    setSyncCloudFileUpdatedAt(written.updatedAt);
    await saveLocalState();
  });
  closeUpload = pending.catch((error) => logSyncError("close upload", error));
  syncQueue = closeUpload;
  void closeUpload.finally(() => {
    if (!quitStarted) closeUpload = null;
  });
  return closeUpload;
}

export function registerSyncShutdown(): void {
  if (shutdownCleanup) return;
  const { AsyncShutdown } = ChromeUtils.importESModule(
    "resource://gre/modules/AsyncShutdown.sys.mjs",
  );
  const observer = {
    observe() {
      quitStarted = true;
      void flushSyncBeforeClose();
    },
  };
  // Capture before windows are destroyed, then keep file IO alive until done.
  const blocker = () => closeUpload ?? Promise.resolve();
  Services.obs.addObserver(observer, "quit-application-granted");
  AsyncShutdown.profileBeforeChange.addBlocker(
    "Better Vertical Tabs: upload pending tab sync",
    blocker,
  );
  shutdownCleanup = () => {
    Services.obs.removeObserver(observer, "quit-application-granted");
    AsyncShutdown.profileBeforeChange.removeBlocker(blocker);
  };
}

export function unregisterSyncShutdown(): void {
  shutdownCleanup?.();
  shutdownCleanup = null;
}

function localStatePath(): string {
  return PathUtils.join(
    Zotero.getStorageDirectory().path,
    LOCAL_STATE_FILE_NAME,
  );
}

function createDeviceId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

async function loadLocalState(): Promise<LocalSyncState> {
  if (localState) return localState;

  const path = localStatePath();
  try {
    if (await IOUtils.exists(path)) {
      const parsed = JSON.parse(await IOUtils.readUTF8(path));
      const baseline = parseSyncDocument(parsed?.baseline);
      if (
        parsed &&
        typeof parsed.deviceId === "string" &&
        parsed.deviceId &&
        baseline
      ) {
        localState = {
          deviceId: parsed.deviceId,
          dirty: parsed.dirty === true,
          lastImportedAt: Number.isFinite(parsed.lastImportedAt)
            ? parsed.lastImportedAt
            : 0,
          syncUncategorized:
            typeof parsed.syncUncategorized === "boolean"
              ? parsed.syncUncategorized
              : shouldSyncUncategorized(),
          syncSavedCategories:
            typeof parsed.syncSavedCategories === "boolean"
              ? parsed.syncSavedCategories
              : shouldSyncSavedCategories(),
          pendingFigureIds: Array.isArray(parsed.pendingFigureIds)
            ? parsed.pendingFigureIds.filter(
                (itemId: unknown): itemId is number =>
                  Number.isInteger(itemId) && Number(itemId) > 0,
              )
            : [],
          removedWindowIds: Array.isArray(parsed.removedWindowIds)
            ? parsed.removedWindowIds.filter(
                (id: unknown): id is string =>
                  typeof id === "string" && !!id,
              )
            : [],
          baseline,
        };
        lastFileUpdatedAt = localState.lastImportedAt;
        setSyncCloudFileUpdatedAt(lastFileUpdatedAt);
        return localState;
      }
    }
  } catch (error) {
    ztoolkit.log("Failed to load cross-device sync state:", error);
  }

  const deviceId = createDeviceId();
  localState = {
    deviceId,
    dirty: false,
    lastImportedAt: 0,
    syncUncategorized: shouldSyncUncategorized(),
    syncSavedCategories: shouldSyncSavedCategories(),
    pendingFigureIds: [],
    removedWindowIds: [],
    baseline: createEmptySyncDocument(deviceId, 0),
  };
  await saveLocalState();
  return localState;
}

function saveLocalState(): Promise<void> {
  const state = localState;
  if (!state) return Promise.resolve();
  const pending = localStateWriteQueue.then(async () => {
    const path = localStatePath();
    await IOUtils.writeUTF8(path, JSON.stringify(state), {
      tmpPath: `${path}.tmp`,
      flush: true,
    });
  });
  localStateWriteQueue = pending.catch(() => {});
  return pending;
}

function logSyncError(action: string, error: unknown): void {
  ztoolkit.log(`Cross-device sync ${action} failed:`, error);
}

function dispatchSyncStatus(doc: Document, updatedAt: number): void {
  dispatchVtEvent(doc, "vertical-tabs:sync-status", { updatedAt });
}

async function readSharedDocument(deviceId: string): Promise<SyncDocument> {
  const path = getSyncFilePath();
  if (!(await IOUtils.exists(path)))
    return createEmptySyncDocument(deviceId, 0);

  const value = JSON.parse(await IOUtils.readUTF8(path));
  const parsed = parseSyncDocument(value);
  if (!parsed) throw new Error("Unsupported or invalid sync configuration");
  return parsed;
}

async function readLocalDataModificationTime(): Promise<number> {
  try {
    if (await IOUtils.exists(getDataFilePathForReset())) {
      return (await IOUtils.stat(getDataFilePathForReset())).lastModified ?? 0;
    }
  } catch {
    // Missing local data is handled as an empty first-sync baseline.
  }
  return 0;
}

function isWinDissolvingSafe(win: Window): boolean {
  try {
    return (
      typeof isWindowDissolving === "function" && isWindowDissolving(win)
    );
  } catch {
    return false;
  }
}

function isDocDissolvingSafe(doc: Document): boolean {
  try {
    return typeof isDocDissolving === "function" && isDocDissolving(doc);
  } catch {
    return false;
  }
}

function getWindowLayoutSnapshotSafe(
  doc: Document,
): VerticalTabsData | undefined {
  try {
    return typeof getWindowLayoutSnapshot === "function"
      ? getWindowLayoutSnapshot(doc)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Live main windows (excluding closing/dissolving panes). */
function getLiveMainWindowsSafe(): Window[] {
  try {
    const list =
      typeof getMainWindows === "function" ? getMainWindows() : [];
    return (list || []).filter(
      (w) =>
        w &&
        !(w as any).closed &&
        !!w.document &&
        !isWinDissolvingSafe(w) &&
        !isDocDissolvingSafe(w.document),
    );
  } catch {
    return [];
  }
}

/** Item (non-library) tabs currently open in a specific window. */
function getItemTabEntriesInWindow(
  doc: Document,
): Array<{ itemId: number; tabId: string; closable: boolean }> {
  const result: Array<{ itemId: number; tabId: string; closable: boolean }> =
    [];
  const seenTabIds = new Set<string>();
  try {
    const internalTabs = ((getZoteroTabs(doc) as any)?._tabs ??
      []) as any[];
    for (const tab of internalTabs) {
      const tabId = String(tab?.id ?? "");
      const itemId = Number(tab?.data?.itemID ?? 0);
      if (!tabId || !(itemId > 0) || seenTabIds.has(tabId)) continue;
      seenTabIds.add(tabId);
      result.push({
        itemId,
        tabId,
        closable: tab?.closable !== false,
      });
    }
  } catch {
    // Ignore tab bars not ready yet.
  }
  try {
    for (const pdf of getOpenedPDFs(doc) || []) {
      if (!pdf?.tabId || !pdf?.itemId || seenTabIds.has(pdf.tabId)) continue;
      seenTabIds.add(pdf.tabId);
      result.push({ itemId: pdf.itemId, tabId: pdf.tabId, closable: true });
    }
  } catch {
    // itemTracker may not have scanned this window yet.
  }
  return result;
}

/**
 * Capture one window's independent layout. Returns null when that window's
 * BVT layout is not initialized yet — callers then preserve its prior synced
 * window record instead of overwriting it with an empty layout.
 * Fully synchronous before returning so close-time snapshots run before tab teardown.
 */
function collectWindowLayoutRecord(
  win: Window,
  deviceId: string,
  now: number,
): SyncWindowRecord | null {
  const doc = win.document;
  if (!doc || isDocDissolvingSafe(doc)) return null;
  const layout = getWindowLayoutSnapshotSafe(doc);
  if (!layout) return null;

  let syncWindowId = getDocSyncWindowId(doc);
  if (!syncWindowId && typeof getOrCreateDocSyncWindowId === "function") {
    syncWindowId = getOrCreateDocSyncWindowId(doc);
  }
  if (!syncWindowId) return null;
  // A window just marked for permanent removal must not be re-collected while
  // it is still finishing teardown.
  if (explicitlyRemovedWindowIds.has(syncWindowId)) return null;

  const entries = getItemTabEntriesInWindow(doc);
  const liveTabIds = new Set(entries.map((entry) => entry.tabId));
  const itemIdByTabId = new Map(
    entries.map((entry) => [entry.tabId, entry.itemId] as const),
  );
  const seenItemIds = new Set<number>();

  const orderedCategories = [...layout.categories].sort(
    (a, b) => a.order - b.order,
  );
  const categories: SyncWindowCategory[] = orderedCategories.map(
    (category, index) => ({
      id: category.id,
      name: category.name,
      order: index,
      ...(category.color !== undefined ? { color: category.color } : {}),
      collapsed: category.collapsed ?? false,
    }),
  );
  const categoryIds = new Set(categories.map((category) => category.id));
  const collectedTabs: SyncWindowTab[] = [];

  for (const category of orderedCategories) {
    const categoryId = categoryIds.has(category.id) ? category.id : null;
    let orderInCategory = 0;
    category.tabIds.forEach((tabId, i) => {
      if (!liveTabIds.has(tabId)) return;
      const itemId =
        itemIdByTabId.get(tabId) || category.itemIds[i] || 0;
      if (!itemId || seenItemIds.has(itemId)) return;
      seenItemIds.add(itemId);
      collectedTabs.push({
        itemId,
        categoryId,
        order: orderInCategory++,
      });
    });
  }

  let nextUncatOrder = 0;
  layout.uncategorizedOrder.forEach((tabId, i) => {
    if (!liveTabIds.has(tabId)) return;
    const itemId =
      itemIdByTabId.get(tabId) || layout.uncategorizedItemIds[i] || 0;
    if (!itemId || seenItemIds.has(itemId)) return;
    seenItemIds.add(itemId);
    collectedTabs.push({
      itemId,
      categoryId: null,
      order: nextUncatOrder++,
    });
  });

  // Include any item tabs open in the window that BVT layout hasn't placed yet.
  for (const entry of entries) {
    if (seenItemIds.has(entry.itemId)) continue;
    seenItemIds.add(entry.itemId);
    collectedTabs.push({
      itemId: entry.itemId,
      categoryId: null,
      order: nextUncatOrder++,
    });
  }

  collectedTabs.sort(
    (a, b) =>
      (a.categoryId === null ? 1 : 0) - (b.categoryId === null ? 1 : 0) ||
      (a.categoryId ?? "").localeCompare(b.categoryId ?? "") ||
      a.order - b.order ||
      a.itemId - b.itemId,
  );
  const orderByCategory = new Map<string | null, number>();
  const tabs: SyncWindowTab[] = collectedTabs.map((entry) => {
    const nextOrder = orderByCategory.get(entry.categoryId) ?? 0;
    orderByCategory.set(entry.categoryId, nextOrder + 1);
    return {
      itemId: entry.itemId,
      categoryId: entry.categoryId,
      order: nextOrder,
    };
  });

  let slot: number | undefined;
  try {
    slot =
      typeof getWindowSessionRestoreIndex === "function"
        ? getWindowSessionRestoreIndex(win)
        : undefined;
  } catch {
    slot = undefined;
  }

  return {
    id: syncWindowId,
    ...(typeof slot === "number" ? { slot } : {}),
    categories,
    tabs,
    updatedAt: now,
    deviceId,
  };
}

/** Legacy flat tab/category snapshot of one window (union fallback). */
function collectLegacyTabsAndCategories(
  primaryDoc: Document | undefined,
  deviceId: string,
  now: number,
): { tabs: SyncTabRecord[]; categories: SyncCategoryRecord[] } {
  const data = getData(primaryDoc);
  const categories: SyncCategoryRecord[] = data.categories.map(
    (category) => ({
      id: category.id,
      name: category.name,
      order: category.order,
      color: category.color,
      collapsed: category.collapsed,
      updatedAt: now,
      deviceId,
    }),
  );

  const categoryForTab = new Map<
    string,
    { categoryId: string; order: number }
  >();
  for (const category of data.categories) {
    category.tabIds.forEach((tabId, order) => {
      if (tabId)
        categoryForTab.set(tabId, { categoryId: category.id, order });
    });
  }

  const itemIdByTabId = new Map<string, number>();
  for (const category of data.categories) {
    category.tabIds.forEach((tabId, index) => {
      if (tabId && category.itemIds[index]) {
        itemIdByTabId.set(tabId, category.itemIds[index]);
      }
    });
  }
  data.uncategorizedOrder.forEach((tabId, index) => {
    const itemId = data.uncategorizedItemIds[index];
    if (tabId && itemId) itemIdByTabId.set(tabId, itemId);
  });

  const tabsByItemId = new Map<number, SyncTabRecord>();
  let nextUncategorizedOrder = data.uncategorizedOrder.length;
  for (const pdf of getOpenedPDFs(primaryDoc)) {
    const location = categoryForTab.get(pdf.tabId);
    const uncategorizedIndex =
      data.uncategorizedOrder.indexOf(pdf.tabId);
    const itemId = pdf.itemId || itemIdByTabId.get(pdf.tabId) || 0;
    if (!itemId || tabsByItemId.has(itemId)) continue;
    const order =
      location?.order ??
      (uncategorizedIndex >= 0
        ? uncategorizedIndex
        : nextUncategorizedOrder++);
    tabsByItemId.set(itemId, {
      id: syncTabId(itemId),
      itemId,
      open: true,
      categoryId: location?.categoryId ?? null,
      order,
      updatedAt: now,
      deviceId,
    });
  }
  return {
    tabs: [...tabsByItemId.values()].sort((a, b) =>
      a.id.localeCompare(b.id),
    ),
    categories: categories.sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    ),
  };
}

/** Union of all open windows' layouts into legacy flat fields for v1 readers. */
function buildLegacyUnionFromWindows(
  windowRecords: SyncWindowRecord[],
  deviceId: string,
  now: number,
): { tabs: SyncTabRecord[]; categories: SyncCategoryRecord[] } {
  const categoryMap = new Map<string, SyncCategoryRecord>();
  for (const win of windowRecords) {
    for (const category of win.categories) {
      if (!categoryMap.has(category.id)) {
        categoryMap.set(category.id, {
          id: category.id,
          name: category.name,
          order: category.order,
          ...(category.color !== undefined
            ? { color: category.color }
            : {}),
          ...(category.collapsed !== undefined
            ? { collapsed: category.collapsed }
            : {}),
          updatedAt: now,
          deviceId,
        });
      }
    }
  }
  const tabsByItemId = new Map<number, SyncTabRecord>();
  for (const win of windowRecords) {
    for (const tab of win.tabs) {
      if (tabsByItemId.has(tab.itemId)) continue;
      tabsByItemId.set(tab.itemId, {
        id: syncTabId(tab.itemId),
        itemId: tab.itemId,
        open: true,
        categoryId: categoryMap.has(tab.categoryId ?? "")
          ? tab.categoryId
          : null,
        order: tab.order,
        updatedAt: now,
        deviceId,
      });
    }
  }
  return {
    tabs: [...tabsByItemId.values()].sort((a, b) =>
      a.id.localeCompare(b.id),
    ),
    categories: [...categoryMap.values()].sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    ),
  };
}

async function collectLocalDocument(
  state: LocalSyncState,
): Promise<SyncDocument> {
  const now = Date.now();
  const openWins = getLiveMainWindowsSafe();

  // Capture window layouts synchronously before the first await so close/quit
  // uploads always see the pre-teardown layouts.
  const windowRecords = openWins
    .map((win) => collectWindowLayoutRecord(win, state.deviceId, now))
    .filter((record): record is SyncWindowRecord => !!record)
    .sort((a, b) => a.id.localeCompare(b.id));

  const legacy =
    windowRecords.length > 0
      ? buildLegacyUnionFromWindows(windowRecords, state.deviceId, now)
      : collectLegacyTabsAndCategories(
          openWins[0]?.document,
          state.deviceId,
          now,
        );

  const savedCollection = await loadSavedCategories();
  const savedCategories: SyncSavedCategoryRecord[] =
    savedCollection.categories.map((category) => ({
      id: category.id,
      name: category.name,
      itemIds: [...category.itemIds],
      color: category.color,
      itemSnapshots: category.itemSnapshots,
      updatedAt: now,
      deviceId: state.deviceId,
    }));

  const figureIds = await listCardFigureItemIds();
  const figures: SyncFigureRecord[] = [];
  for (const itemId of figureIds) {
    figures.push({
      id: String(itemId),
      itemId,
      fileName: `${itemId}.png`,
      sha256: (await getCardFigureDigest(itemId)) ?? undefined,
      updatedAt: now,
      deviceId: state.deviceId,
    });
  }

  return {
    formatVersion: 1,
    updatedAt: now,
    deviceId: state.deviceId,
    purgedBefore: state.baseline.purgedBefore,
    tabs: legacy.tabs,
    categories: legacy.categories,
    windows: windowRecords,
    savedCategories: savedCategories.sort((a, b) => a.id.localeCompare(b.id)),
    figures: figures.sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function reconcileRecords<T extends SyncRecord>(
  baseline: T[],
  current: T[],
  deviceId: string,
  now: number,
  preserveAbsentIds = new Set<string>(),
  forceUpdateIds = new Set<string>(),
): T[] {
  const baselineById = new Map(baseline.map((record) => [record.id, record]));
  const currentIds = new Set(current.map((record) => record.id));
  const result: T[] = [];

  for (const record of current) {
    const previous = baselineById.get(record.id);
    if (
      previous &&
      !previous.deleted &&
      !forceUpdateIds.has(record.id) &&
      sameRecordPayload(previous, record)
    ) {
      result.push({
        ...record,
        updatedAt: previous.updatedAt,
        deviceId: previous.deviceId,
      });
    } else {
      result.push({
        ...record,
        updatedAt: Math.max(now, (previous?.updatedAt ?? now - 1) + 1),
        deviceId,
      });
    }
  }

  for (const previous of baseline) {
    if (currentIds.has(previous.id)) continue;
    if (preserveAbsentIds.has(previous.id) || previous.deleted) {
      result.push(previous);
    } else {
      result.push({
        ...previous,
        updatedAt: Math.max(now, previous.updatedAt + 1),
        deviceId,
        deleted: true,
        ...("open" in previous ? { open: false } : {}),
      });
    }
  }
  return result;
}

function sameRecordPayload(a: SyncRecord, b: SyncRecord): boolean {
  const payload = (record: SyncRecord) => {
    const {
      updatedAt: _updatedAt,
      deviceId: _deviceId,
      deleted: _deleted,
      ...rest
    } = record as SyncRecord & Record<string, unknown>;
    return JSON.stringify(rest);
  };
  return payload(a) === payload(b);
}

function sortRecordsById<T extends SyncRecord>(records: T[]): T[] {
  return [...records].sort((a, b) => a.id.localeCompare(b.id));
}

function getRemovedWindowIdSet(state: LocalSyncState): Set<string> {
  const removed = new Set<string>(explicitlyRemovedWindowIds);
  for (const id of state.removedWindowIds ?? []) removed.add(id);
  return removed;
}

function pruneRemovedWindowIds(state: LocalSyncState): void {
  const baselineById = new Map(
    (state.baseline.windows ?? []).map((record) => [record.id, record]),
  );
  for (const id of [...(state.removedWindowIds ?? [])]) {
    if (baselineById.get(id)?.deleted === true) {
      state.removedWindowIds = (state.removedWindowIds ?? []).filter(
        (entry) => entry !== id,
      );
      explicitlyRemovedWindowIds.delete(id);
    }
  }
}

/**
 * Permanently remove a window's tabs/categories from cross-device sync.
 * Called ONLY for "Dissolve Window" or manual close while "restore manually
 * closed windows" is disabled (never for × close with restore enabled or quit).
 * Accepts a Window or a known syncWindowId string.
 */
export function notifySyncWindowRemoved(
  winOrSyncWindowId: Window | string,
): void {
  try {
    const syncWindowId =
      typeof winOrSyncWindowId === "string"
        ? winOrSyncWindowId
        : winOrSyncWindowId?.document
          ? getDocSyncWindowId(winOrSyncWindowId.document)
          : undefined;
    if (!syncWindowId) return;

    explicitlyRemovedWindowIds.add(syncWindowId);
    if (localState) {
      const existing = localState.removedWindowIds ?? [];
      if (!existing.includes(syncWindowId)) {
        localState.removedWindowIds = [...existing, syncWindowId];
      }
      void saveLocalState().catch(() => {});
    } else {
      void loadLocalState()
        .then((state) => {
          const existing = state.removedWindowIds ?? [];
          if (!existing.includes(syncWindowId)) {
            state.removedWindowIds = [...existing, syncWindowId];
            return saveLocalState();
          }
          return undefined;
        })
        .catch(() => {});
    }

    if (quitStarted || !isSyncEnabled()) return;
    void syncNow("upload").catch((error) =>
      logSyncError("remove window", error),
    );
  } catch {
    // Window teardown must never be blocked by sync bookkeeping.
  }
}

function sameDocumentContent(a: SyncDocument, b: SyncDocument): boolean {
  return (
    a.purgedBefore === b.purgedBefore &&
    JSON.stringify(a.tabs) === JSON.stringify(b.tabs) &&
    JSON.stringify(a.categories) === JSON.stringify(b.categories) &&
    JSON.stringify(a.savedCategories) === JSON.stringify(b.savedCategories) &&
    JSON.stringify(a.figures) === JSON.stringify(b.figures) &&
    JSON.stringify(a.windows ?? []) === JSON.stringify(b.windows ?? [])
  );
}

function makeLocalCandidate(
  state: LocalSyncState,
  raw: SyncDocument,
  now: number,
): SyncDocument {
  const preserveUncategorized = new Set<string>();
  const forceTabs = new Set<string>();
  const syncUncategorized = shouldSyncUncategorized();
  const syncSaved = shouldSyncSavedCategories();

  if (!syncUncategorized) {
    for (const record of state.baseline.tabs) {
      if (record.categoryId === null) preserveUncategorized.add(record.id);
    }
    for (const record of raw.tabs) {
      if (record.categoryId === null) preserveUncategorized.add(record.id);
    }
  } else if (!state.syncUncategorized) {
    for (const record of raw.tabs) {
      if (record.categoryId === null) forceTabs.add(record.id);
    }
  }

  const rawSavedIds = new Set(raw.savedCategories.map((record) => record.id));
  const preserveSaved = new Set<string>();
  const forceSaved = new Set<string>();
  if (!syncSaved) {
    for (const record of state.baseline.savedCategories) {
      preserveSaved.add(record.id);
    }
    for (const id of rawSavedIds) preserveSaved.add(id);
  } else if (!state.syncSavedCategories) {
    for (const record of raw.savedCategories) forceSaved.add(record.id);
  }

  // Preserve every baseline window layout that is absent locally, EXCEPT the
  // ones explicitly removed via dissolve / permanent manual close. This is
  // what keeps ×-closed (restore-enabled) windows and other devices' windows
  // in sync instead of turning their absence into deletions.
  const removedWindowIds = getRemovedWindowIdSet(state);
  const preserveWindows = new Set<string>();
  for (const record of state.baseline.windows ?? []) {
    if (record.deleted) continue;
    if (removedWindowIds.has(record.id)) continue;
    preserveWindows.add(record.id);
  }

  return {
    ...raw,
    purgedBefore: state.baseline.purgedBefore,
    tabs: sortRecordsById(
      reconcileRecords(
        state.baseline.tabs,
        syncUncategorized
          ? raw.tabs
          : raw.tabs.filter((record) => record.categoryId !== null),
        state.deviceId,
        now,
        preserveUncategorized,
        forceTabs,
      ),
    ),
    categories: sortRecordsById(
      reconcileRecords(
        state.baseline.categories,
        raw.categories,
        state.deviceId,
        now,
      ),
    ),
    windows: sortRecordsById(
      reconcileRecords(
        state.baseline.windows ?? [],
        raw.windows ?? [],
        state.deviceId,
        now,
        preserveWindows,
      ),
    ),
    savedCategories: sortRecordsById(
      reconcileRecords(
        state.baseline.savedCategories,
        syncSaved ? raw.savedCategories : [],
        state.deviceId,
        now,
        preserveSaved,
        forceSaved,
      ),
    ),
    figures: sortRecordsById(
      reconcileRecords(
        state.baseline.figures,
        raw.figures,
        state.deviceId,
        now,
      ),
    ),
  };
}

function anchorFirstSyncToShared(
  candidate: SyncDocument,
  shared: SyncDocument,
  localDataMtime: number,
): SyncDocument {
  const latestByName = <T extends SyncRecord & { name: string }>(
    records: T[],
  ): Map<string, T> => {
    const latest = new Map<string, T>();
    for (const record of records) {
      if (record.deleted) continue;
      const key = record.name.trim().toLowerCase();
      const current = latest.get(key);
      if (
        !current ||
        record.updatedAt > current.updatedAt ||
        (record.updatedAt === current.updatedAt &&
          record.deviceId.localeCompare(current.deviceId) > 0)
      ) {
        latest.set(key, record);
      }
    }
    return latest;
  };
  const sharedCategoriesByName = latestByName(shared.categories);
  const categoryIdMap = new Map<string, string>();
  const categories = candidate.categories.map((record) => {
    const match = sharedCategoriesByName.get(record.name.trim().toLowerCase());
    if (match) categoryIdMap.set(record.id, match.id);
    return match
      ? { ...record, id: match.id, updatedAt: Number.MIN_SAFE_INTEGER }
      : {
          ...record,
          updatedAt:
            shared.purgedBefore > 0 ? localDataMtime : record.updatedAt,
        };
  });
  const sharedTabs = new Map(shared.tabs.map((record) => [record.id, record]));
  const tabs = candidate.tabs.map((record) => {
    const sharedRecord = sharedTabs.get(record.id);
    const categoryId = record.categoryId
      ? (categoryIdMap.get(record.categoryId) ?? record.categoryId)
      : null;
    return {
      ...record,
      categoryId,
      updatedAt: sharedRecord
        ? Number.MIN_SAFE_INTEGER
        : shared.purgedBefore > 0
          ? localDataMtime
          : record.updatedAt,
    };
  });
  const sharedSavedByName = latestByName(shared.savedCategories);
  const savedCategories = candidate.savedCategories.map((record) => {
    const match = sharedSavedByName.get(record.name.trim().toLowerCase());
    return match
      ? { ...record, id: match.id, updatedAt: Number.MIN_SAFE_INTEGER }
      : {
          ...record,
          updatedAt:
            shared.purgedBefore > 0 ? localDataMtime : record.updatedAt,
        };
  });
  const sharedFigures = new Map(
    shared.figures.map((record) => [record.id, record]),
  );
  const figures = candidate.figures.map((record) => ({
    ...record,
    updatedAt: sharedFigures.has(record.id)
      ? Number.MIN_SAFE_INTEGER
      : shared.purgedBefore > 0
        ? localDataMtime
        : record.updatedAt,
  }));

  // Anchor local windows to existing shared window records (by exact sync id
  // first, then by shared-item overlap) so a device's first sync updates the
  // shared windows instead of duplicating every window under a fresh ID.
  const sharedActiveWindows = (shared.windows ?? []).filter(
    (record) => !record.deleted,
  );
  const sharedWindowsById = new Map(
    sharedActiveWindows.map((record) => [record.id, record]),
  );
  const claimedSharedWindowIds = new Set<string>();
  const windowMatches = new Map<string, SyncWindowRecord>();
  for (const record of candidate.windows ?? []) {
    const exact = sharedWindowsById.get(record.id);
    if (exact && !claimedSharedWindowIds.has(exact.id)) {
      claimedSharedWindowIds.add(exact.id);
      windowMatches.set(record.id, exact);
    }
  }
  const pendingCandidates = (candidate.windows ?? []).filter(
    (record) => !windowMatches.has(record.id),
  );
  while (pendingCandidates.length) {
    let bestIdx = -1;
    let bestTarget: SyncWindowRecord | null = null;
    let bestScore = 0;
    for (let i = 0; i < pendingCandidates.length; i++) {
      const localWin = pendingCandidates[i];
      const localItemIds = new Set(
        localWin.tabs.map((tab) => tab.itemId),
      );
      for (const target of sharedActiveWindows) {
        if (claimedSharedWindowIds.has(target.id)) continue;
        let overlap = 0;
        for (const tab of target.tabs) {
          if (localItemIds.has(tab.itemId)) overlap++;
        }
        if (overlap > bestScore) {
          bestScore = overlap;
          bestIdx = i;
          bestTarget = target;
        }
      }
    }
    const next = pendingCandidates.splice(
      bestIdx >= 0 ? bestIdx : 0,
      1,
    )[0];
    if (bestTarget) {
      claimedSharedWindowIds.add(bestTarget.id);
      windowMatches.set(next.id, bestTarget);
    }
  }
  const windows = sortRecordsById(
    (candidate.windows ?? []).map((record) => {
      const match = windowMatches.get(record.id);
      if (match) {
        return {
          ...record,
          id: match.id,
          updatedAt: Number.MIN_SAFE_INTEGER,
        };
      }
      return {
        ...record,
        updatedAt:
          shared.purgedBefore > 0 ? localDataMtime : record.updatedAt,
      };
    }),
  );

  return {
    ...candidate,
    tabs,
    categories,
    windows,
    savedCategories,
    figures,
  };
}

function hasFirstSyncLocalChanges(
  candidate: SyncDocument,
  shared: SyncDocument,
): boolean {
  const collections = [
    [candidate.tabs, shared.tabs],
    [candidate.categories, shared.categories],
    [candidate.savedCategories, shared.savedCategories],
    [candidate.figures, shared.figures],
    [candidate.windows ?? [], shared.windows ?? []],
  ] as const;
  return collections.some(([localRecords, sharedRecords]) => {
    const sharedIds = new Set(sharedRecords.map((record) => record.id));
    return localRecords.some(
      (record) =>
        !sharedIds.has(record.id) && record.updatedAt >= shared.purgedBefore,
    );
  });
}

function getDocSyncWindowIdSafe(doc: Document): string | undefined {
  try {
    return typeof getDocSyncWindowId === "function"
      ? getDocSyncWindowId(doc)
      : undefined;
  } catch {
    return undefined;
  }
}

function setDocSyncWindowIdSafe(
  doc: Document,
  id: string | undefined,
): void {
  try {
    if (typeof setDocSyncWindowId === "function")
      setDocSyncWindowId(doc, id);
  } catch {
    // Best effort only.
  }
}

function getWindowSlotSafe(win: Window): number | undefined {
  try {
    return typeof getWindowSessionRestoreIndex === "function"
      ? getWindowSessionRestoreIndex(win)
      : undefined;
  } catch {
    return undefined;
  }
}

async function applyMergedDocument(
  merged: SyncDocument,
  state: LocalSyncState,
  doc?: Document,
  retryFiguresOnly = false,
): Promise<void> {
  applyingSync++;
  try {
    const allWindowRecords = merged.windows ?? [];
    const activeWindowRecords = allWindowRecords.filter(
      (record) => !record.deleted,
    );

    if (activeWindowRecords.length > 0) {
      // Apply each synced window's layout to open windows (upload & download
      // both apply to all windows). Tombstoned windows are simply forgotten
      // from sync — they never force-close a local window.
      await applyWindowRecordsToOpenWindows(state, activeWindowRecords);
    } else if (allWindowRecords.length === 0) {
      // Legacy v1 shared file with no window records yet: keep classic
      // single-window behavior on the target/primary window.
      const legacyTarget = doc ?? getLiveMainWindowsSafe()[0]?.document;
      if (legacyTarget) {
        await applyLegacyMergedDocumentToDoc(
          merged,
          state,
          legacyTarget,
        );
      }
    }

    await applySavedCategories(merged);
    await applyFigures(merged, state, retryFiguresOnly);
  } finally {
    applyingSync = Math.max(0, applyingSync - 1);
  }
}

async function applyWindowRecordsToOpenWindows(
  state: LocalSyncState,
  activeWindowRecords: SyncWindowRecord[],
): Promise<void> {
  const openWins = getLiveMainWindowsSafe().filter(
    (win) => !!getWindowLayoutSnapshotSafe(win.document),
  );
  if (!openWins.length || !activeWindowRecords.length) return;

  const winLiveItemIds = openWins.map(
    (win) =>
      new Set(
        getItemTabEntriesInWindow(win.document).map(
          (entry) => entry.itemId,
        ),
      ),
  );
  const winSlots = openWins.map((win) => getWindowSlotSafe(win));

  const pairs: Array<{ record: SyncWindowRecord; winIndex: number }> = [];
  const usedRecords = new Set<string>();
  const usedWins = new Set<number>();

  // Pass 1: exact sync window ID (stable across restarts and sync cycles).
  for (const record of activeWindowRecords) {
    const found = openWins.findIndex(
      (win, index) =>
        !usedWins.has(index) &&
        getDocSyncWindowIdSafe(win.document) === record.id,
    );
    if (found >= 0) {
      pairs.push({ record, winIndex: found });
      usedRecords.add(record.id);
      usedWins.add(found);
    }
  }

  // Pass 2: highest shared-item overlap (with small slot-match tie bonus).
  while (true) {
    let bestScore = 0;
    let bestRecord: SyncWindowRecord | null = null;
    let bestWinIndex = -1;
    for (const record of activeWindowRecords) {
      if (usedRecords.has(record.id)) continue;
      for (let w = 0; w < openWins.length; w++) {
        if (usedWins.has(w)) continue;
        let overlap = 0;
        for (const tab of record.tabs) {
          if (winLiveItemIds[w].has(tab.itemId)) overlap++;
        }
        const slotMatch =
          typeof record.slot === "number" &&
          winSlots[w] === record.slot;
        if (overlap === 0 && !slotMatch) continue;
        const score = overlap * 10 + (slotMatch ? 5 : 0);
        if (
          score > bestScore ||
          (score === bestScore &&
            bestRecord !== null &&
            (record.id.localeCompare(bestRecord.id) < 0 ||
              (record.id === bestRecord.id && w < bestWinIndex)))
        ) {
          bestScore = score;
          bestRecord = record;
          bestWinIndex = w;
        }
      }
    }
    if (!bestRecord || bestWinIndex < 0) break;
    pairs.push({ record: bestRecord, winIndex: bestWinIndex });
    usedRecords.add(bestRecord.id);
    usedWins.add(bestWinIndex);
  }

  // Pass 3: pair remaining synced windows with remaining open windows in
  // order so every open window receives a layout on download/upload.
  const remainingRecords = activeWindowRecords
    .filter((record) => !usedRecords.has(record.id))
    .sort(
      (a, b) =>
        (typeof a.slot === "number"
          ? a.slot
          : Number.MAX_SAFE_INTEGER) -
          (typeof b.slot === "number"
            ? b.slot
            : Number.MAX_SAFE_INTEGER) ||
        a.id.localeCompare(b.id),
    );
  const remainingWins = openWins
    .map((_, index) => index)
    .filter((index) => !usedWins.has(index));
  for (
    let i = 0;
    i < Math.min(remainingRecords.length, remainingWins.length);
    i++
  ) {
    pairs.push({
      record: remainingRecords[i],
      winIndex: remainingWins[i],
    });
    usedWins.add(remainingWins[i]);
  }

  // Adopt the matched record's identity so future syncs pair 1:1; retire
  // superseded local IDs no open window holds anymore to avoid ghost records.
  const supersededIds = new Set<string>();
  for (const pair of pairs) {
    const doc = openWins[pair.winIndex].document;
    const oldId = getDocSyncWindowIdSafe(doc);
    if (oldId !== pair.record.id) {
      setDocSyncWindowIdSafe(doc, pair.record.id);
      if (oldId) supersededIds.add(oldId);
    }
  }
  if (supersededIds.size) {
    const stillHeld = new Set<string>();
    for (const win of getLiveMainWindowsSafe()) {
      const id = getDocSyncWindowIdSafe(win.document);
      if (id) stillHeld.add(id);
    }
    for (const oldId of supersededIds) {
      if (stillHeld.has(oldId)) continue;
      explicitlyRemovedWindowIds.add(oldId);
      const removed = state.removedWindowIds ?? [];
      if (!removed.includes(oldId)) {
        state.removedWindowIds = [...removed, oldId];
      }
    }
  }

  pairs.sort((a, b) => a.winIndex - b.winIndex);
  for (const pair of pairs) {
    if (quitStarted) break;
    const targetDoc = openWins[pair.winIndex].document;
    if (isDocDissolvingSafe(targetDoc)) continue;
    try {
      await applyWindowRecordToDoc(
        pair.record,
        targetDoc,
        state,
      );
    } catch (error) {
      ztoolkit.log(
        "Failed to apply a synchronized window layout:",
        error,
      );
    }
  }
}

/** Apply one window record's categories/tabs to a specific open window. */
async function applyWindowRecordToDoc(
  record: SyncWindowRecord,
  targetDoc: Document,
  state: LocalSyncState,
): Promise<void> {
  if (isDocDissolvingSafe(targetDoc)) return;
  const oldData = getWindowLayoutSnapshotSafe(targetDoc) ?? getData(targetDoc);

  const baselineWindow = (state.baseline.windows ?? []).find(
    (entry) => entry.id === record.id,
  );
  const baselineItemIds = new Set(
    (baselineWindow?.tabs ?? []).map((entry) => entry.itemId),
  );
  const recordItemIds = new Set(record.tabs.map((entry) => entry.itemId));

  // Only close local item tabs that WERE in this window's last synced layout
  // and have since been closed/removed from it (never brand-new local tabs).
  const closedTabIds = new Set<string>();
  for (const entry of getItemTabEntriesInWindow(targetDoc)) {
    if (recordItemIds.has(entry.itemId)) continue;
    if (!baselineItemIds.has(entry.itemId) || !entry.closable) continue;
    closedTabIds.add(entry.tabId);
  }
  if (closedTabIds.size) {
    try {
      getZoteroTabs(targetDoc)?.close([...closedTabIds]);
    } catch (error) {
      ztoolkit.log("Failed to close removed synchronized tabs:", error);
    }
    removeTabsFromTrackingSilently([...closedTabIds], targetDoc);
  }

  const activeCategories = [...record.categories].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  );
  const activeCategoryIds = new Set(
    activeCategories.map((entry) => entry.id),
  );
  const activeTabRecords = record.tabs.filter(
    (entry) =>
      entry.categoryId !== null || shouldSyncUncategorized(),
  );

  const presentItemIds = new Set(
    getItemTabEntriesInWindow(targetDoc).map((entry) => entry.itemId),
  );
  let openedCount = 0;
  const tabsToOpen = [...activeTabRecords].sort(
    (a, b) =>
      (a.categoryId === null ? 1 : 0) - (b.categoryId === null ? 1 : 0) ||
      a.order - b.order ||
      a.itemId - b.itemId,
  );
  for (const entry of tabsToOpen) {
    if (presentItemIds.has(entry.itemId)) continue;
    try {
      const item =
        (await Zotero.Items.getAsync(entry.itemId)) || undefined;
      if (!item) continue;
      await openItemAsNewTab(item, {
        lazy: true,
        openInBackground: true,
        doc: targetDoc,
      });
      presentItemIds.add(entry.itemId);
      openedCount++;
    } catch (error) {
      ztoolkit.log(
        "Failed to open a synchronized tab:",
        entry.itemId,
        error,
      );
    }
  }
  if (openedCount) {
    await delay(350);
    try {
      await scanOpenedTabs(targetDoc);
    } catch {
      // Fallback item map below reads native tabs directly.
    }
  }

  const tabIdByItemId = new Map<number, string>();
  for (const entry of getItemTabEntriesInWindow(targetDoc)) {
    if (!tabIdByItemId.has(entry.itemId)) {
      tabIdByItemId.set(entry.itemId, entry.tabId);
    }
  }

  const categories = activeCategories.map((categoryRecord) => ({
    id: categoryRecord.id,
    name: categoryRecord.name,
    order: categoryRecord.order,
    itemIds: [] as number[],
    tabIds: [] as string[],
    color: categoryRecord.color,
    collapsed: categoryRecord.collapsed ?? false,
  }));
  const categoriesById = new Map(
    categories.map((category) => [category.id, category]),
  );

  const uncategorized: Array<{
    itemId: number;
    tabId: string;
    order: number;
  }> = [];
  const assignedTabIds = new Set<string>();
  const assignedItemIds = new Set<number>();
  const sortedTabs = [...activeTabRecords].sort(
    (a, b) =>
      (a.categoryId === null ? Number.MAX_SAFE_INTEGER : 0) -
        (b.categoryId === null ? Number.MAX_SAFE_INTEGER : 0) ||
      a.order - b.order ||
      a.itemId - b.itemId,
  );
  for (const entry of sortedTabs) {
    const tabId = tabIdByItemId.get(entry.itemId);
    if (!tabId || assignedItemIds.has(entry.itemId)) continue;
    const category = entry.categoryId
      ? categoriesById.get(entry.categoryId)
      : undefined;
    if (category && activeCategoryIds.has(entry.categoryId!)) {
      category.itemIds.push(entry.itemId);
      category.tabIds.push(tabId);
    } else {
      uncategorized.push({
        itemId: entry.itemId,
        tabId,
        order: entry.order,
      });
    }
    assignedItemIds.add(entry.itemId);
    assignedTabIds.add(tabId);
  }

  const oldCategoryForTab = new Map<string, string>();
  for (const category of oldData.categories) {
    for (const tabId of category.tabIds)
      oldCategoryForTab.set(tabId, category.id);
  }
  const oldUncategorizedOrder = new Map(
    oldData.uncategorizedOrder.map((tabId, index) => [tabId, index]),
  );
  for (const liveEntry of getItemTabEntriesInWindow(targetDoc)) {
    if (
      assignedTabIds.has(liveEntry.tabId) ||
      closedTabIds.has(liveEntry.tabId)
    ) {
      continue;
    }
    const oldCategoryId = oldCategoryForTab.get(liveEntry.tabId);
    const category = oldCategoryId
      ? categoriesById.get(oldCategoryId)
      : undefined;
    if (category && !assignedItemIds.has(liveEntry.itemId)) {
      category.itemIds.push(liveEntry.itemId);
      category.tabIds.push(liveEntry.tabId);
    } else {
      uncategorized.push({
        itemId: liveEntry.itemId,
        tabId: liveEntry.tabId,
        order:
          oldUncategorizedOrder.get(liveEntry.tabId) ??
          Number.MAX_SAFE_INTEGER,
      });
    }
    assignedTabIds.add(liveEntry.tabId);
    assignedItemIds.add(liveEntry.itemId);
  }
  uncategorized.sort((a, b) => a.order - b.order || a.itemId - b.itemId);

  const nextData: VerticalTabsData = {
    ...oldData,
    categories,
    uncategorizedOrder: uncategorized.map((entry) => entry.tabId),
    uncategorizedItemIds: uncategorized.map((entry) => entry.itemId),
  };
  await applySyncedData(nextData, targetDoc);
  try {
    syncTabOrderToNative(
      nextData.categories,
      nextData.uncategorizedOrder,
      { doc: targetDoc },
    );
  } catch {
    // Native tab order sync is best-effort.
  }
}

/** Classic single-window apply, kept for legacy shared files without windows. */
async function applyLegacyMergedDocumentToDoc(
  merged: SyncDocument,
  state: LocalSyncState,
  targetDoc: Document,
): Promise<void> {
  const oldData = getData(targetDoc);
  const baselineById = new Map(
    state.baseline.tabs.map((record) => [record.id, record]),
  );
  const mergedTabs = new Map(
    merged.tabs.map((record) => [record.id, record]),
  );
  const closedTabIds = new Set<string>();
  const livePdfs = getOpenedPDFs(targetDoc);
  for (const pdf of livePdfs) {
    const id = syncTabId(pdf.itemId);
    const record = mergedTabs.get(id);
    const baselineRecord = baselineById.get(id);
    const shouldClose =
      record?.deleted === true ||
      record?.open === false ||
      (!record &&
        baselineRecord &&
        !baselineRecord.deleted &&
        (baselineRecord.categoryId !== null ||
          shouldSyncUncategorized()));
    if (shouldClose) closedTabIds.add(pdf.tabId);
  }
  if (closedTabIds.size) {
    const tabs = getZoteroTabs(targetDoc);
    tabs?.close([...closedTabIds]);
    removeTabsFromTrackingSilently([...closedTabIds], targetDoc);
  }

  const activeCategories = merged.categories
    .filter((record) => !record.deleted)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const activeCategoryIds = new Set(
    activeCategories.map((record) => record.id),
  );
  const activeTabRecords = merged.tabs.filter(
    (record) =>
      !record.deleted &&
      record.open &&
      (record.categoryId !== null || shouldSyncUncategorized()),
  );
  for (const record of activeTabRecords) {
    if (
      getOpenedPDFs(targetDoc).some((pdf) => pdf.itemId === record.itemId)
    )
      continue;
    try {
      const item =
        (await Zotero.Items.getAsync(record.itemId)) || undefined;
      if (item) {
        await openItemAsNewTab(item, {
          lazy: true,
          openInBackground: true,
          doc: targetDoc,
        });
      }
    } catch (error) {
      ztoolkit.log(
        "Failed to open a synchronized tab:",
        record.itemId,
        error,
      );
    }
  }
  if (activeTabRecords.length) await delay(350);

  const categories = activeCategories.map((record) => ({
    id: record.id,
    name: record.name,
    order: record.order,
    itemIds: [] as number[],
    tabIds: [] as string[],
    color: record.color,
    collapsed: record.collapsed ?? false,
  }));
  const categoriesById = new Map(
    categories.map((category) => [category.id, category]),
  );
  const pdfs = getOpenedPDFs(targetDoc);
  const pdfByItemId = new Map<number, (typeof pdfs)[number]>();
  for (const pdf of pdfs) {
    if (!pdfByItemId.has(pdf.itemId)) pdfByItemId.set(pdf.itemId, pdf);
  }

  const uncategorized: Array<{
    itemId: number;
    tabId: string;
    order: number;
  }> = [];
  const assignedTabIds = new Set<string>();
  const assignedItemIds = new Set<number>();
  const sortedTabs = [...activeTabRecords].sort(
    (a, b) =>
      (a.categoryId === null ? Number.MAX_SAFE_INTEGER : 0) -
        (b.categoryId === null ? Number.MAX_SAFE_INTEGER : 0) ||
      a.order - b.order ||
      a.id.localeCompare(b.id),
  );
  for (const record of sortedTabs) {
    const pdf = pdfByItemId.get(record.itemId);
    if (!pdf || assignedItemIds.has(record.itemId)) continue;
    const category = record.categoryId
      ? categoriesById.get(record.categoryId)
      : undefined;
    if (category && activeCategoryIds.has(record.categoryId!)) {
      category.itemIds.push(record.itemId);
      category.tabIds.push(pdf.tabId);
    } else {
      uncategorized.push({
        itemId: record.itemId,
        tabId: pdf.tabId,
        order: record.order,
      });
    }
    assignedItemIds.add(record.itemId);
    assignedTabIds.add(pdf.tabId);
  }

  const oldCategoryForTab = new Map<string, string>();
  for (const category of oldData.categories) {
    for (const tabId of category.tabIds)
      oldCategoryForTab.set(tabId, category.id);
  }
  const oldUncategorizedOrder = new Map(
    oldData.uncategorizedOrder.map((tabId, index) => [tabId, index]),
  );
  for (const pdf of pdfs) {
    if (assignedTabIds.has(pdf.tabId) || closedTabIds.has(pdf.tabId))
      continue;
    const oldCategoryId = oldCategoryForTab.get(pdf.tabId);
    const category = oldCategoryId
      ? categoriesById.get(oldCategoryId)
      : undefined;
    if (category && !assignedItemIds.has(pdf.itemId)) {
      category.itemIds.push(pdf.itemId);
      category.tabIds.push(pdf.tabId);
    } else {
      uncategorized.push({
        itemId: pdf.itemId,
        tabId: pdf.tabId,
        order:
          oldUncategorizedOrder.get(pdf.tabId) ??
          Number.MAX_SAFE_INTEGER,
      });
    }
    assignedTabIds.add(pdf.tabId);
    assignedItemIds.add(pdf.itemId);
  }
  uncategorized.sort((a, b) => a.order - b.order || a.itemId - b.itemId);

  const nextData = {
    ...oldData,
    categories,
    uncategorizedOrder: uncategorized.map((entry) => entry.tabId),
    uncategorizedItemIds: uncategorized.map((entry) => entry.itemId),
  };
  await applySyncedData(nextData, targetDoc);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function applySavedCategories(merged: SyncDocument): Promise<void> {
  if (!shouldSyncSavedCategories()) return;
  const newestByName = new Map<string, SyncSavedCategoryRecord>();
  for (const record of merged.savedCategories) {
    if (record.deleted) continue;
    const key = record.name.trim().toLowerCase();
    const existing = newestByName.get(key);
    if (!existing || record.updatedAt > existing.updatedAt) {
      newestByName.set(key, record);
    }
  }
  const categories: SavedCategory[] = [...newestByName.values()].map(
    (record) => ({
      id: record.id,
      name: record.name,
      savedAt: record.updatedAt,
      itemIds: [...record.itemIds],
      color: record.color,
      itemSnapshots: record.itemSnapshots,
    }),
  );
  await saveSavedCategories({ version: 1, categories }, { notifySync: false });
}

async function applyFigures(
  merged: SyncDocument,
  state: LocalSyncState,
  retryOnly = false,
): Promise<void> {
  const directory = getSyncFiguresDirectory();
  const pending = new Set<number>();
  const previousPending = new Set(state.pendingFigureIds);
  const activeIds = new Set(
    merged.figures
      .filter((record) => !record.deleted)
      .map((record) => record.itemId),
  );
  for (const itemId of previousPending) {
    if (activeIds.has(itemId)) pending.add(itemId);
  }

  for (const record of merged.figures) {
    if (retryOnly && !previousPending.has(record.itemId)) continue;
    if (record.deleted) {
      await deleteCardFigure(record.itemId);
      continue;
    }
    if (
      record.sha256 &&
      (await getCardFigureDigest(record.itemId)) === record.sha256
    ) {
      pending.delete(record.itemId);
      continue;
    }
    const path = PathUtils.join(directory, `${record.itemId}.png`);
    try {
      if (!(await IOUtils.exists(path))) {
        pending.add(record.itemId);
        continue;
      }
      const bytes = await IOUtils.read(path);
      if (record.sha256) {
        const digest = await IOUtils.computeHexDigest(path, "sha256");
        if (digest !== record.sha256) {
          pending.add(record.itemId);
          continue;
        }
      }
      if (!(await importCardFigureBytes(record.itemId, bytes))) {
        pending.add(record.itemId);
      } else {
        pending.delete(record.itemId);
      }
    } catch (error) {
      pending.add(record.itemId);
      ztoolkit.log("Failed to apply a synchronized preview image:", error);
    }
  }
  state.pendingFigureIds = [...pending];
}

async function writeSharedDocument(
  document: SyncDocument,
  state: LocalSyncState,
): Promise<SyncDocument> {
  const path = getSyncFilePath();
  const directory = PathUtils.parent(path);
  if (!directory) throw new Error("Sync configuration path has no parent");
  await IOUtils.makeDirectory(directory, {
    createAncestors: true,
    ignoreExisting: true,
  });

  const figuresDirectory = getSyncFiguresDirectory(path);
  await IOUtils.makeDirectory(figuresDirectory, {
    createAncestors: true,
    ignoreExisting: true,
  });
  for (const record of document.figures) {
    if (record.deleted) continue;
    const bytes = await readCardFigureBytes(record.itemId);
    if (!bytes) continue;
    const localDigest = await getCardFigureDigest(record.itemId);
    if (record.sha256 && localDigest !== record.sha256) continue;
    const figurePath = PathUtils.join(figuresDirectory, `${record.itemId}.png`);
    let alreadyCurrent = false;
    try {
      if (await IOUtils.exists(figurePath)) {
        const remoteDigest = await IOUtils.computeHexDigest(
          figurePath,
          "sha256",
        );
        alreadyCurrent = remoteDigest === (record.sha256 ?? localDigest);
      }
    } catch {
      alreadyCurrent = false;
    }
    if (alreadyCurrent) continue;
    const tempPath = `${figurePath}.tmp`;
    await IOUtils.write(tempPath, bytes, { flush: true });
    await IOUtils.move(tempPath, figurePath);
  }

  const written: SyncDocument = {
    ...document,
    updatedAt: Date.now(),
    deviceId: state.deviceId,
  };
  await IOUtils.writeUTF8(path, JSON.stringify(written), {
    tmpPath: `${path}.tmp`,
    flush: true,
  });
  return written;
}

async function performSync(action: SyncAction, doc?: Document): Promise<void> {
  if (quitStarted || !isSyncEnabled()) return;
  await migrateDefaultSyncLocation();
  const state = await loadLocalState();
  const shared = await readSharedDocument(state.deviceId);
  const now = Date.now();
  const raw = await collectLocalDocument(state);
  let candidate = makeLocalCandidate(state, raw, now);

  const firstSync =
    state.baseline.updatedAt === 0 && state.lastImportedAt === 0;
  if (firstSync && shared.updatedAt > 0) {
    candidate = anchorFirstSyncToShared(
      candidate,
      shared,
      await readLocalDataModificationTime(),
    );
  }

  const localChanged =
    state.dirty ||
    (firstSync
      ? hasFirstSyncLocalChanges(candidate, shared)
      : !sameDocumentContent(candidate, state.baseline));
  if (action === "check" && state.dirty) {
    // Keep the UI stable while the user is editing locally. A pending debounce
    // will flush the local merge first; that flush re-reads the shared file.
    scheduleUpload();
    return;
  }
  const needsTombstonePurge =
    hasExpiredTombstones(candidate, now) || hasExpiredTombstones(shared, now);
  const needsFigureRetry = state.pendingFigureIds.length > 0;
  const retryFiguresOnly =
    action === "check" &&
    shared.updatedAt <= state.lastImportedAt &&
    !localChanged &&
    !needsTombstonePurge &&
    needsFigureRetry;
  if (
    action === "check" &&
    shared.updatedAt <= state.lastImportedAt &&
    !localChanged &&
    !needsTombstonePurge &&
    !needsFigureRetry
  ) {
    lastFileUpdatedAt = shared.updatedAt;
    setSyncCloudFileUpdatedAt(lastFileUpdatedAt);
    const statusTargets = getLiveMainWindowsSafe().map(
      (win) => win.document,
    );
    for (const target of statusTargets.length
      ? statusTargets
      : doc
        ? [doc]
        : []) {
      dispatchSyncStatus(target, lastFileUpdatedAt);
    }
    return;
  }

  let merged = mergeSyncDocuments(candidate, shared, { now });
  let mergedSharedDiffers = !sameDocumentContent(merged, shared);
  let shouldWrite =
    action === "upload" ||
    (action === "flush" && localChanged) ||
    (action === "check" &&
      !state.dirty &&
      !localChanged &&
      mergedSharedDiffers);

  if (shouldWrite) {
    const latestShared = await readSharedDocument(state.deviceId);
    merged = mergeSyncDocuments(candidate, latestShared, { now: Date.now() });
    mergedSharedDiffers = !sameDocumentContent(merged, latestShared);
    shouldWrite =
      action === "upload" ||
      (action === "flush" && localChanged) ||
      (action === "check" &&
        !state.dirty &&
        !localChanged &&
        mergedSharedDiffers);
  }

  if (
    action === "check" &&
    deferImportDuringInteraction(doc ?? getMainWindows()[0]?.document)
  ) {
    return;
  }

  if (quitStarted) return;
  await applyMergedDocument(merged, state, doc, retryFiguresOnly);
  if (shouldWrite) {
    try {
      const written = await writeSharedDocument(merged, state);
      lastFileUpdatedAt = written.updatedAt;
      setSyncCloudFileUpdatedAt(lastFileUpdatedAt);
      state.lastImportedAt = written.updatedAt;
      state.dirty = false;
      state.syncUncategorized = shouldSyncUncategorized();
      state.syncSavedCategories = shouldSyncSavedCategories();
      state.baseline = written;
      pruneRemovedWindowIds(state);
      lastObservedFileMtime = await readSharedFileMtime();
      await saveLocalState();
    } catch (error) {
      state.dirty = true;
      state.lastImportedAt = Math.max(state.lastImportedAt, shared.updatedAt);
      lastFileUpdatedAt = state.lastImportedAt;
      setSyncCloudFileUpdatedAt(lastFileUpdatedAt);
      await saveLocalState();
      throw error;
    }
  } else {
    lastFileUpdatedAt = shared.updatedAt;
    setSyncCloudFileUpdatedAt(lastFileUpdatedAt);
    state.lastImportedAt = Math.max(state.lastImportedAt, shared.updatedAt);
    state.dirty = localChanged || mergedSharedDiffers;
    state.syncUncategorized = shouldSyncUncategorized();
    state.syncSavedCategories = shouldSyncSavedCategories();
    state.baseline = merged;
    pruneRemovedWindowIds(state);
    lastObservedFileMtime = await readSharedFileMtime();
    await saveLocalState();
    if (state.dirty) scheduleUpload();
  }

  const finalStatusTargets = getLiveMainWindowsSafe().map(
    (win) => win.document,
  );
  for (const target of finalStatusTargets.length
    ? finalStatusTargets
    : doc
      ? [doc]
      : []) {
    dispatchSyncStatus(target, lastFileUpdatedAt);
  }
}

export function syncNow(action: SyncAction, doc?: Document): Promise<void> {
  const pending = syncQueue.then(() => performSync(action, doc));
  syncQueue = pending.catch((error) => logSyncError(action, error));
  return pending;
}

function scheduleUpload(): void {
  if (quitStarted || !isSyncEnabled()) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void syncNow("flush");
  }, SYNC_DEBOUNCE_MS);
}

async function markDirty(): Promise<void> {
  if (quitStarted || applyingSync || !isSyncEnabled()) return;
  const state = await loadLocalState();
  state.dirty = true;
  await saveLocalState();
  scheduleUpload();
}

function startPolling(): void {
  if (pollTimer) return;
  void readSharedFileMtime().then((mtime) => {
    lastObservedFileMtime = mtime;
  });
  pollTimer = setInterval(() => {
    void readSharedFileMtime()
      .then((mtime) => {
        if (mtime === lastObservedFileMtime) return;
        lastObservedFileMtime = mtime;
        const doc = getMainWindows().find(
          (win) => win === focusWindow,
        )?.document;
        if (deferImportDuringInteraction(doc)) return;
        return syncNow("check", doc);
      })
      .catch((error) => logSyncError("poll", error));
  }, SYNC_POLL_MS);
}

function isUserInteractionActive(doc: Document): boolean {
  if ((doc as any).__vtDraggedTabId) return true;
  if ((doc as any).__vtCategoryDragSource) return true;
  if (doc.querySelector(".vertical-tabs-item.dragging, .vt-catdrag-source")) {
    return true;
  }
  if (doc.getElementById("vertical-tabs-context-menu")) return true;
  const active = doc.activeElement as HTMLElement | null;
  if (
    active &&
    (active.isContentEditable ||
      active.matches("input:not([type=checkbox]), textarea"))
  ) {
    return true;
  }
  return false;
}

function deferImportDuringInteraction(doc?: Document): boolean {
  if (!doc || !isUserInteractionActive(doc)) return false;
  if (interactionTimer) clearTimeout(interactionTimer);
  interactionTimer = setTimeout(() => {
    interactionTimer = null;
    if (!isSyncEnabled()) return;
    void syncNow("check", doc).catch((error) =>
      logSyncError("deferred import", error),
    );
  }, SYNC_INTERACTION_RETRY_MS);
  return true;
}

async function readSharedFileMtime(): Promise<number> {
  try {
    const path = getSyncFilePath();
    if (!(await IOUtils.exists(path))) return 0;
    return (await IOUtils.stat(path)).lastModified ?? 0;
  } catch {
    return 0;
  }
}

function scheduleFileCheck(): void {
  if (!isSyncEnabled()) return;
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    watchTimer = null;
    const doc = getMainWindows().find((win) => win === focusWindow)?.document;
    void readSharedFileMtime()
      .then((mtime) => {
        if (mtime && mtime === lastObservedFileMtime) return;
        lastObservedFileMtime = mtime;
        return syncNow("check", doc);
      })
      .catch((error) => logSyncError("file watch check", error));
  }, SYNC_WATCH_DEBOUNCE_MS);
}

function stopFileWatcher(): void {
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = null;
  if (interactionTimer) clearTimeout(interactionTimer);
  interactionTimer = null;
  try {
    watcher?.unwatch?.(watchedDirectory);
    watcher?.close?.();
  } catch {
    // The watcher is best effort; polling remains the fallback.
  }
  watcher = null;
  watchedDirectory = "";
}

function startFileWatcher(): void {
  const directory = getSyncStorageDirectory();
  if (!directory || watchedDirectory === directory) return;
  stopFileWatcher();
  watchedDirectory = directory;
  const components = (globalThis as any).Components;
  try {
    // Firefox's directory watcher is not exposed in all Zotero builds. Keep
    // this optional and always retain the low-frequency stat-based fallback.
    const candidate =
      components.classes["@mozilla.org/toolkit/filewatcher;1"]?.getService();
    if (candidate?.init && candidate?.watch) {
      watcher = candidate;
      candidate.init();
      candidate.watch(directory, () => scheduleFileCheck());
    }
  } catch (error) {
    watcher = null;
    ztoolkit.log("Cross-device sync file watcher unavailable:", error);
  }
}

function stopPolling(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  if (interactionTimer) clearTimeout(interactionTimer);
  interactionTimer = null;
  stopFileWatcher();
}

function registerSyncPreferenceObservers(): void {
  if (preferenceObserverIds.length) return;
  const register = (key: string, callback: () => void) => {
    preferenceObserverIds.push(
      Zotero.Prefs.registerObserver(`${PREF_NAMESPACE}.${key}`, callback, true),
    );
  };
  register("verticalTabs.syncEnabled", () => {
    if (isSyncEnabled()) {
      setPref("verticalTabs.syncIconHidden", false);
      void loadLocalState().then(() => syncNow("check"));
      startPolling();
      startFileWatcher();
    } else {
      stopPolling();
    }
    refreshSyncIconVisibility();
  });
  register("verticalTabs.syncIconHidden", refreshSyncIconVisibility);
  register("verticalTabs.syncUncategorized", () => {
    void markDirty();
  });
  register("verticalTabs.syncSavedCategories", () => {
    void markDirty();
  });
  register("verticalTabs.syncPath", () => {
    if (!isSyncEnabled()) return;
    void loadLocalState()
      .then((state) => {
        state.lastImportedAt = 0;
        lastFileUpdatedAt = 0;
        setSyncCloudFileUpdatedAt(0);
        return saveLocalState();
      })
      .then(() => syncNow("check"));
    startFileWatcher();
  });
}

async function runManualSync(
  action: "download" | "upload",
  doc: Document,
): Promise<void> {
  if (quitStarted || !isSyncEnabled()) return;
  try {
    if (action === "download" && !(await IOUtils.exists(getSyncFilePath()))) {
      showToast(doc, getString("vertical-tabs-sync-no-file"), 3000, true);
      return;
    }
    await syncNow(action, doc);
    if (quitStarted || !isSyncEnabled() || !attachedDocuments.has(doc)) return;
    showToast(
      doc,
      getString(
        action === "upload"
          ? "vertical-tabs-sync-upload-success"
          : "vertical-tabs-sync-download-success",
      ),
      3000,
      true,
    );
  } catch (error) {
    logSyncError(action, error);
    if (quitStarted || !attachedDocuments.has(doc)) return;
    showToast(
      doc,
      getString(
        action === "upload"
          ? "vertical-tabs-sync-upload-failed"
          : "vertical-tabs-sync-download-failed",
      ),
      3000,
      true,
    );
  }
}

export function initCrossDeviceSync(doc: Document): void {
  if (attachedDocuments.has(doc)) return;
  const onLocalChange: EventListener = () => {
    void markDirty().catch((error) => logSyncError("tracking changes", error));
  };
  const onDownload: EventListener = () => {
    void runManualSync("download", doc);
  };
  const onUpload: EventListener = () => {
    void runManualSync("upload", doc);
  };
  const win = doc.defaultView;
  const onFocus: EventListener = () => {
    if (win !== focusWindow || !isSyncEnabled()) return;
    if (deferImportDuringInteraction(doc)) return;
    void syncNow("check", doc).catch((error) =>
      logSyncError("focus check", error),
    );
  };
  if (win) win.addEventListener("focus", onFocus);
  const handlers = [onLocalChange, onDownload, onUpload, onFocus];
  doc.addEventListener("vertical-tabs:sync-local-change", onLocalChange);
  doc.addEventListener("vertical-tabs:sync-download", onDownload);
  doc.addEventListener("vertical-tabs:sync-upload", onUpload);
  attachedDocuments.set(doc, handlers);

  registerSyncPreferenceObservers();
  void migrateDefaultSyncLocation().catch((error) =>
    logSyncError("default location migration", error),
  );
  if (isSyncEnabled()) {
    if (!focusWindow || focusWindow.closed) focusWindow = win ?? null;
    void loadLocalState()
      .then(() => syncNow("check", doc))
      .catch((error) => logSyncError("startup", error));
    startPolling();
    startFileWatcher();
  }
}

export function destroyCrossDeviceSync(doc: Document): void {
  const handlers = attachedDocuments.get(doc);
  if (!handlers) return;
  doc.removeEventListener("vertical-tabs:sync-local-change", handlers[0]);
  doc.removeEventListener("vertical-tabs:sync-download", handlers[1]);
  doc.removeEventListener("vertical-tabs:sync-upload", handlers[2]);
  doc.defaultView?.removeEventListener("focus", handlers[3]);
  attachedDocuments.delete(doc);

  if (attachedDocuments.size) return;
  stopPolling();
  focusWindow = null;
  for (const id of preferenceObserverIds) {
    Zotero.Prefs.unregisterObserver(id);
  }
  preferenceObserverIds = [];
}
