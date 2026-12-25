import { assert } from "chai";
import {
  computeRippleOffsets,
  RIPPLE_AMPLITUDE_PX,
  RIPPLE_DECAY,
  RIPPLE_STAGGER_MS,
} from "../src/modules/drag/dragRipple";

function fakeRows(n: number): HTMLElement[] {
  return Array.from({ length: n }, () => ({}) as HTMLElement);
}

describe("drag ripple offsets", function () {
  it("leans away from the line on both sides with A * 0.7^n and 24ms * n", function () {
    const rows = fakeRows(5);
    const offsets = computeRippleOffsets(rows, 2);
    assert.deepEqual(
      offsets.map((o) => [o.y, o.delayMs]),
      [
        [-RIPPLE_AMPLITUDE_PX * RIPPLE_DECAY, RIPPLE_STAGGER_MS], // -5.6, 24
        [-RIPPLE_AMPLITUDE_PX, 0], // -8, 0
        [RIPPLE_AMPLITUDE_PX, 0], // +8, 0
        [RIPPLE_AMPLITUDE_PX * RIPPLE_DECAY, RIPPLE_STAGGER_MS], // +5.6, 24
        [3.92, 2 * RIPPLE_STAGGER_MS], // +3.92, 48
      ],
    );
  });

  it("moves all rows downward when the gap is before the first row", function () {
    const rows = fakeRows(3);
    const offsets = computeRippleOffsets(rows, 0);
    assert.deepEqual(
      offsets.map((o) => [o.y, o.delayMs]),
      [
        [RIPPLE_AMPLITUDE_PX, 0],
        [RIPPLE_AMPLITUDE_PX * RIPPLE_DECAY, RIPPLE_STAGGER_MS],
        [3.92, 2 * RIPPLE_STAGGER_MS],
      ],
    );
  });

  it("moves all rows upward when the gap is after the last row", function () {
    const rows = fakeRows(3);
    const offsets = computeRippleOffsets(rows, 3);
    assert.deepEqual(
      offsets.map((o) => [o.y, o.delayMs]),
      [
        [-3.92, 2 * RIPPLE_STAGGER_MS],
        [-RIPPLE_AMPLITUDE_PX * RIPPLE_DECAY, RIPPLE_STAGGER_MS],
        [-RIPPLE_AMPLITUDE_PX, 0],
      ],
    );
  });

  it("clamps out-of-range gap indices and supports custom amplitude", function () {
    const rows = fakeRows(2);
    assert.deepEqual(
      computeRippleOffsets(rows, -5, 10).map((o) => o.y),
      [10, 7],
    );
    assert.deepEqual(
      computeRippleOffsets(rows, 99, 10).map((o) => o.y),
      [-7, -10],
    );
  });
});
