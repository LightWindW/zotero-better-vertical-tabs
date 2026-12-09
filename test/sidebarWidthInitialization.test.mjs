import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

test("pinned width initialization works without a sandbox-global MutationObserver", () => {
  const listeners = new Set();
  const wrapper = {
    clientWidth: 260,
    style: {},
    getBoundingClientRect: () => ({ left: 0, right: 260, width: 260 }),
    removeAttribute() {},
  };
  const splitter = { style: {}, removeAttribute() {} };
  const state = {};
  const win = {
    innerWidth: 1000,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    addEventListener: (name) => listeners.add(`window:${name}`),
    removeEventListener: (name) => listeners.delete(`window:${name}`),
  };
  const doc = {
    defaultView: win,
    getElementById: (id) =>
      id === "browser"
        ? {
            getBoundingClientRect: () => ({ right: 1000 }),
          }
        : null,
    addEventListener: (name) => listeners.add(name),
    removeEventListener: (name) => listeners.delete(name),
  };
  const exports = {};
  const modules = {
    "../../../package.json": { config: { prefsPrefix: "test" } },
    "./animation": { getSavedWidth: () => 260 },
    "./elements": {
      findOrCreateWrapper: () => ({ wrapper, splitter }),
      MAX_WIDTH: 800,
      MIN_WIDTH: 160,
    },
    "./state": { clearWidthObserver() {}, getDocState: () => state },
  };
  vm.runInNewContext(
    ts.transpileModule(readFileSync("src/modules/sidebar/width.ts", "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports, require: (id) => modules[id] },
  );

  // Missing global constructors in Zotero's plugin sandbox must not abort
  // sidebar initialization before the renderer can populate its categories.
  assert.doesNotThrow(() => exports.setWrapperAndSplitter(doc, "pinned"));
  assert.equal(wrapper.style.width, "260px");
  assert.equal(wrapper.style.maxWidth, "800px");
  assert.equal(typeof state.widthObserverCleanup, "function");
  state.widthObserverCleanup();
  assert.equal(listeners.size, 0);
});

test("stacked geometry preserves width and clamps only when window space shrinks", () => {
  let viewportRight = 900;
  let width = 400;
  let stacked = false;
  const style = {};
  let resized;
  let pendingFrame;
  const pane = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 700, width: 350 }),
    closest: () => (stacked ? pane : null),
  };
  const wrapper = {
    get clientWidth() {
      return width;
    },
    style,
    getBoundingClientRect: () => {
      const current = Number.parseFloat(style.width) || width;
      return { left: 0, right: current, width: current };
    },
    removeAttribute() {},
  };
  const browser = { getBoundingClientRect: () => ({ right: viewportRight }) };
  const state = {};
  const win = {
    get innerWidth() {
      return viewportRight;
    },
    requestAnimationFrame: (callback) => {
      pendingFrame = callback;
      return 1;
    },
    cancelAnimationFrame: () => {
      pendingFrame = null;
    },
    setTimeout: () => 1,
    clearTimeout() {},
    ResizeObserver: class {
      constructor(callback) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const doc = {
    defaultView: win,
    getElementById: (id) => ({ browser, "zotero-item-pane": pane })[id],
    addEventListener() {},
    removeEventListener() {},
  };
  const exports = {};
  const modules = {
    "../../../package.json": { config: { prefsPrefix: "test" } },
    "./animation": { getSavedWidth: () => width },
    "./elements": {
      findOrCreateWrapper: () => ({
        wrapper,
        splitter: { style: {}, removeAttribute() {} },
      }),
      MAX_WIDTH: 800,
      MIN_WIDTH: 160,
    },
    "./state": { clearWidthObserver() {}, getDocState: () => state },
  };
  vm.runInNewContext(
    ts.transpileModule(readFileSync("src/modules/sidebar/width.ts", "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports, require: (id) => modules[id] },
  );
  exports.setWrapperAndSplitter(doc, "pinned");
  assert.equal(style.maxWidth, "580px");

  stacked = true;
  resized();
  assert.equal(style.maxWidth, "800px");
  assert.equal(style.width, "400px", "stacking must not enlarge the sidebar");
  assert.equal(
    style.minWidth,
    "160px",
    "the wrapper keeps its normal minimum while the mode is stable",
  );

  viewportRight = 350;
  assert.equal(exports.getPinnedMaxWidth(doc, wrapper), 326);
  resized();
  assert.equal(
    style.width,
    "400px",
    "keep the current width at animation start",
  );
  pendingFrame(0);
  pendingFrame(110);
  assert.ok(Number.parseFloat(style.width) < 400);
  assert.ok(Number.parseFloat(style.width) > 326);
  pendingFrame(220);
  assert.equal(style.width, "326px");
  width = 326;
  viewportRight = 900;
  resized();
  assert.equal(
    style.width,
    "326px",
    "more available space must not resurrect the old width",
  );
  state.widthObserverCleanup();
});
