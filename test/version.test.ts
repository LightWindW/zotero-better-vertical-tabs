import { assert } from "chai";
import {
  compareVersion,
  compareVersionDesc,
  normalizeVersion,
} from "../src/modules/utils/version";

// The version helpers must keep the exact fallback semantics of the code they
// replaced: an invalid version never throws, comparisons fall back to lexical
// ordering, and GitHub tag prefixes are stripped.

function parse(version: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`bad version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function installZoteroStub(): void {
  (globalThis as any).Zotero = {
    Utilities: {
      semverCompare: (a: string, b: string) => {
        const left = parse(a);
        const right = parse(b);
        for (let i = 0; i < 3; i++) {
          if (left[i] !== right[i]) return left[i] - right[i];
        }
        return 0;
      },
    },
  };
}

describe("version helpers", function () {
  before(function () {
    installZoteroStub();
  });

  after(function () {
    delete (globalThis as any).Zotero;
  });

  it("normalizes GitHub tag prefixes", function () {
    assert.equal(normalizeVersion(" v1.2.70 "), "1.2.70");
    assert.equal(normalizeVersion("V2.0.0"), "2.0.0");
    assert.equal(normalizeVersion("1.2.3"), "1.2.3");
  });

  it("compares valid versions", function () {
    assert.isAbove(compareVersion("1.2.10", "1.2.9") as number, 0);
    assert.isBelow(compareVersion("1.2.9", "1.2.10") as number, 0);
    assert.equal(compareVersion("1.2.70", "1.2.70"), 0);
  });

  it("returns null instead of throwing for invalid versions", function () {
    assert.isNull(compareVersion("not-a-version", "1.2.70"));
    assert.isNull(compareVersion("1.2.70", "not-a-version"));
  });

  it("sorts descending with a lexical fallback for invalid versions", function () {
    const versions = ["1.2.9", "1.2.10", "1.2.0"];
    assert.deepEqual(versions.slice().sort(compareVersionDesc), [
      "1.2.10",
      "1.2.9",
      "1.2.0",
    ]);
    // Invalid versions must fall back to a lexical comparison, never throw.
    assert.isNumber(compareVersionDesc("junk", "1.2.9"));
    assert.isNumber(compareVersionDesc("1.2.9", "junk"));
  });
});
