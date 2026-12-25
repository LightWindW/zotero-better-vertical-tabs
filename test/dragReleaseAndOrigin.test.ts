import { assert } from "chai";
import {
  DROP_LINE_COLLAPSE_MS,
  computeLineCollapseTransforms,
} from "../src/modules/drag/dropLineCollapse";
import { resolveCloseButtonColorSync } from "../src/modules/render/categoryTheme";
import { resolveSourceOriginIndicatorKind } from "../src/modules/drag/dropPreview";

describe("drag release line collapse & origin preview", function () {
  it("contracts the exit line symmetrically toward a fixed center", function () {
    const { from, to } = computeLineCollapseTransforms({
      left: 12.345,
      top: 240.126,
    });
    assert.strictEqual(from, "translate3d(12.35px, 240.13px, 0) scaleX(1)");
    assert.strictEqual(to, "translate3d(12.35px, 240.13px, 0) scaleX(0)");
    // Identical translate => transform-origin 50% keeps center stationary.
    assert.strictEqual(
      from.slice(0, from.indexOf(" scaleX")),
      to.slice(0, to.indexOf(" scaleX")),
    );
    assert.isAbove(DROP_LINE_COLLAPSE_MS, 100);
  });

  it("resolves close-button gradient color from the CURRENT wrapper", function () {
    const colored = resolveCloseButtonColorSync("#BCD5C7", "#234035", false);
    assert.deepEqual(colored, {
      light: "#BCD5C7",
      dark: "#234035",
      closeBg: "#BCD5C7",
    });
    const dark = resolveCloseButtonColorSync("#BCD5C7", "#234035", true);
    assert.strictEqual(dark.closeBg, "#234035");
    // Moved into an uncolored category / uncategorized: clear old tint.
    const uncolored = resolveCloseButtonColorSync(undefined, undefined, false);
    assert.deepEqual(uncolored, { light: null, dark: null, closeBg: null });
  });

  it("maps the origin slot to the exact baseline indicator branch", function () {
    assert.strictEqual(resolveSourceOriginIndicatorKind(0, -1), "empty");
    assert.strictEqual(resolveSourceOriginIndicatorKind(3, 0), "top-gap");
    assert.strictEqual(resolveSourceOriginIndicatorKind(3, 2), "above-anchor");
    assert.strictEqual(resolveSourceOriginIndicatorKind(3, -1), "last-after");
  });
});
