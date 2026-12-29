export const SYNC_FORMAT_VERSION = 1;
export const SYNC_TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface SyncRecord {
  /** Stable record key. Tab keys are Zotero item IDs, never session tab IDs. */
  id: string;
  updatedAt: number;
  deviceId: string;
  deleted?: boolean;
}

export interface SyncTabRecord extends SyncRecord {
  itemId: number;
  open: boolean;
  categoryId: string | null;
  order: number;
}

export interface SyncCategoryRecord extends SyncRecord {
  name: string;
  order: number;
  color?: string;
  collapsed?: boolean;
}

export interface SyncSavedItemSnapshot {
  itemId: number;
  title: string;
  type?: string;
  data?: unknown;
  parentItemId?: number;
}

export interface SyncSavedCategoryRecord extends SyncRecord {
  name: string;
  itemIds: number[];
  color?: string;
  itemSnapshots?: SyncSavedItemSnapshot[];
}

export interface SyncFigureRecord extends SyncRecord {
  itemId: number;
  fileName?: string;
  sha256?: string;
}

export interface SyncWindowCategory {
  id: string;
  name: string;
  order: number;
  color?: string;
  collapsed?: boolean;
}

export interface SyncWindowTab {
  itemId: number;
  /** Category id within this window record; null = uncategorized. */
  categoryId: string | null;
  /** Order within its category (or within uncategorized). */
  order: number;
}

/**
 * Self-contained sidebar layout of one logical main window. Each window keeps
 * its own category ids and item memberships so two windows sharing the same
 * paper never collide with each other.
 */
export interface SyncWindowRecord extends SyncRecord {
  /** Startup session-restore slot hint (stable for the window session). */
  slot?: number;
  categories: SyncWindowCategory[];
  tabs: SyncWindowTab[];
}

export interface SyncDocument {
  formatVersion: number;
  updatedAt: number;
  deviceId: string;
  /** Rejects stale local records that could resurrect purged tombstones. */
  purgedBefore: number;
  tabs: SyncTabRecord[];
  categories: SyncCategoryRecord[];
  savedCategories: SyncSavedCategoryRecord[];
  figures: SyncFigureRecord[];
  /** Per-window layouts (multi-window sync). Empty on legacy v1 files. */
  windows: SyncWindowRecord[];
}

export interface SyncMergeOptions {
  now?: number;
}

export function syncTabId(itemId: number): string {
  return String(itemId);
}

export function createEmptySyncDocument(
  deviceId: string,
  now = Date.now(),
): SyncDocument {
  return {
    formatVersion: SYNC_FORMAT_VERSION,
    updatedAt: now,
    deviceId,
    purgedBefore: 0,
    tabs: [],
    categories: [],
    savedCategories: [],
    figures: [],
    windows: [],
  };
}

export function parseSyncDocument(value: unknown): SyncDocument | null {
  if (!isObject(value) || value.formatVersion !== SYNC_FORMAT_VERSION) {
    return null;
  }
  if (
    typeof value.deviceId !== "string" ||
    !isFiniteNumber(value.updatedAt) ||
    !isFiniteNumber(value.purgedBefore)
  ) {
    return null;
  }

  const tabs = parseRecords(
    value.tabs,
    (record): record is SyncTabRecord =>
      isRecord(record) &&
      Number.isInteger(record.itemId) &&
      record.itemId > 0 &&
      record.id === String(record.itemId) &&
      typeof record.open === "boolean" &&
      (record.categoryId === null || typeof record.categoryId === "string") &&
      isFiniteNumber(record.order),
  );
  const categories = parseRecords(
    value.categories,
    (record): record is SyncCategoryRecord =>
      isRecord(record) &&
      typeof record.name === "string" &&
      isFiniteNumber(record.order) &&
      (record.color === undefined || typeof record.color === "string") &&
      (record.collapsed === undefined || typeof record.collapsed === "boolean"),
  );
  const savedCategories = parseRecords(
    value.savedCategories,
    (record): record is SyncSavedCategoryRecord =>
      isRecord(record) &&
      typeof record.name === "string" &&
      Array.isArray(record.itemIds) &&
      record.itemIds.every((id) => Number.isInteger(id) && id > 0) &&
      (record.color === undefined || typeof record.color === "string") &&
      (record.itemSnapshots === undefined ||
        Array.isArray(record.itemSnapshots)),
  );
  const figures = parseRecords(
    value.figures,
    (record): record is SyncFigureRecord =>
      isRecord(record) &&
      Number.isInteger(record.itemId) &&
      record.itemId > 0 &&
      (record.fileName === undefined ||
        record.fileName === `${record.itemId}.png`) &&
      (record.sha256 === undefined || typeof record.sha256 === "string"),
  );

  const windows =
    value.windows === undefined
      ? []
      : parseRecords(
          value.windows,
          (record): record is SyncWindowRecord =>
            isRecord(record) &&
            (record.slot === undefined || isFiniteNumber(record.slot)) &&
            Array.isArray(record.categories) &&
            record.categories.every(
              (category) =>
                isObject(category) &&
                typeof category.id === "string" &&
                !!category.id &&
                typeof category.name === "string" &&
                isFiniteNumber(category.order) &&
                (category.color === undefined ||
                  typeof category.color === "string") &&
                (category.collapsed === undefined ||
                  typeof category.collapsed === "boolean"),
            ) &&
            Array.isArray(record.tabs) &&
            record.tabs.every(
              (tab) =>
                isObject(tab) &&
                Number.isInteger(tab.itemId) &&
                tab.itemId > 0 &&
                (tab.categoryId === null ||
                  typeof tab.categoryId === "string") &&
                isFiniteNumber(tab.order),
            ),
        );

  return {
    formatVersion: SYNC_FORMAT_VERSION,
    updatedAt: value.updatedAt,
    deviceId: value.deviceId,
    purgedBefore: value.purgedBefore,
    tabs,
    categories,
    savedCategories,
    figures,
    windows,
  };
}

/**
 * Merge this device's candidate state with the latest shared snapshot.
 * Shared live records remain authoritative members of the current snapshot,
 * even when their last user edit predates the watermark. Old local candidates
 * are discarded so an offline device cannot reintroduce a purged record.
 */
export function mergeSyncDocuments(
  local: SyncDocument,
  shared: SyncDocument,
  options: SyncMergeOptions = {},
): SyncDocument {
  const now = options.now ?? Date.now();
  const cutoff = now - SYNC_TOMBSTONE_RETENTION_MS;
  const currentWatermark = Math.max(local.purgedBefore, shared.purgedBefore);

  const expiredTombstonesExist =
    hasExpiredTombstones(local, now) || hasExpiredTombstones(shared, now);
  const purgedBefore = expiredTombstonesExist
    ? Math.max(currentWatermark, cutoff)
    : currentWatermark;

  return {
    formatVersion: SYNC_FORMAT_VERSION,
    updatedAt: Math.max(local.updatedAt, shared.updatedAt),
    deviceId: local.deviceId,
    purgedBefore,
    tabs: mergeRecordSet(local.tabs, shared.tabs, purgedBefore, cutoff),
    categories: mergeRecordSet(
      local.categories,
      shared.categories,
      purgedBefore,
      cutoff,
    ),
    savedCategories: mergeRecordSet(
      local.savedCategories,
      shared.savedCategories,
      purgedBefore,
      cutoff,
    ),
    figures: mergeRecordSet(
      local.figures,
      shared.figures,
      purgedBefore,
      cutoff,
    ),
    windows: mergeRecordSet(
      local.windows ?? [],
      shared.windows ?? [],
      purgedBefore,
      cutoff,
    ),
  };
}

export function hasExpiredTombstones(
  document: SyncDocument,
  now = Date.now(),
): boolean {
  const cutoff = now - SYNC_TOMBSTONE_RETENTION_MS;
  return [
    ...document.tabs,
    ...document.categories,
    ...document.savedCategories,
    ...document.figures,
    ...(document.windows ?? []),
  ].some((record) => record.deleted && record.updatedAt < cutoff);
}

function parseRecords<T extends SyncRecord>(
  value: unknown,
  isSpecificRecord: (record: Record<string, any>) => record is T,
): T[] {
  if (!Array.isArray(value)) return [];
  return value.filter((candidate): candidate is T => {
    if (
      !isObject(candidate) ||
      typeof candidate.id !== "string" ||
      !candidate.id ||
      !isFiniteNumber(candidate.updatedAt) ||
      typeof candidate.deviceId !== "string" ||
      (candidate.deleted !== undefined &&
        typeof candidate.deleted !== "boolean")
    ) {
      return false;
    }
    return isSpecificRecord(candidate);
  });
}

function isRecord(
  value: Record<string, any>,
): value is Record<string, any> & SyncRecord {
  return (
    typeof value.id === "string" &&
    !!value.id &&
    isFiniteNumber(value.updatedAt) &&
    typeof value.deviceId === "string" &&
    (value.deleted === undefined || typeof value.deleted === "boolean")
  );
}

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function mergeRecordSet<T extends SyncRecord>(
  localRecords: T[],
  sharedRecords: T[],
  purgedBefore: number,
  cutoff: number,
): T[] {
  const merged = new Map<string, T>();

  // Keep non-expired records from the shared file as the known current
  // snapshot. In particular, old but still-open tabs must not be mistaken for
  // stale offline additions merely because they have not been edited lately.
  for (const record of sharedRecords) {
    if (record.deleted && record.updatedAt < cutoff) continue;
    selectLatestRecord(merged, record);
  }

  for (const record of localRecords) {
    if (record.updatedAt < purgedBefore) continue;
    if (record.deleted && record.updatedAt < cutoff) continue;
    selectLatestRecord(merged, record);
  }

  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function selectLatestRecord<T extends SyncRecord>(
  records: Map<string, T>,
  candidate: T,
): void {
  const current = records.get(candidate.id);
  if (!current || compareRecords(candidate, current) > 0) {
    records.set(candidate.id, candidate);
  }
}

function compareRecords(a: SyncRecord, b: SyncRecord): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.deviceId !== b.deviceId) return a.deviceId.localeCompare(b.deviceId);
  return stableSerialize(a).localeCompare(stableSerialize(b));
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([key, entry]) => `${JSON.stringify(key)}:${stableSerialize(entry)}`,
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}
