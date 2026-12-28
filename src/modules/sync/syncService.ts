import { config } from "../../../package.json";
import { dispatchVtEvent } from "../core/events";
import { getData, applySyncedData } from "../track/categoryManager";
import { getDataFilePathForReset } from "../track/dataStore";
import {
  getMainWindows,
  getOpenedPDFs,
  getZoteroTabs,
  removeTabsFromTrackingSilently,
} from "../track/itemTracker";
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

async function collectLocalDocument(
  state: LocalSyncState,
): Promise<SyncDocument> {
  const now = Date.now();
  const primaryDoc = getMainWindows()[0]?.document;
  const data = getData(primaryDoc);
  const categories: SyncCategoryRecord[] = data.categories.map((category) => ({
    id: category.id,
    name: category.name,
    order: category.order,
    color: category.color,
    collapsed: category.collapsed,
    updatedAt: now,
    deviceId: state.deviceId,
  }));

  const categoryForTab = new Map<
    string,
    { categoryId: string; order: number }
  >();
  for (const category of data.categories) {
    category.tabIds.forEach((tabId, order) => {
      if (tabId) categoryForTab.set(tabId, { categoryId: category.id, order });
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
    const uncategorizedIndex = data.uncategorizedOrder.indexOf(pdf.tabId);
    const itemId = pdf.itemId || itemIdByTabId.get(pdf.tabId) || 0;
    if (!itemId || tabsByItemId.has(itemId)) continue;
    const order =
      location?.order ??
      (uncategorizedIndex >= 0 ? uncategorizedIndex : nextUncategorizedOrder++);
    tabsByItemId.set(itemId, {
      id: syncTabId(itemId),
      itemId,
      open: true,
      categoryId: location?.categoryId ?? null,
      order,
      updatedAt: now,
      deviceId: state.deviceId,
    });
  }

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
    tabs: [...tabsByItemId.values()].sort((a, b) => a.id.localeCompare(b.id)),
    categories: categories.sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    ),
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

function sameDocumentContent(a: SyncDocument, b: SyncDocument): boolean {
  return (
    a.purgedBefore === b.purgedBefore &&
    JSON.stringify(a.tabs) === JSON.stringify(b.tabs) &&
    JSON.stringify(a.categories) === JSON.stringify(b.categories) &&
    JSON.stringify(a.savedCategories) === JSON.stringify(b.savedCategories) &&
    JSON.stringify(a.figures) === JSON.stringify(b.figures)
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

  return {
    ...raw,
    purgedBefore: state.baseline.purgedBefore,
    tabs: reconcileRecords(
      state.baseline.tabs,
      syncUncategorized
        ? raw.tabs
        : raw.tabs.filter((record) => record.categoryId !== null),
      state.deviceId,
      now,
      preserveUncategorized,
      forceTabs,
    ),
    categories: reconcileRecords(
      state.baseline.categories,
      raw.categories,
      state.deviceId,
      now,
    ),
    savedCategories: reconcileRecords(
      state.baseline.savedCategories,
      syncSaved ? raw.savedCategories : [],
      state.deviceId,
      now,
      preserveSaved,
      forceSaved,
    ),
    figures: reconcileRecords(
      state.baseline.figures,
      raw.figures,
      state.deviceId,
      now,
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
  return {
    ...candidate,
    tabs,
    categories,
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
  ] as const;
  return collections.some(([localRecords, sharedRecords]) => {
    const sharedIds = new Set(sharedRecords.map((record) => record.id));
    return localRecords.some(
      (record) =>
        !sharedIds.has(record.id) && record.updatedAt >= shared.purgedBefore,
    );
  });
}

async function applyMergedDocument(
  merged: SyncDocument,
  state: LocalSyncState,
  doc?: Document,
  retryFiguresOnly = false,
): Promise<void> {
  applyingSync++;
  const targetDoc = doc ?? getMainWindows()[0]?.document;
  try {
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
          (baselineRecord.categoryId !== null || shouldSyncUncategorized()));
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
      if (getOpenedPDFs(targetDoc).some((pdf) => pdf.itemId === record.itemId))
        continue;
      try {
        const item = (await Zotero.Items.getAsync(record.itemId)) || undefined;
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
            oldUncategorizedOrder.get(pdf.tabId) ?? Number.MAX_SAFE_INTEGER,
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
    await applySyncedData(nextData, doc);
    await applySavedCategories(merged);
    await applyFigures(merged, state, retryFiguresOnly);
  } finally {
    applyingSync = Math.max(0, applyingSync - 1);
  }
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
    for (const target of doc
      ? [doc]
      : getMainWindows().map((win) => win.document)) {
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
    lastObservedFileMtime = await readSharedFileMtime();
    await saveLocalState();
    if (state.dirty) scheduleUpload();
  }

  for (const target of doc
    ? [doc]
    : getMainWindows().map((win) => win.document)) {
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
