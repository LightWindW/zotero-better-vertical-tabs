import { assert } from "chai";
import {
  FLOAT_CARD_SCALE,
  FLOAT_LIFT_Y_PX,
  FLOAT_PULL_ASIDE_PX,
  MAX_STACK_CARDS,
  STACK_OFFSET_X_PX,
  STACK_OFFSET_Y_PX,
  computeFloatCardPose,
  computeFloatLandingRect,
  computeLayerMotion,
  computeLerpAlpha,
  computeStackCardCount,
  computeStackedCardPose,
  computeFlipDelta,
  computeEntranceTau,
  computeSurfaceFadeTiming,
  FLOAT_SPRING_EASING,
  FLOAT_FLIGHT_MS,
  SURFACE_FADE_START_RATIO,
  computeReturnSlotTargetHeight,
} from "../src/modules/drag/floatDragCard";

describe("floatDragCard geometry", function () {
  it("shrinks to 90% and pulls aside without hiding the landing slot", function () {
    const pose = computeFloatCardPose(200, 100, 100, 18);
    assert.closeTo(
      pose.x,
      200 - 100 * FLOAT_CARD_SCALE + FLOAT_PULL_ASIDE_PX,
      1e-6,
    );
    assert.closeTo(pose.y, 100 - 18 * FLOAT_CARD_SCALE + FLOAT_LIFT_Y_PX, 1e-6);
    assert.strictEqual(pose.scale, 0.9);
    assert.include(pose.transform, "scale(0.9)");
  });

  it("preserves proportional grab point when the card is scaled", function () {
    const width = 240;
    const height = 55;
    const grabX = 80;
    const grabY = 20;
    const pose = computeFloatCardPose(400, 300, grabX, grabY, 0.9);
    // Visual grab point on the rendered card (transform-origin: 0 0):
    const renderedGrabX = pose.x + grabX * FLOAT_CARD_SCALE;
    const renderedGrabY = pose.y + grabY * FLOAT_CARD_SCALE;
    assert.closeTo(renderedGrabX, 400 + FLOAT_PULL_ASIDE_PX, 1e-6);
    assert.closeTo(renderedGrabY, 300 + FLOAT_LIFT_Y_PX, 1e-6);
    void width;
    void height;
  });

  it("centers the landing rect vertically on the insertion line", function () {
    const rect = computeFloatLandingRect(242.5, 4, 288, 55);
    assert.deepEqual(rect, { left: 4, top: 215, width: 288, height: 55 });
  });

  it("caps the floating stack at three cards by dragged count", function () {
    assert.strictEqual(computeStackCardCount(0), 0);
    assert.strictEqual(computeStackCardCount(1), 1);
    assert.strictEqual(computeStackCardCount(2), 2);
    assert.strictEqual(computeStackCardCount(3), MAX_STACK_CARDS);
    assert.strictEqual(computeStackCardCount(8), MAX_STACK_CARDS);
  });

  it("offsets deeper stack layers below-right while keeping 90% scale", function () {
    const base = computeFloatCardPose(200, 100, 100, 18);
    const layer0 = computeStackedCardPose(base, 0);
    const layer1 = computeStackedCardPose(base, 1);
    const layer2 = computeStackedCardPose(base, 2);
    assert.deepEqual(layer0, base);
    assert.closeTo(layer1.x - base.x, STACK_OFFSET_X_PX, 1e-6);
    assert.closeTo(layer1.y - base.y, STACK_OFFSET_Y_PX, 1e-6);
    assert.closeTo(layer2.x - base.x, 2 * STACK_OFFSET_X_PX, 1e-6);
    assert.closeTo(layer2.y - base.y, 2 * STACK_OFFSET_Y_PX, 1e-6);
    assert.strictEqual(layer2.scale, FLOAT_CARD_SCALE);
    assert.include(layer1.transform, "scale(0.9)");
  });

  it("keeps per-layer follow time constants small and progressively larger", function () {
    const m0 = computeLayerMotion(0);
    const m1 = computeLayerMotion(1);
    const m2 = computeLayerMotion(2);
    assert.isBelow(m0.followTauMs, 15);
    assert.isAbove(m1.followTauMs, m0.followTauMs);
    assert.isAbove(m2.followTauMs, m1.followTauMs);
    assert.isBelow(m2.followTauMs, 40);
    assert.isBelow(m2.flightDelayMs, m1.flightDelayMs + 20);
  });

  it("computes frame-rate-independent smoothing alpha without dead time", function () {
    assert.strictEqual(computeLerpAlpha(0, 20), 0);
    assert.strictEqual(computeLerpAlpha(16, 0), 1);
    assert.closeTo(computeLerpAlpha(20, 20), 1 - Math.exp(-1), 1e-9);
    // Two 16ms steps cover almost the same ground as one 32ms step (no delay hold).
    const one = computeLerpAlpha(32, 20);
    const a1 = computeLerpAlpha(16, 20);
    const two = 1 - (1 - a1) * (1 - a1);
    assert.closeTo(two, one, 1e-9);
  });

  it("computes zero FLIP correction when card lands on exact natural rect", function () {
    const delta = computeFlipDelta(
      { left: 4, top: 369 },
      { left: 4, top: 369 },
    );
    assert.deepEqual(delta, { dx: 0, dy: 0 });
  });

  it("computes positive FLIP offset when previous card pose is above/left", function () {
    const delta = computeFlipDelta(
      { left: 3.5, top: 363.2 },
      { left: 4, top: 369 },
    );
    assert.deepEqual(delta, { dx: -0.5, dy: -5.8 });
  });

  it("keeps stacked card peek offsets small and tight", function () {
    assert.isBelow(STACK_OFFSET_X_PX, 5);
    assert.isBelow(STACK_OFFSET_Y_PX, 8);
  });

  it("ramps entrance follow time constant from soft lift to tight tracking", function () {
    const tau0 = computeEntranceTau(0);
    const tau120 = computeEntranceTau(120);
    const tau500 = computeEntranceTau(500);
    assert.closeTo(tau0, 42, 1e-6);
    assert.isBelow(tau120, tau0);
    assert.isBelow(tau500, tau120);
    assert.isAbove(tau500, 8);
    assert.strictEqual(computeEntranceTau(-10), tau0);
  });

  it("starts card surface/shadow fade-out at half the flight time", function () {
    assert.strictEqual(SURFACE_FADE_START_RATIO, 0.5);
    const t0 = computeSurfaceFadeTiming(FLOAT_FLIGHT_MS, 0);
    assert.strictEqual(t0.delayMs, FLOAT_FLIGHT_MS / 2);
    assert.strictEqual(t0.durationMs, FLOAT_FLIGHT_MS / 2);
    assert.strictEqual(t0.delayMs + t0.durationMs, FLOAT_FLIGHT_MS);
    // Layer stagger shifts the start but finishes alongside that layer's flight.
    const t1 = computeSurfaceFadeTiming(FLOAT_FLIGHT_MS, 10);
    assert.strictEqual(t1.delayMs, FLOAT_FLIGHT_MS / 2 + 10);
    assert.strictEqual(t1.delayMs + t1.durationMs, FLOAT_FLIGHT_MS + 10);
  });

  it("uses a spring curve with gentle overshoot that settles to 1", function () {
    assert.include(FLOAT_SPRING_EASING, "linear(");
    const nums = (FLOAT_SPRING_EASING.match(/-?\d+(\.\d+)?/g) || []).map(
      Number,
    );
    assert.strictEqual(nums[0], 0);
    assert.strictEqual(nums[nums.length - 1], 1);
    const peak = Math.max(...nums);
    assert.isAbove(peak, 1);
    assert.isBelow(peak, 1.15);
  });

  it("pulls the card right of the pointer grab point for hand-following", function () {
    assert.strictEqual(FLOAT_PULL_ASIDE_PX, 12);
    const pose = computeFloatCardPose(150, 200, 40, 20);
    assert.strictEqual(pose.x, 150 - 40 * FLOAT_CARD_SCALE + 12);
  });

  it("computes non-negative return placeholder height from source height", function () {
    assert.strictEqual(computeReturnSlotTargetHeight(47), 47);
    assert.strictEqual(computeReturnSlotTargetHeight(0), 0);
    assert.strictEqual(computeReturnSlotTargetHeight(-5), 0);
  });
});
