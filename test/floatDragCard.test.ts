import { assert } from "chai";
import {
  FLOAT_CARD_SCALE,
  FLOAT_ENTRANCE_EASE_OUT_MS,
  FLOAT_FLIGHT_EASE_OUT_MS,
  FLOAT_FLIGHT_FADE_START_RATIO,
  FLOAT_LIFT_Y_PX,
  FLOAT_OFFSET_EASE_OUT_MS,
  FLOAT_PULL_ASIDE_PX,
  HANDOFF_FLIP_TOLERANCE_PX,
  MAX_STACK_CARDS,
  STACK_OFFSET_X_PX,
  STACK_OFFSET_Y_PX,
  computeEntranceOffsets,
  computeEntranceSurfaceOpacity,
  computeFloatCardPose,
  computeFloatLandingRect,
  computeFlightOpacity,
  computeFlightPosition,
  computeFlightProgress,
  computeStackCardCount,
  computeStackedCardPose,
  computeFlipDelta,
  computeReturnSlotTargetHeight,
  computeSurfacePaintAtAlpha,
  scaleBoxShadowAlpha,
  scaleCssColorAlpha,
  easeOutCubic,
  rebaseFlightOrigin,
  shouldKeepCardBackgroundSolid,
  computeItemCardBackgroundOverride,
  summarizeIntervals,
} from "../src/modules/drag/floatDragCard";
import { getStyles } from "../src/modules/render/styles";

describe("floatDragCard ease-out entrance, flight & fade", function () {
  it("keeps card unscaled at scale 1 with final pull/lift constants", function () {
    assert.strictEqual(FLOAT_CARD_SCALE, 1);
    assert.strictEqual(FLOAT_PULL_ASIDE_PX, 12);
    assert.strictEqual(FLOAT_LIFT_Y_PX, -8);
    const pose = computeFloatCardPose(200, 100, 100, 18);
    assert.strictEqual(pose.x, 200 - 100 + FLOAT_PULL_ASIDE_PX);
    assert.strictEqual(pose.y, 100 - 18 + FLOAT_LIFT_Y_PX);
    assert.strictEqual(pose.scale, 1);
  });

  it("easeOutCubic starts at 0, ends at 1 and is monotonic ease-out (no overshoot)", function () {
    assert.strictEqual(easeOutCubic(0), 0);
    assert.strictEqual(easeOutCubic(1), 1);
    assert.strictEqual(easeOutCubic(-0.5), 0);
    assert.strictEqual(easeOutCubic(1.5), 1);
    assert.closeTo(easeOutCubic(0.5), 0.875, 1e-9);
    let prev = 0;
    for (let i = 1; i <= 100; i++) {
      const v = easeOutCubic(i / 100);
      assert.isAtLeast(v, prev);
      assert.isAtMost(v, 1);
      prev = v;
    }
  });

  it("fades white rounded surface and shadow together via ease-out from 0 to 1", function () {
    assert.strictEqual(computeEntranceSurfaceOpacity(0), 0);
    assert.strictEqual(
      computeEntranceSurfaceOpacity(FLOAT_ENTRANCE_EASE_OUT_MS),
      1,
    );
    assert.strictEqual(computeEntranceSurfaceOpacity(9999), 1);
    // Ease-out: first half of duration completes well over half the fade.
    assert.isAbove(
      computeEntranceSurfaceOpacity(FLOAT_ENTRANCE_EASE_OUT_MS * 0.5),
      0.6,
    );
    // Strictly monotonic increase during entrance.
    let prev = -1;
    for (let t = 0; t <= FLOAT_ENTRANCE_EASE_OUT_MS; t += 5) {
      const v = computeEntranceSurfaceOpacity(t);
      assert.isAbove(v, prev);
      prev = v;
    }
  });

  it("never moves pull/lift offsets while entrance fade runs (shadow cannot shift card)", function () {
    for (let t = 0; t <= FLOAT_ENTRANCE_EASE_OUT_MS; t += 5) {
      assert.deepEqual(computeEntranceOffsets(t), { offX: 0, offY: 0 });
    }
    // Pointer-still case: pose at t=0 and t=entrance end are pixel-identical to sourceRect.
    const sourceLeft = 36;
    const sourceTop = 240;
    const grabX = 40;
    const grabY = 18;
    const p0 = computeFloatCardPose(
      sourceLeft + grabX,
      sourceTop + grabY,
      grabX,
      grabY,
      1,
      computeEntranceOffsets(0).offX,
      computeEntranceOffsets(0).offY,
    );
    const pEnd = computeEntranceOffsets(FLOAT_ENTRANCE_EASE_OUT_MS);
    const p1 = computeFloatCardPose(
      sourceLeft + grabX,
      sourceTop + grabY,
      grabX,
      grabY,
      1,
      pEnd.offX,
      pEnd.offY,
    );
    assert.strictEqual(p0.x, sourceLeft);
    assert.strictEqual(p0.y, sourceTop);
    assert.strictEqual(p1.x, sourceLeft);
    assert.strictEqual(p1.y, sourceTop);
  });

  it("eases pull/lift offsets to final (12, -8) smoothly after entrance completes", function () {
    const mid = computeEntranceOffsets(
      FLOAT_ENTRANCE_EASE_OUT_MS + FLOAT_OFFSET_EASE_OUT_MS * 0.5,
    );
    assert.isAbove(mid.offX, 0);
    assert.isBelow(mid.offX, FLOAT_PULL_ASIDE_PX);
    assert.isAbove(mid.offY, FLOAT_LIFT_Y_PX); // -8 < mid.offY < 0
    assert.isBelow(mid.offY, 0);
    const finalOff = computeEntranceOffsets(
      FLOAT_ENTRANCE_EASE_OUT_MS + FLOAT_OFFSET_EASE_OUT_MS + 10,
    );
    assert.closeTo(finalOff.offX, FLOAT_PULL_ASIDE_PX, 1e-9);
    assert.closeTo(finalOff.offY, FLOAT_LIFT_Y_PX, 1e-9);
  });

  it("flights position via ease-out and reaches exact target at duration", function () {
    assert.strictEqual(computeFlightProgress(0), 0);
    assert.strictEqual(computeFlightProgress(FLOAT_FLIGHT_EASE_OUT_MS), 1);
    // First half of time covers 87.5% of distance (ease-out).
    const halfPos = computeFlightPosition(
      0,
      0,
      200,
      100,
      computeFlightProgress(FLOAT_FLIGHT_EASE_OUT_MS * 0.5),
    );
    assert.closeTo(halfPos.x, 175, 1e-6);
    assert.closeTo(halfPos.y, 87.5, 1e-6);
    const endPos = computeFlightPosition(
      10,
      20,
      204,
      398,
      computeFlightProgress(FLOAT_FLIGHT_EASE_OUT_MS + 50),
    );
    assert.strictEqual(endPos.x, 204);
    assert.strictEqual(endPos.y, 398);
  });

  it("rebases curve origin without any position jump when target updates mid-flight", function () {
    const startX = 0;
    const startY = 0;
    const oldTargetX = 200;
    const oldTargetY = 100;
    const elapsed = FLOAT_FLIGHT_EASE_OUT_MS * 0.5;
    const e = computeFlightProgress(elapsed);
    const before = computeFlightPosition(
      startX,
      startY,
      oldTargetX,
      oldTargetY,
      e,
    );
    const newTarget = { x: 230, y: 140 };
    const rebased = rebaseFlightOrigin(
      before.x,
      before.y,
      newTarget.x,
      newTarget.y,
      e,
    );
    const after = computeFlightPosition(
      rebased.startX,
      rebased.startY,
      newTarget.x,
      newTarget.y,
      e,
    );
    assert.closeTo(after.x, before.x, 1e-9);
    assert.closeTo(after.y, before.y, 1e-9);
    // Still reaches the NEW target exactly at flight end.
    const atEnd = computeFlightPosition(
      rebased.startX,
      rebased.startY,
      newTarget.x,
      newTarget.y,
      computeFlightProgress(FLOAT_FLIGHT_EASE_OUT_MS),
    );
    assert.strictEqual(atEnd.x, newTarget.x);
    assert.strictEqual(atEnd.y, newTarget.y);
  });

  it("starts ease-out fade-out near home and reaches opacity 0 exactly on arrival", function () {
    const fadeStartMs =
      FLOAT_FLIGHT_EASE_OUT_MS * FLOAT_FLIGHT_FADE_START_RATIO;
    // Opaque until fade start point.
    assert.strictEqual(computeFlightOpacity(0), 1);
    assert.strictEqual(computeFlightOpacity(fadeStartMs), 1);
    // Position at fade start is already >85% of the way ("near home").
    const posAtFadeStart = computeFlightProgress(fadeStartMs);
    assert.isAbove(posAtFadeStart, 0.85);
    // Fades monotonically down to 0 at arrival.
    let prev = 1;
    for (let t = fadeStartMs + 2; t <= FLOAT_FLIGHT_EASE_OUT_MS; t += 4) {
      const op = computeFlightOpacity(t);
      assert.isBelow(op, prev);
      assert.isAtLeast(op, 0);
      prev = op;
    }
    assert.strictEqual(computeFlightOpacity(FLOAT_FLIGHT_EASE_OUT_MS), 0);
    assert.strictEqual(computeFlightOpacity(FLOAT_FLIGHT_EASE_OUT_MS + 20), 0);
  });

  it("preserves grab point and computes flip delta with 2px tolerance", function () {
    const pose = computeFloatCardPose(400, 300, 80, 20, 1, 12, -8);
    assert.strictEqual(pose.x + 80, 400 + FLOAT_PULL_ASIDE_PX);
    assert.strictEqual(pose.y + 20, 300 + FLOAT_LIFT_Y_PX);
    assert.strictEqual(HANDOFF_FLIP_TOLERANCE_PX, 2);
    assert.deepEqual(
      computeFlipDelta({ left: 4, top: 369 }, { left: 4, top: 369 }),
      {
        dx: 0,
        dy: 0,
      },
    );
  });

  it("centers landing rect, caps stack at three and offsets stack layers tightly", function () {
    assert.deepEqual(computeFloatLandingRect(242.5, 4, 288, 55), {
      left: 4,
      top: 215,
      width: 288,
      height: 55,
    });
    assert.strictEqual(computeStackCardCount(0), 0);
    assert.strictEqual(computeStackCardCount(2), 2);
    assert.strictEqual(computeStackCardCount(8), MAX_STACK_CARDS);
    const base = computeFloatCardPose(200, 100, 100, 18, 1, 12, -8);
    assert.closeTo(
      computeStackedCardPose(base, 1).x - base.x,
      STACK_OFFSET_X_PX,
      1e-6,
    );
    assert.isBelow(STACK_OFFSET_X_PX, 5);
    assert.isBelow(STACK_OFFSET_Y_PX, 8);
    assert.strictEqual(computeReturnSlotTargetHeight(47), 47);
  });

  it("scales only color alpha channels and never shadow geometry", function () {
    assert.strictEqual(
      scaleCssColorAlpha("rgb(255, 255, 255)", 0),
      "rgba(255, 255, 255, 0)",
    );
    assert.strictEqual(
      scaleCssColorAlpha("rgba(0, 0, 0, 0.24)", 0.5),
      "rgba(0, 0, 0, 0.12)",
    );
    assert.strictEqual(
      scaleCssColorAlpha("#F2F2F2", 0),
      "rgba(242, 242, 242, 0)",
    );
    const shadow =
      "rgba(0, 0, 0, 0.24) 0px 14px 32px 0px, rgba(0, 0, 0, 0.12) 0px 2px 8px 0px";
    const s0 = scaleBoxShadowAlpha(shadow, 0);
    assert.notInclude(s0, "0.24");
    assert.notInclude(s0, "0.12");
    assert.include(s0, "0px 14px 32px 0px");
    assert.include(s0, "0px 2px 8px 0px");
    const sHalf = scaleBoxShadowAlpha(shadow, 0.5);
    assert.include(sHalf, "0.12");
    assert.include(sHalf, "0.06");
    assert.include(sHalf, "0px 14px 32px 0px");

    const surface = {
      backgroundColor: "rgb(255, 255, 255)",
      boxShadow: shadow,
      outlineColor: "rgba(0, 0, 0, 0.08)",
    };
    const full = computeSurfacePaintAtAlpha(surface, 1);
    assert.deepEqual(full, surface);
    const zero = computeSurfacePaintAtAlpha(surface, 0);
    assert.strictEqual(zero.backgroundColor, "rgba(255, 255, 255, 0)");
    assert.strictEqual(zero.outlineColor, "rgba(0, 0, 0, 0)");
  });

  it("keeps identical source background solid and fades shadow only", function () {
    // Active white row in light mode vs white float card: same opaque color.
    assert.isTrue(
      shouldKeepCardBackgroundSolid("rgb(255, 255, 255)", "#ffffff"),
    );
    // Active #626262 row in dark mode vs #626262 float card.
    assert.isTrue(
      shouldKeepCardBackgroundSolid("rgb(98, 98, 98)", "#626262"),
    );
    // Transparent (inactive) row background still needs background fade.
    assert.isFalse(
      shouldKeepCardBackgroundSolid("rgba(0, 0, 0, 0)", "rgb(255, 255, 255)"),
    );
    assert.isFalse(
      shouldKeepCardBackgroundSolid("transparent", "rgb(255, 255, 255)"),
    );
    // Different opaque colors (colored category header vs default card).
    assert.isFalse(
      shouldKeepCardBackgroundSolid("rgb(242, 242, 242)", "rgb(255, 255, 255)"),
    );

    const surface = {
      backgroundColor: "rgb(255, 255, 255)",
      boxShadow:
        "rgba(0, 0, 0, 0.24) 0px 14px 32px 0px, rgba(0, 0, 0, 0.12) 0px 2px 8px 0px",
      outlineColor: "rgba(0, 0, 0, 0.08)",
    };
    const p0 = computeSurfacePaintAtAlpha(surface, 0, true);
    assert.strictEqual(p0.backgroundColor, "rgb(255, 255, 255)");
    assert.notInclude(p0.boxShadow, "0.24");
    assert.include(p0.boxShadow, "0px 14px 32px 0px");
    const pHalf = computeSurfacePaintAtAlpha(surface, 0.5, true);
    assert.strictEqual(pHalf.backgroundColor, "rgb(255, 255, 255)");
    assert.include(pHalf.boxShadow, "0.12");
  });

  it("uses default/#626262 for active tabs and #F2F2F2/#303030 for plain tabs", function () {
    // Highlighted active tab -> no inline override (default CSS bg).
    assert.isNull(computeItemCardBackgroundOverride(true, false));
    assert.isNull(computeItemCardBackgroundOverride(true, true));
    // Non-highlighted tab -> #F2F2F2 light / #303030 dark.
    assert.strictEqual(computeItemCardBackgroundOverride(false, false), "#F2F2F2");
    assert.strictEqual(computeItemCardBackgroundOverride(false, true), "#303030");

    // Dark active card #626262 matches source active row #626262 -> solid bg.
    assert.isTrue(
      shouldKeepCardBackgroundSolid("rgb(98, 98, 98)", "#626262"),
    );

    const css = getStyles();
    assert.include(
      css,
      "background-color: var(--vt-float-card-bg, var(--material-background, #fff));",
    );
    assert.include(
      css,
      "background-color: var(--vt-float-card-bg, #626262);",
    );
  });

  it("keeps reader-loaded green bar on float card", function () {
    const css = getStyles();
    assert.include(
      css,
      ".vt-drag-float-card.reader-loaded .vertical-tabs-item-reader-loaded-indicator {\n      opacity: 1;",
    );
    const indStart = css.indexOf(
      ".vt-drag-float-card .vertical-tabs-item-reader-loaded-indicator {",
    );
    assert.isAbove(indStart, -1);
    const indBlock = css.slice(indStart, css.indexOf("}", indStart));
    assert.include(indBlock, "background: #2e8b52");
    assert.include(indBlock, "transition: none");
  });

  it("summarizes interval distributions and >30ms throttling ratios", function () {
    const s = summarizeIntervals([16, 16, 17, 31, 45, 120, 15, 16, 18, 19]);
    assert.strictEqual(s.count, 10);
    assert.strictEqual(s.over30MsCount, 3);
    assert.closeTo(s.over30MsRatio, 0.3, 1e-6);
    assert.strictEqual(s.maxMs, 120);
  });
});
