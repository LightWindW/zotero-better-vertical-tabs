import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function load(source, globals = {}, modules = {}) {
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    { exports, require: (name) => modules[name] ?? {}, ...globals },
  );
  return exports;
}

function fixture({ dirty = true, failWrite = false } = {}) {
  const model = load(readFileSync("src/modules/sync/syncModel.ts", "utf8"));
  const tab = (itemId) => ({
    id: model.syncTabId(itemId),
    itemId,
    open: true,
    categoryId: null,
    order: itemId - 1,
    updatedAt: Date.now() - 1000,
    deviceId: "A",
  });
  const baseline = { ...model.createEmptySyncDocument("A", 1), tabs: [tab(1)] };
  const state = {
    deviceId: "A",
    dirty,
    lastImportedAt: 1,
    baseline,
    syncUncategorized: true,
    syncSavedCategories: true,
    pendingFigureIds: [],
  };
  const files = new Map([
    [
      "/shared/sync.json",
      JSON.stringify({ ...baseline, tabs: [tab(1), tab(3)] }),
    ],
  ]);
  let opened = (dirty ? [1, 2] : [1]).map((itemId) => ({
    itemId,
    tabId: `local-${itemId}`,
  }));
  let observer, blocker;
  let writes = 0;
  const errors = [];
  const service = load(
    readFileSync("src/modules/sync/syncService.ts", "utf8") +
      "\nexport function seed(s: any) { localState = s; attachedDocuments.set({} as Document, []); }",
    {
      PathUtils: { ...posix, parent: posix.dirname },
      Zotero: { getStorageDirectory: () => ({ path: "/local" }) },
      ztoolkit: { log: (...args) => errors.push(args) },
      IOUtils: {
        exists: async (file) => files.has(file),
        readUTF8: async (file) => files.get(file),
        makeDirectory: async () => {},
        writeUTF8: async (file, value) => {
          if (file === "/shared/sync.json") {
            if (failWrite) throw new Error("Disk unavailable");
            writes++;
          }
          files.set(file, value);
        },
      },
      Services: {
        obs: {
          addObserver: (value) => (observer = value),
          removeObserver() {},
        },
      },
      ChromeUtils: {
        importESModule: () => ({
          AsyncShutdown: {
            profileBeforeChange: {
              addBlocker: (_name, value) => (blocker = value),
              removeBlocker() {},
            },
          },
        }),
      },
    },
    {
      "../../../package.json": { config: { prefsPrefix: "test" } },
      "./syncModel": model,
      "./syncPreferences": {
        isSyncEnabled: () => true,
        shouldSyncUncategorized: () => true,
        shouldSyncSavedCategories: () => true,
        getSyncFilePath: () => "/shared/sync.json",
        getSyncFiguresDirectory: () => "/shared/figures",
      },
      "../track/categoryManager": {
        getData: () => ({
          categories: [],
          uncategorizedOrder: ["local-1", "local-2"],
          uncategorizedItemIds: [1, 2],
        }),
      },
      "../track/itemTracker": { getOpenedPDFs: () => opened },
      "../save/savedCategoryStore": {
        loadSavedCategories: async () => ({ categories: [] }),
      },
      "../ui/cardFigure": { listCardFigureItemIds: async () => [] },
      "./syncStatus": { setSyncCloudFileUpdatedAt() {} },
    },
  );
  service.seed(state);
  return {
    service,
    state,
    errors,
    document: () => JSON.parse(files.get("/shared/sync.json")),
    writes: () => writes,
    quit: async () => {
      service.registerSyncShutdown();
      observer.observe();
      opened = []; // Simulate window teardown immediately after quit notification.
      await blocker();
    },
  };
}

test("quit uploads without debounce, preserves tabs during teardown and merges remote changes", async () => {
  const f = fixture();
  await f.quit();
  assert.equal(f.errors.length, 0);
  assert.equal(f.writes(), 1);
  assert.deepEqual(
    f
      .document()
      .tabs.map((tab) => tab.itemId)
      .sort(),
    [1, 2, 3],
  );
  assert.ok(f.document().tabs.every((tab) => !tab.deleted));
  assert.equal(f.state.dirty, false);
  assert.equal(f.state.lastImportedAt, 0);
});

test("unchanged device does not write on close", async () => {
  const f = fixture({ dirty: false });
  await f.quit();
  assert.equal(f.errors.length, 0);
  assert.equal(f.writes(), 0);
});

test("write failure retains dirty state for retry", async () => {
  const f = fixture({ failWrite: true });
  await f.quit();
  assert.equal(f.errors.length, 1);
  assert.equal(f.state.dirty, true);
  assert.equal(f.writes(), 0);
});

test("overlapping close hooks perform only one upload", async () => {
  const f = fixture();
  await Promise.all([
    f.service.flushSyncBeforeClose(),
    f.service.flushSyncBeforeClose(),
  ]);
  assert.equal(f.errors.length, 0);
  assert.equal(f.writes(), 1);
});
