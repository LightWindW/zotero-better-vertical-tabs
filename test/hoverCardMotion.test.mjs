import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const exports = {};
vm.runInNewContext(
  ts.transpileModule(
    readFileSync("src/modules/ui/hoverCardMotion.ts", "utf8"),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    },
  ).outputText,
  { exports },
);

const { resolveCardMotionPlan, buildCardSizeTransition } = exports;
const BASE =
  "opacity 0.12s ease-out, left 0.15s ease-out, top 0.15s ease-out, width 0.2s ease-out, height 0.2s ease-out";

function transitionProps(transition) {
  return transition.split(",").map((part) => part.trim().split(/\s+/)[0]);
}

test("same height and width → position-only transition (height never animates)", () => {
  const plan = resolveCardMotionPlan(
    { width: 320, height: 180 },
    { width: 320, height: 180 },
    BASE,
  );
  assert.equal(plan.animateHeight, false);
  assert.equal(plan.animateWidth, false);
  assert.deepEqual(transitionProps(plan.transition), [
    "opacity",
    "left",
    "top",
  ]);
  assert.ok(!transitionProps(plan.transition).includes("height"));
});

test("≤1px rounding difference is treated as unchanged height", () => {
  const plan = resolveCardMotionPlan(
    { width: 320, height: 180.4 },
    { width: 320, height: 180 },
    BASE,
  );
  assert.equal(plan.animateHeight, false);
  assert.ok(!transitionProps(plan.transition).includes("height"));
});

test("same height, different width → width morphs but height stays locked", () => {
  const plan = resolveCardMotionPlan(
    { width: 220, height: 140 },
    { width: 320, height: 140 },
    BASE,
  );
  assert.equal(plan.animateHeight, false);
  assert.equal(plan.animateWidth, true);
  assert.ok(transitionProps(plan.transition).includes("width"));
  assert.ok(!transitionProps(plan.transition).includes("height"));
});

test("different height → full transition including height morph", () => {
  const plan = resolveCardMotionPlan(
    { width: 320, height: 120 },
    { width: 320, height: 300 },
    BASE,
  );
  assert.equal(plan.animateHeight, true);
  assert.ok(transitionProps(plan.transition).includes("height"));
});

test("cubic-bezier commas are not split as list separators; all: shorthand handled", () => {
  const custom =
    "opacity 0.12s cubic-bezier(0.2, 0.8, 0.2, 1), height 0.2s cubic-bezier(0.2, 0.8, 0.2, 1), all 0.2s ease-out";
  const filtered = buildCardSizeTransition(custom, {
    includeWidth: false,
    includeHeight: false,
  });
  const props = transitionProps(filtered);
  assert.ok(!props.includes("height"));
  assert.ok(props.includes("left"));
  assert.ok(props.includes("top"));
});

test("never returns an empty transition list", () => {
  const onlyHeight = buildCardSizeTransition("height 0.2s ease-out", {
    includeWidth: false,
    includeHeight: false,
  });
  assert.ok(onlyHeight.length > 0);
  assert.ok(transitionProps(onlyHeight).includes("left"));
});
