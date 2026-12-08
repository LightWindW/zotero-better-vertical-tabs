import { assert } from "chai";
import {
  shouldAnimateSidebarTransition,
  type SidebarAnimationContext,
} from "../src/modules/sidebar/animationPolicy";

// Regression tests for "Apply embedded expand/collapse animations".
//
// The preference used to gate only embedded automatic expansion
// (`!embeddedAutoExpansion || prefEnabled`), so disabling it still animated
// hover expansion in normal floating mode, the manual/pin expand path and the
// minimal-strip (compact strip) expand/collapse. The preference must be the
// single gate for every sidebar expand/collapse transition.

function context(
  overrides: Partial<SidebarAnimationContext>,
): SidebarAnimationContext {
  return {
    prefEnabled: true,
    embeddedAutoExpansion: false,
    autoExpand: true,
    compactStrip: false,
    ...overrides,
  };
}

function modeMatrix(): Array<Partial<SidebarAnimationContext>> {
  return [
    // Embedded automatic expansion.
    { embeddedAutoExpansion: true, autoExpand: true, compactStrip: false },
    // Normal automatic (hover) expansion.
    { embeddedAutoExpansion: false, autoExpand: true, compactStrip: false },
    // Manual mode: the panel is opened with the pin button.
    { embeddedAutoExpansion: false, autoExpand: false, compactStrip: false },
    // Minimal/compact strip mode: pin opens the panel from the 20px strip.
    { embeddedAutoExpansion: false, autoExpand: false, compactStrip: true },
  ];
}

describe("sidebar expand/collapse animation gating", function () {
  it("animates when the preference is enabled", function () {
    assert.isTrue(
      shouldAnimateSidebarTransition(context({ prefEnabled: true })),
    );
  });

  it("does not animate when the preference is disabled", function () {
    assert.isFalse(
      shouldAnimateSidebarTransition(context({ prefEnabled: false })),
    );
  });

  it("ignores the expand mode when the preference is disabled", function () {
    for (const mode of modeMatrix()) {
      assert.isFalse(
        shouldAnimateSidebarTransition(
          context({ prefEnabled: false, ...mode }),
        ),
        JSON.stringify(mode),
      );
    }
  });

  it("keeps animations for every expand mode when enabled", function () {
    for (const mode of modeMatrix()) {
      assert.isTrue(
        shouldAnimateSidebarTransition(context({ prefEnabled: true, ...mode })),
        JSON.stringify(mode),
      );
    }
  });
});
