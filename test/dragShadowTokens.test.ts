import { assert } from "chai";
import { readFileSync } from "node:fs";
import {
  LAYERED_SHADOW_PREF,
  LAYERED_SHADOW_ROOT_CLASS,
  isLayeredShadowEnabled,
  syncLayeredShadowClass,
} from "../src/modules/render/shadowPref";
import {
  DRAG_DARK_OUTLINE_COLOR,
  DRAG_LIGHT_OUTLINE_COLOR,
  LEGACY_DRAG_CARD_SHADOW,
  SHADOW_DARK_DEPTH,
  SHADOW_DARK_TOP_RIM,
  SHADOW_LG,
  SHADOW_MD,
  SHADOW_SM,
  getHoverTooltipShadow,
  resetShadowDebug,
  setShadowDebugLayer,
  splitShadowLayers,
} from "../src/modules/render/styles/shadowTokens";
import { getStyles } from "../src/modules/render/styles/index";
import { scaleBoxShadowAlpha } from "../src/modules/drag/floatDragCard";
import { getPopupColors } from "../src/modules/render/popupStyleUtils";

function blurPxOf(layer: string): number {
  const noColor = layer
    .replace(/rgba?\([^)]*\)/g, "")
    .replace(/#[0-9a-fA-F]{3,8}/g, "")
    .replace(/\binset\b/g, "")
    .trim();
  const nums = noColor.split(/\s+/).map((s) => parseFloat(s));
  // x, y, blur[, spread] — skill layers are zero-length x/y (no negative x).
  assert.isAtLeast(nums.length, 3, `layer has x/y/blur lengths: ${layer}`);
  return nums[2];
}

describe("four-layer progressive shadow tokens (shadow1.0)", function () {
  it("maps shadow-lg to four true Gaussian blurs with negative outer spread and no hard ring", function () {
    const layers = splitShadowLayers(SHADOW_LG);
    assert.lengthOf(layers, 4);
    for (const layer of layers) {
      assert.notInclude(layer, "inset");
      assert.isAbove(blurPxOf(layer), 0, `blur > 0 for ${layer}`);
    }
    assert.include(layers[0], "0 2px 4px 0");
    assert.include(layers[1], "0 8px 16px -2px");
    assert.include(layers[2], "0 20px 40px -6px");
    assert.include(layers[3], "0 40px 80px -12px");
  });

  it("keeps skill shadow-md exact and shadow-sm compact for backing stack cards", function () {
    assert.strictEqual(splitShadowLayers(SHADOW_MD).length, 4);
    assert.strictEqual(splitShadowLayers(SHADOW_SM).length, 3);
    assert.include(SHADOW_MD, "0 24px 48px 0 rgba(15, 23, 42, 0.052)");
    assert.include(SHADOW_SM, "0 4px 8px -1px rgba(15, 23, 42, 0.04)");
  });

  it("provides dark four-layer depth, micro-hairline and inset top specular rim", function () {
    assert.lengthOf(splitShadowLayers(SHADOW_DARK_DEPTH), 4);
    assert.include(
      SHADOW_DARK_TOP_RIM,
      "inset 0 1px 0 0 rgba(255, 255, 255, 0.12)",
    );
    const darkTooltip = splitShadowLayers(getHoverTooltipShadow(true));
    assert.lengthOf(darkTooltip, 5);
    assert.include(darkTooltip[4], SHADOW_DARK_TOP_RIM);
    assert.include(darkTooltip[4], "--vt-sh-rim");
    const lightTooltip = getHoverTooltipShadow(false);
    assert.notInclude(lightTooltip, "inset");
  });

  it("scales alpha on all four layers during entrance/landing fade without shifting geometry", function () {
    const half = scaleBoxShadowAlpha(getDragTopCardShadowCssForTest(), 0.5);
    const layers = splitShadowLayers(half);
    assert.lengthOf(layers, 5);
    assert.include(layers[0], "rgba(15, 23, 42, 0.013)");
    assert.include(layers[3], "rgba(15, 23, 42, 0.048)");
    assert.include(layers[1], "8px 16px -2px");
  });

  // Resolved light top-card stack fallback (same string shadowStyles emits inside var()).

  function getDragTopCardShadowCssForTest(): string {
    const css = getStyles();
    const marker = "var(--vt-sh-contact, ";
    const start = css.indexOf(marker);
    assert.isAbove(start, -1);
    // Extract the fallback values of the 5 var() slots of the first rule.
    const open = css.indexOf("box-shadow:", start) >= 0 ? start : start;
    const close = css.indexOf(";", open);
    const ruleValue = css.slice(start, close);
    const layers = splitShadowLayers(ruleValue);
    assert.lengthOf(layers, 5);
    // Each layer is `var(--name, <fallback>)` -> pull fallback inside outer parens.
    return layers
      .map((l) => {
        const m = l.match(/^var\([^,]+,\s*([\s\S]+)\)$/);
        assert.isNotNull(m, `fallback parseable: ${l}`);
        return m![1];
      })
      .join(", ");
  }

  describe("shadowStyles wiring & scope isolation", function () {
    it("keeps legacy drag shadow by default and gates four-layer stack behind .vt-layered-shadow", function () {
      const css = getStyles();
      // Legacy shadow restored on the base rule (applies whenever pref is off).
      assert.include(css, `box-shadow: ${LEGACY_DRAG_CARD_SHADOW};`);
      assert.strictEqual(DRAG_LIGHT_OUTLINE_COLOR, "rgba(0, 0, 0, 0.08)");
      assert.strictEqual(DRAG_DARK_OUTLINE_COLOR, "rgba(255, 255, 255, 0.1)");
      assert.include(css, `outline: 1px solid ${DRAG_LIGHT_OUTLINE_COLOR};`);
      assert.include(css, `outline-color: ${DRAG_DARK_OUTLINE_COLOR};`);
      assert.include(
        css,
        `:root.${LAYERED_SHADOW_ROOT_CLASS} .vt-drag-float-card {`,
      );
      assert.include(
        css,
        `:root.${LAYERED_SHADOW_ROOT_CLASS} .vt-drag-float-card.vt-drag-float-stack {`,
      );
      // Never transition box-shadow on drag cards.
      const lastFloatIdx = css.lastIndexOf(".vt-drag-float-card {");
      const block = css.slice(lastFloatIdx, css.indexOf("}", lastFloatIdx));
      assert.notMatch(block, /transition:\s*[^;]*box-shadow/);
    });

    it("switches hover & menu shadows only when pref is ON; borders always original; dialog untouched", function () {
      const g = globalThis as unknown as { Zotero?: unknown };
      const prevZotero = g.Zotero;
      let prefValue: unknown = undefined;
      g.Zotero = {
        Prefs: {
          get: (key: string) =>
            key === LAYERED_SHADOW_PREF ? prefValue : undefined,
        },
      };
      try {
        const makeDoc = (dark: boolean) =>
          ({
            documentElement: { style: {} },
            defaultView: {
              CSS: { supports: () => false },
              matchMedia: () => ({ matches: dark }),
            },
          }) as unknown as Document;
        const doc = makeDoc(false);
        const darkDoc = makeDoc(true);
        const LEGACY_LIGHT = "0 2px 8px rgba(0,0,0,0.12)";
        const LEGACY_DARK = "0 2px 8px rgba(0,0,0,0.3)";

        // Unset / false → original shadows everywhere.
        for (const v of [undefined, false]) {
          prefValue = v;
          assert.isFalse(isLayeredShadowEnabled());
          assert.strictEqual(getPopupColors(doc, "hover").shadow, LEGACY_LIGHT);
          assert.strictEqual(getPopupColors(doc, "menu").shadow, LEGACY_LIGHT);
          assert.strictEqual(
            getPopupColors(darkDoc, "hover").shadow,
            LEGACY_DARK,
          );
          assert.strictEqual(
            getPopupColors(darkDoc, "menu").shadow,
            LEGACY_DARK,
          );
        }

        // Pref true → four-layer stack for hover + menu, original borders,
        // dialog keeps its own shadow; dark pref off still legacy.
        prefValue = true;
        assert.isTrue(isLayeredShadowEnabled());
        const hover = getPopupColors(doc, "hover");
        const menu = getPopupColors(doc, "menu");
        assert.lengthOf(splitShadowLayers(hover.shadow), 5);
        assert.strictEqual(hover.border, "1px solid #b6b6b6");
        assert.strictEqual(menu.border, "1px solid #b6b6b6");
        assert.strictEqual(menu.shadow, hover.shadow);
        assert.strictEqual(getPopupColors(doc, "dialog").shadow, LEGACY_LIGHT);

        const darkHover = getPopupColors(darkDoc, "hover");
        assert.strictEqual(darkHover.border, "1px solid #555");
        assert.include(darkHover.shadow, "inset");
        assert.strictEqual(
          getPopupColors(darkDoc, "menu").shadow,
          darkHover.shadow,
        );
      } finally {
        g.Zotero = prevZotero;
      }
    });

    it("syncs root class from pref and keeps preference UI wiring & default-off labels", function () {
      const classes = new Set<string>();
      const doc = {
        documentElement: {
          classList: {
            toggle: (cls: string, force: boolean) => {
              if (force) classes.add(cls);
              else classes.delete(cls);
            },
            remove: (cls: string) => classes.delete(cls),
          },
        },
      } as unknown as Document;
      const g = globalThis as unknown as { Zotero?: unknown };
      const prevZotero = g.Zotero;
      let enabled = false;
      g.Zotero = {
        Prefs: {
          get: (key: string) =>
            key === LAYERED_SHADOW_PREF ? enabled : undefined,
        },
      };
      try {
        syncLayeredShadowClass(doc);
        assert.isFalse(classes.has(LAYERED_SHADOW_ROOT_CLASS));
        enabled = true;
        syncLayeredShadowClass(doc);
        assert.isTrue(classes.has(LAYERED_SHADOW_ROOT_CLASS));
      } finally {
        g.Zotero = prevZotero;
      }

      const prefsJs = readFileSync("addon/prefs.js", "utf8");
      assert.include(
        prefsJs,
        'pref("verticalTabs.applyLayeredShadow", false);',
      );

      const xhtml = readFileSync("addon/content/preferences.xhtml", "utf8");
      const blurIdx = xhtml.indexOf('preference="verticalTabs.enableBlur"');
      const shadowIdx = xhtml.indexOf(
        'preference="verticalTabs.applyLayeredShadow"',
      );
      const animIdx = xhtml.indexOf(
        'preference="verticalTabs.applyExpandCollapseAnimation"',
      );
      assert.isAbove(blurIdx, 0);
      assert.isAbove(shadowIdx, blurIdx, "new toggle placed below blur toggle");
      assert.isAbove(animIdx, shadowIdx, "new toggle placed above next option");
      assert.include(
        xhtml,
        'data-l10n-id="pref-vertical-tabs-apply-layered-shadow"',
      );

      const zh = readFileSync("addon/locale/zh-CN/preferences.ftl", "utf8");
      assert.include(zh, ".label = 应用磨砂玻璃效果（阅读器页面暂不支持）");
      assert.notInclude(zh, "打开磨砂玻璃效果");
      assert.include(zh, ".label = 应用新阴影效果");
      for (const locale of ["en-US", "es-ES"]) {
        const ftl = readFileSync(
          `addon/locale/${locale}/preferences.ftl`,
          "utf8",
        );
        assert.include(ftl, "pref-vertical-tabs-apply-layered-shadow =");
      }
    });

    it("dev-only shadow debug layer toggle is off by default and cleanly reversible", function () {
      const props = new Map<string, string>();
      const doc = {
        documentElement: {
          style: {
            setProperty: (k: string, v: string) => void props.set(k, v),
            removeProperty: (k: string) => void props.delete(k),
          },
        },
        querySelectorAll: () => [],
      } as unknown as Document;

      assert.strictEqual(props.size, 0, "no debug overrides by default");
      setShadowDebugLayer(doc, "ambient", false);
      assert.strictEqual(
        props.get("--vt-sh-ambient"),
        "0 0 0 0 rgba(0, 0, 0, 0)",
      );
      setShadowDebugLayer(doc, "ambient", true);
      assert.isFalse(props.has("--vt-sh-ambient"));
      resetShadowDebug(doc);
      assert.strictEqual(props.size, 0);
    });
  });
});
