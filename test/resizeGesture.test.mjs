import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

const exports = {};
vm.runInNewContext(
  ts.transpileModule(
    readFileSync("src/modules/sidebar/resizeGesture.ts", "utf8"),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    },
  ).outputText,
  { exports },
);

const expectAction = (actual, expected) =>
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);

test("resize gesture clamps at minimum before crossing the close threshold", () => {
  const resolve = exports.resolveResizeGesture;
  expectAction(resolve("open", 159, 160, 800, 35), {
    type: "hold",
    phase: "open",
    width: 160,
  });
  expectAction(resolve("open", 80, 160, 800, 35), {
    type: "hold",
    phase: "open",
    width: 160,
  });
  expectAction(resolve("open", 79, 160, 800, 35), {
    type: "collapse",
    phase: "closed",
    width: 160,
  });
});

test("closed gesture reverses to open at minimum and keeps following width", () => {
  const resolve = exports.resolveResizeGesture;
  expectAction(resolve("closed", 159, 160, 800, 35), {
    type: "hold",
    phase: "closed",
    width: 35,
  });
  expectAction(resolve("closed", 160, 160, 800, 35), {
    type: "expand",
    phase: "open",
    width: 160,
  });
  expectAction(resolve("open", 240, 160, 800, 35), {
    type: "resize",
    phase: "open",
    width: 240,
  });
});

test("collapsed-edge drag pins only after moving beyond half the minimum width", () => {
  const resolve = exports.resolveCollapsedPinGesture;
  expectAction(resolve(80, 160, 800, 35), {
    type: "hold",
    phase: "closed",
    width: 35,
  });
  expectAction(resolve(81, 160, 800, 35), {
    type: "expand",
    phase: "open",
    width: 161,
  });
  expectAction(resolve(120, 160, 800, 35), {
    type: "expand",
    phase: "open",
    width: 200,
  });
});
