import { assert } from "chai";
import {
  createInitialItemPaneAutoCollapseState,
  ITEM_PANE_RESTORE_HYSTERESIS,
  SIDENAV_COLLAPSE_VISIBLE_WIDTH,
  SIDENAV_REARM_MARGIN,
  SIDENAV_WIDTH_FALLBACK,
  resolveItemPaneAutoCollapse,
  type ItemPaneAutoCollapseInput,
  type ItemPaneAutoCollapseState,
} from "../src/modules/sidebar/itemPaneCollapse";

const VIEWPORT_RIGHT = 1600;
/** VT width where sidenav.right would equal VIEWPORT_RIGHT in overflow. */
const EDGE_CROSSING_VT = 500;

/** Simulate sidenav geometry in the overflow regime: shifts 1:1 with VT. */
function geometryForVt(
  vtWidth: number,
  edgeCrossingVt = EDGE_CROSSING_VT,
): Pick<
  ItemPaneAutoCollapseInput,
  "sidenavLeft" | "sidenavRight" | "sidenavWidth"
> {
  const sidenavRight = VIEWPORT_RIGHT + (vtWidth - edgeCrossingVt);
  return {
    sidenavLeft: sidenavRight - SIDENAV_WIDTH_FALLBACK,
    sidenavRight,
    sidenavWidth: SIDENAV_WIDTH_FALLBACK,
  };
}

function input(
  overrides: Partial<ItemPaneAutoCollapseInput> = {},
): ItemPaneAutoCollapseInput {
  const vtWidth = overrides.vtWidth ?? 300;
  return {
    vtWidth,
    paneFound: true,
    paneCollapsed: false,
    ...geometryForVt(vtWidth),
    viewportRight: VIEWPORT_RIGHT,
    stacked: false,
    ...overrides,
  };
}

/** Simulate the DOM reflecting a collapse/expand action after it fires. */
function applyActionToInput(
  current: ItemPaneAutoCollapseInput,
  action: "none" | "collapse" | "expand",
): ItemPaneAutoCollapseInput {
  if (action === "collapse") {
    return { ...current, paneCollapsed: true };
  }
  if (action === "expand") {
    // Re-opened pane sits flush at the right edge of the (now non-overflowing)
    // container, comfortably inside the viewport at the restored VT width.
    return {
      ...current,
      paneCollapsed: false,
      ...geometryForVt(current.vtWidth),
    };
  }
  return current;
}

function step(
  state: ItemPaneAutoCollapseState,
  currentInput: ItemPaneAutoCollapseInput,
) {
  const res = resolveItemPaneAutoCollapse(state, currentInput);
  return {
    state: res.state,
    action: res.action,
    nextInput: applyActionToInput(currentInput, res.action),
  };
}

describe("item-pane auto-collapse and undo", function () {
  it("does NOT collapse at min width or partial clipping, only once sidenav icons are pushed out", function () {
    let state = createInitialItemPaneAutoCollapseState(300);
    let current = input({ vtWidth: 300 });

    // Pane reaches min-width / sidenav touches window edge -> still open.
    let r = step(state, input({ vtWidth: 500 }));
    assert.equal(r.action, "none");
    state = r.state;
    current = r.nextInput;

    // Sidenav partially pushed out: 22px visible (> 8px threshold) -> stay open.
    r = step(state, input({ vtWidth: 515 }));
    assert.equal(r.action, "none");
    state = r.state;
    current = r.nextInput;

    // 12px of sidenav left visible: buttons may be clipped, still above threshold.
    r = step(state, input({ vtWidth: 525 }));
    assert.equal(r.action, "none");
    state = r.state;
    current = r.nextInput;

    // Only <= 8px of sidenav remains (icons completely off-screen) -> collapse.
    const collapseVt =
      EDGE_CROSSING_VT +
      (SIDENAV_WIDTH_FALLBACK - SIDENAV_COLLAPSE_VISIBLE_WIDTH) +
      1; // 530
    r = step(state, input({ vtWidth: collapseVt }));
    assert.equal(r.action, "collapse");
    assert.isTrue(r.state.autoCollapsed);
    const expectedRestoreBelow =
      EDGE_CROSSING_VT - ITEM_PANE_RESTORE_HYSTERESIS; // 480
    assert.closeTo(r.state.restoreBelowVtWidth!, expectedRestoreBelow, 0.001);
    state = r.state;
    current = r.nextInput;
    assert.isTrue(current.paneCollapsed);

    // Shrink VT slightly -> still collapsed.
    r = step(state, { ...current, vtWidth: expectedRestoreBelow + 1 });
    assert.equal(r.action, "none");
    assert.isTrue(r.state.autoCollapsed);
    state = r.state;

    // Shrink below restore baseline -> expand again (undo).
    r = step(state, { ...current, vtWidth: expectedRestoreBelow });
    assert.equal(r.action, "expand");
    assert.isFalse(r.state.autoCollapsed);
    assert.isNull(r.state.restoreBelowVtWidth);
    state = r.state;
    current = r.nextInput;
    assert.isFalse(current.paneCollapsed);

    // Stationary frame right after restore -> no re-collapse loop.
    r = step(state, current);
    assert.equal(r.action, "none");
    assert.isFalse(r.state.autoCollapsed);
  });

  it("never auto-collapses when sidenav is still visible, even if VT grows further while pane width is clamped", function () {
    let state = createInitialItemPaneAutoCollapseState(480);
    // Sidenav pushed out by 15px -> 22px visible, stays open as VT moves slightly.
    let r = step(state, input({ vtWidth: 515 }));
    assert.equal(r.action, "none");
    state = r.state;
    r = step(state, input({ ...geometryForVt(518), vtWidth: 518 }));
    assert.equal(r.action, "none");
    assert.isFalse(r.state.autoCollapsed);
  });

  it("respects a manually collapsed item-pane and never reopens it", function () {
    const state = createInitialItemPaneAutoCollapseState(700);
    const manual = input({
      vtWidth: 700,
      paneCollapsed: true,
      ...geometryForVt(700),
    });
    let r = step(state, manual);
    assert.equal(r.action, "none");
    assert.isFalse(r.state.autoCollapsed);
    // Shrink VT all the way back -> must NOT auto-expand a manual collapse.
    r = step(r.state, { ...manual, vtWidth: 200 });
    assert.equal(r.action, "none");
    assert.isFalse(r.state.autoCollapsed);
  });

  it("backs off when the user manually re-expands an auto-collapsed pane while still squeezed, then re-arms later", function () {
    let state = createInitialItemPaneAutoCollapseState(480);
    // Collapse at squeezed point.
    let r = step(state, input({ vtWidth: 530 }));
    assert.equal(r.action, "collapse");
    state = r.state;

    // User clicks native toggle -> pane open again at the same squeezed width.
    r = step(state, input({ ...geometryForVt(530), vtWidth: 530 }));
    assert.equal(r.action, "none");
    assert.isFalse(r.state.autoCollapsed);
    assert.isTrue(r.state.manualOverride);
    state = r.state;

    // Next frame still squeezed and open -> must NOT immediately re-collapse.
    r = step(state, input({ ...geometryForVt(531), vtWidth: 531 }));
    assert.equal(r.action, "none");
    assert.isTrue(r.state.manualOverride);
    state = r.state;

    // User shrinks VT so toolbar comes back well inside viewport -> re-arm.
    const rearmVt =
      530 - (SIDENAV_COLLAPSE_VISIBLE_WIDTH + SIDENAV_REARM_MARGIN + 20);
    r = step(state, input({ ...geometryForVt(rearmVt), vtWidth: rearmVt }));
    assert.equal(r.action, "none");
    assert.isFalse(r.state.manualOverride);
    state = r.state;

    // Pushing VT right again into full squeeze now auto-collapses normally.
    r = step(state, input({ ...geometryForVt(531), vtWidth: 531 }));
    assert.equal(r.action, "collapse");
  });

  it("handles a fast drag jump straight past the toolbar into off-screen in one step and restores at the estimated crossing", function () {
    let state = createInitialItemPaneAutoCollapseState(300);
    // First frame: toolbar fully visible.
    let r = step(state, input({ vtWidth: 300 }));
    state = r.state;
    // Second frame: user jumped VT straight to 900 -> sidenav far off-screen.
    r = step(state, input({ ...geometryForVt(900), vtWidth: 900 }));
    assert.equal(r.action, "collapse");
    state = r.state;

    // Expected restore baseline is based on edge crossing (500 - 20 = 480),
    // NOT on the overshot VT width (900 - 20 = 880).
    assert.closeTo(
      state.restoreBelowVtWidth!,
      EDGE_CROSSING_VT - ITEM_PANE_RESTORE_HYSTERESIS,
      0.001,
    );
    r = step(
      state,
      input({
        vtWidth: 600,
        paneCollapsed: true,
        ...geometryForVt(600),
      }),
    );
    assert.equal(r.action, "none");
    state = r.state;
    r = step(
      state,
      input({
        vtWidth: EDGE_CROSSING_VT - ITEM_PANE_RESTORE_HYSTERESIS,
        paneCollapsed: true,
      }),
    );
    assert.equal(r.action, "expand");
  });

  it("leaves stacked layouts and missing panes untouched", function () {
    const state: ItemPaneAutoCollapseState = {
      ...createInitialItemPaneAutoCollapseState(500),
      autoCollapsed: true,
      restoreBelowVtWidth: 480,
    };
    // Narrow VT in stacked mode -> no DOM action now.
    const r1 = step(
      state,
      input({ vtWidth: 200, stacked: true, paneCollapsed: true }),
    );
    assert.equal(r1.action, "none");
    assert.isTrue(r1.state.autoCollapsed);
    // Back to horizontal standard mode -> narrow VT restores the pane.
    const r2 = step(
      r1.state,
      input({ vtWidth: 200, stacked: false, paneCollapsed: true }),
    );
    assert.equal(r2.action, "expand");

    // Missing pane (e.g. reader tab) -> never acts.
    const r3 = step(
      state,
      input({ paneFound: false, paneCollapsed: false, vtWidth: 200 }),
    );
    assert.equal(r3.action, "none");
  });
});
