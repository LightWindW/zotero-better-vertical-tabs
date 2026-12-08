import { assert } from "chai";
import {
  createEmptySyncDocument,
  mergeSyncDocuments,
  parseSyncDocument,
  SYNC_TOMBSTONE_RETENTION_MS,
  syncTabId,
  type SyncTabRecord,
} from "../src/modules/sync/syncModel";

describe("cross-device sync model", function () {
  const now = 1_800_000_000_000;

  function tab(
    itemId: number,
    updatedAt: number,
    deviceId: string,
    open = true,
  ): SyncTabRecord {
    return {
      id: syncTabId(itemId),
      itemId,
      open,
      categoryId: null,
      order: 0,
      updatedAt,
      deviceId,
      ...(open ? {} : { deleted: true }),
    };
  }

  it("uses the Zotero item ID as the stable tab key", function () {
    assert.equal(syncTabId(123), "123");
  });

  it("rejects unsupported documents and skips malformed records", function () {
    const parsed = parseSyncDocument({
      ...createEmptySyncDocument("A", now),
      tabs: [tab(123, now, "A"), { ...tab(456, now, "A"), id: "../outside" }],
    });
    const unsupported = parseSyncDocument({
      ...createEmptySyncDocument("A", now),
      formatVersion: 99,
    });

    assert.equal(parsed?.tabs.length, 1);
    assert.equal(unsupported, null);
  });

  it("keeps independent changes from both devices", function () {
    const local = createEmptySyncDocument("A", now);
    const shared = createEmptySyncDocument("B", now);
    local.tabs = [tab(123, now - 20, "A")];
    shared.tabs = [tab(456, now - 10, "B")];

    const merged = mergeSyncDocuments(local, shared, { now });

    assert.deepEqual(
      merged.tabs.map((record) => record.itemId),
      [123, 456],
    );
  });

  it("chooses the later record for the same tab", function () {
    const local = createEmptySyncDocument("A", now);
    const shared = createEmptySyncDocument("B", now);
    local.tabs = [tab(123, now - 20, "A", false)];
    shared.tabs = [tab(123, now - 10, "B")];

    const merged = mergeSyncDocuments(local, shared, { now });

    assert.equal(merged.tabs[0].open, true);
    assert.equal(merged.tabs[0].deviceId, "B");
  });

  it("breaks equal timestamps deterministically by device ID", function () {
    const local = createEmptySyncDocument("A", now);
    const shared = createEmptySyncDocument("B", now);
    local.tabs = [tab(123, now, "A", false)];
    shared.tabs = [tab(123, now, "B")];

    const first = mergeSyncDocuments(local, shared, { now });
    const second = mergeSyncDocuments(shared, local, { now });

    assert.equal(first.tabs[0].deviceId, "B");
    assert.deepEqual(first.tabs, second.tabs);
  });

  it("purges old tombstones and blocks stale offline resurrection", function () {
    const local = createEmptySyncDocument("D", now);
    const shared = createEmptySyncDocument("A", now);
    const cutoff = now - SYNC_TOMBSTONE_RETENTION_MS;
    local.tabs = [tab(123, cutoff - 60_000, "D")];
    shared.tabs = [tab(123, cutoff - 31 * 24 * 60 * 60 * 1000, "A", false)];

    const merged = mergeSyncDocuments(local, shared, { now });

    assert.equal(merged.purgedBefore, cutoff);
    assert.deepEqual(merged.tabs, []);
  });

  it("preserves old live records already present in the shared snapshot", function () {
    const local = createEmptySyncDocument("D", now);
    const shared = createEmptySyncDocument("A", now);
    const cutoff = now - SYNC_TOMBSTONE_RETENTION_MS;
    local.purgedBefore = cutoff;
    shared.purgedBefore = cutoff;
    shared.tabs = [tab(456, cutoff - 90 * 24 * 60 * 60 * 1000, "A")];

    const merged = mergeSyncDocuments(local, shared, { now });

    assert.deepEqual(merged.tabs, shared.tabs);
  });
});
