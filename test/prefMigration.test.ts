import { assert } from "chai";
import { migrateLegacyPluginPrefs } from "../src/modules/core/prefMigration";

// Regression tests for the one-time "ghost pref branch" migration.
//
// Older builds passed the already-absolute pref name with `global=false`, so
// tabHeight/pinned/width/categoryColors were stored under
// `extensions.zotero.extensions.zotero.*` while the preferences UI wrote the
// real branch. The migration must adopt the legacy value only when the real
// branch still holds the install default, and then clear the dead branch.

const PREFIX = "extensions.zotero.better-vertical-tabs";

interface PrefStub {
  real: Map<string, unknown>;
  legacy: Map<string, unknown>;
  setCalls: Array<{ name: string; global: boolean }>;
  clearCalls: Array<{ name: string; global: boolean }>;
  failingGets: Set<string>;
}

let stub: PrefStub;
let loggedErrors: unknown[];

function installZoteroStub(): void {
  stub = {
    real: new Map(),
    legacy: new Map(),
    setCalls: [],
    clearCalls: [],
    failingGets: new Set(),
  };
  loggedErrors = [];
  (globalThis as any).Zotero = {
    Prefs: {
      get: (name: string, global?: boolean) => {
        if (stub.failingGets.has(name)) throw new Error(`cannot read ${name}`);
        return (global ? stub.real : stub.legacy).get(name);
      },
      set: (name: string, value: unknown, global?: boolean) => {
        stub.setCalls.push({ name, global: !!global });
        (global ? stub.real : stub.legacy).set(name, value);
      },
      clear: (name: string, global?: boolean) => {
        stub.clearCalls.push({ name, global: !!global });
        (global ? stub.real : stub.legacy).delete(name);
      },
    },
    logError: (error: unknown) => loggedErrors.push(error),
  };
}

function removeZoteroStub(): void {
  delete (globalThis as any).Zotero;
}

describe("legacy plugin pref migration", function () {
  beforeEach(function () {
    installZoteroStub();
  });

  afterEach(function () {
    removeZoteroStub();
  });

  it("adopts the legacy value when the real branch still holds the default", function () {
    stub.real.set(`${PREFIX}.verticalTabs.tabHeight`, "loose");
    stub.legacy.set(`${PREFIX}.verticalTabs.tabHeight`, "compact");

    migrateLegacyPluginPrefs();

    assert.equal(stub.real.get(`${PREFIX}.verticalTabs.tabHeight`), "compact");
    assert.isFalse(stub.legacy.has(`${PREFIX}.verticalTabs.tabHeight`));
  });

  it("keeps a real-branch value that differs from the install default", function () {
    stub.real.set(`${PREFIX}.verticalTabs.tabHeight`, "extraLoose");
    stub.legacy.set(`${PREFIX}.verticalTabs.tabHeight`, "compact");

    migrateLegacyPluginPrefs();

    assert.equal(
      stub.real.get(`${PREFIX}.verticalTabs.tabHeight`),
      "extraLoose",
    );
    // The dead branch is cleared either way.
    assert.isFalse(stub.legacy.has(`${PREFIX}.verticalTabs.tabHeight`));
    assert.isFalse(
      stub.setCalls.some((call) =>
        call.name.endsWith("verticalTabs.tabHeight"),
      ),
    );
  });

  it("adopts a legacy width when the real branch has no default", function () {
    stub.legacy.set(`${PREFIX}.verticalTabs.width`, 300);

    migrateLegacyPluginPrefs();

    assert.equal(stub.real.get(`${PREFIX}.verticalTabs.width`), 300);
  });

  it("does nothing when there is no legacy value", function () {
    migrateLegacyPluginPrefs();

    assert.deepEqual(stub.setCalls, []);
    assert.deepEqual(stub.clearCalls, []);
  });

  it("only writes/clears the real/legacy branch respectively", function () {
    stub.legacy.set(`${PREFIX}.verticalTabs.pinned`, true);

    migrateLegacyPluginPrefs();

    assert.deepEqual(stub.setCalls, [
      { name: `${PREFIX}.verticalTabs.pinned`, global: true },
    ]);
    assert.deepEqual(stub.clearCalls, [
      { name: `${PREFIX}.verticalTabs.pinned`, global: false },
    ]);
  });

  it("keeps migrating the remaining keys when one read throws", function () {
    stub.legacy.set(`${PREFIX}.verticalTabs.tabHeight`, "compact");
    stub.legacy.set(`${PREFIX}.verticalTabs.categoryColors`, "#112233");
    stub.failingGets.add(`${PREFIX}.verticalTabs.tabHeight`);

    migrateLegacyPluginPrefs();

    assert.equal(loggedErrors.length, 1);
    assert.equal(
      stub.real.get(`${PREFIX}.verticalTabs.categoryColors`),
      "#112233",
    );
  });
});
