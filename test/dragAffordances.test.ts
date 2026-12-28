import { assert } from "chai";
import {
  DRAG_THRESHOLD_PREF_X,
  DRAG_THRESHOLD_PREF_Y,
  FAST_DRAG_THRESHOLD_DEVICE_PX,
  applyFastDragThresholdPrefs,
  restoreFastDragThresholdPrefs,
  type DragThresholdPrefStore,
} from "../src/modules/drag/dragThreshold";
import { getStyles } from "../src/modules/render/styles";
import { SIDEBAR_ID } from "../src/modules/render/styles/tokens";

function createMockPrefStore(initial: Record<string, number> = {}) {
  const values = new Map<string, number>(Object.entries(initial));
  const store: DragThresholdPrefStore = {
    prefHasUserValue: (name) => values.has(name),
    getIntPref: (name) => values.get(name) ?? 0,
    setIntPref: (name, value) => {
      values.set(name, value);
    },
    clearUserPref: (name) => {
      values.delete(name);
    },
  };
  return { store, values };
}

describe("drag affordances", function () {
  describe("fast native drag threshold prefs", function () {
    it("sets X/Y pref threshold to 1 so Gecko (> threshold) triggers at 2 physical px", function () {
      const { store, values } = createMockPrefStore();
      applyFastDragThresholdPrefs(store);
      assert.strictEqual(values.get(DRAG_THRESHOLD_PREF_X), 1);
      assert.strictEqual(values.get(DRAG_THRESHOLD_PREF_Y), 1);
      assert.strictEqual(FAST_DRAG_THRESHOLD_DEVICE_PX, 1);
    });

    it("restores prior user overrides and clears newly created ones", function () {
      const { store, values } = createMockPrefStore({
        [DRAG_THRESHOLD_PREF_X]: 8,
      });
      const saved = applyFastDragThresholdPrefs(store);
      assert.strictEqual(values.get(DRAG_THRESHOLD_PREF_X), 1);
      assert.strictEqual(values.get(DRAG_THRESHOLD_PREF_Y), 1);

      restoreFastDragThresholdPrefs(store, saved);
      assert.strictEqual(values.get(DRAG_THRESHOLD_PREF_X), 8);
      assert.isFalse(values.has(DRAG_THRESHOLD_PREF_Y));
    });
  });

  describe("floating dashed drop frame and native hover cursor", function () {
    it("draws dashed frame on absolute ::after overlay, not container outline", function () {
      const css = getStyles();
      assert.include(css, ".vertical-tabs-category::after");
      assert.include(css, ".vertical-tabs-drop-zone::after");
      assert.include(css, `#${SIDEBAR_ID} .vertical-tabs-drop-zone::after {`);
      const start = css.indexOf(
        `.vertical-tabs-category::after,\n    #${SIDEBAR_ID} .vertical-tabs-drop-zone::after`,
      );
      assert.isAbove(start, -1);
      const block = css.slice(start, css.indexOf("}", start));
      assert.include(block, "position: absolute");
      assert.include(block, "pointer-events: none");
      assert.include(block, "opacity: 0");
      assert.notInclude(block, "border: 1px solid");
      assert.notMatch(
        css,
        /\.vertical-tabs-category\s*\{[^}]*outline:\s*1px\s+dashed/,
      );
    });

    it("keeps default mouse cursor on tab rows, category headers and row band", function () {
      const css = getStyles();
      assert.match(css, /\.vertical-tabs-item\s*\{[^}]*cursor:\s*default;/);
      assert.match(
        css,
        /\.vertical-tabs-category-header\s*\{[^}]*cursor:\s*default;/,
      );
      assert.match(css, /\.vertical-tabs-home-btn\s*\{[^}]*cursor:\s*default;/);
      assert.include(css, ".vt-sidebar-row-band-hover {");
      assert.notInclude(css, ".vt-sidebar-row-band-hover *");
    });

    it("uses default cursor on top header buttons and popup menus", function () {
      const css = getStyles();
      assert.match(css, /\.vertical-tabs-pin-btn\s*\{[^}]*cursor:\s*default;/);
      assert.match(
        css,
        /\.vertical-tabs-more-btn,\s*\n\s*#better-vertical-tabs-vertical-tabs-sidebar \.vertical-tabs-sync-btn\s*\{[^}]*cursor:\s*default;/,
      );
      assert.include(css, ".vertical-tabs-more-menu *");
      assert.include(css, "#vertical-tabs-item-menu *");
      assert.include(css, "#vertical-tabs-context-menu *");
      assert.match(css, /#vt-reader-cat-menu \*\s*\{\s*cursor:\s*default\s*!important;/);
    });

    it("keeps More button hover class while its menu is open", function () {
      const css = getStyles();
      assert.include(
        css,
        ".vertical-tabs-more-btn.vertical-tabs-more-btn-menu-open",
      );
    });

    it("paints insertion lines in light color in dark mode", function () {
      const css = getStyles();
      const idx = css.lastIndexOf(
        "#better-vertical-tabs-vertical-tabs-sidebar .vertical-tabs-category-gap-indicator",
      );
      assert.isAbove(idx, -1);
      const blockStart = css.lastIndexOf("{", idx);
      const blockEnd = css.indexOf("}", idx);
      const block = css.slice(blockStart, blockEnd);
      assert.include(block, "background: rgba(230, 230, 230, 0.6)");
      assert.isAbove(css.lastIndexOf("@media (prefers-color-scheme: dark)", idx), 0);
    });
  });
});
