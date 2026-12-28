/**
 * Auto-collapse Zotero's right item pane (`zotero-item-pane`) only when growing
 * the VT sidebar squeezes its rightmost icon toolbar (`item-pane-sidenav`,
 * 37px wide) out of the visible window edge, and restore it ("undo") when VT
 * shrinks back so the toolbar has room to be fully visible again.
 *
 * Why: reaching `item-pane`'s `min-width` alone must NOT collapse the pane —
 * at that point the right icon strip is still on screen. We measure the live
 * bounding rect of `item-pane-sidenav` against the window's visible right edge
 * and only collapse once its icon buttons have been pushed off-screen.
 *
 * Rules:
 * - Collapse when at most `SIDENAV_COLLAPSE_VISIBLE_WIDTH` px (the left padding
 *   strip before the icon buttons) of the sidenav remains inside the viewport.
 * - Record a geometric restore baseline (`restoreBelowVtWidth`) derived from
 *   how far the sidenav's right edge overshot the viewport at collapse time,
 *   assuming the 1:1 VT-to-sidenav shift in the overflow regime. This keeps
 *   fast cross-screen jumps from restoring too early.
 * - Once auto-collapsed by us, VT must shrink below `restoreBelowVtWidth`
 *   before `collapsed` is cleared.
 * - If the user manually collapses or manually re-expands the pane, we back
 *   off and never fight them (manual override lasts until the toolbar is
 *   back fully inside the viewport or VT shrinks away from the squeezed edge).
 */

export interface ItemPaneAutoCollapseState {
  lastVtWidth: number | null;
  autoCollapsed: boolean;
  restoreBelowVtWidth: number | null;
  manualOverride: boolean;
  manualOverrideVtWidth: number | null;
}

export interface ItemPaneAutoCollapseInput {
  vtWidth: number;
  paneFound: boolean;
  paneCollapsed: boolean;
  /** Left edge of `item-pane-sidenav` (px, viewport coordinates). */
  sidenavLeft: number;
  /** Right edge of `item-pane-sidenav` (px, viewport coordinates). */
  sidenavRight: number;
  /** Width of `item-pane-sidenav` (px; ~37 when horizontal). */
  sidenavWidth: number;
  /** Visible right edge of the window content area. */
  viewportRight: number;
  stacked: boolean;
}

export type ItemPaneAutoCollapseAction = "none" | "collapse" | "expand";

export const SIDENAV_WIDTH_FALLBACK = 37;
/** Only the ~8px left margin strip remains on screen; icons (inset ~8.5px) are off-screen. */
export const SIDENAV_COLLAPSE_VISIBLE_WIDTH = 8;
/** On restore, place the sidenav's right edge this many px inside the viewport edge. */
export const ITEM_PANE_RESTORE_HYSTERESIS = 20;
/** Re-arm after a manual override once the sidenav right edge is at least this far inside. */
export const SIDENAV_REARM_MARGIN = 8;

export function createInitialItemPaneAutoCollapseState(
  vtWidth: number | null = null,
): ItemPaneAutoCollapseState {
  return {
    lastVtWidth: vtWidth,
    autoCollapsed: false,
    restoreBelowVtWidth: null,
    manualOverride: false,
    manualOverrideVtWidth: null,
  };
}

function clearCollapseState(
  state: ItemPaneAutoCollapseState,
): ItemPaneAutoCollapseState {
  return {
    ...state,
    autoCollapsed: false,
    restoreBelowVtWidth: null,
  };
}

export function resolveItemPaneAutoCollapse(
  prev: ItemPaneAutoCollapseState,
  input: ItemPaneAutoCollapseInput,
): {
  state: ItemPaneAutoCollapseState;
  action: ItemPaneAutoCollapseAction;
} {
  const next: ItemPaneAutoCollapseState = {
    ...prev,
    lastVtWidth: input.vtWidth,
  };
  if (input.vtWidth <= 0) {
    return { state: next, action: "none" };
  }
  // Reader tab, hidden view or vertical stacked layout: leave the pane alone,
  // preserving any autoCollapsed state so returning to a narrow VT restores it.
  if (!input.paneFound || input.stacked) {
    return { state: next, action: "none" };
  }

  if (input.paneCollapsed) {
    if (!prev.autoCollapsed) {
      // Collapsed by the user or native Zotero behavior — never auto-open it.
      return {
        state: {
          ...next,
          restoreBelowVtWidth: null,
          manualOverride: false,
          manualOverrideVtWidth: null,
        },
        action: "none",
      };
    }
    if (
      prev.restoreBelowVtWidth !== null &&
      input.vtWidth <= prev.restoreBelowVtWidth
    ) {
      return {
        state: {
          ...next,
          autoCollapsed: false,
          restoreBelowVtWidth: null,
          manualOverride: false,
          manualOverrideVtWidth: null,
        },
        action: "expand",
      };
    }
    return { state: next, action: "none" };
  }

  if (prev.autoCollapsed) {
    // We collapsed it earlier, but it is open now -> the user re-opened it.
    // Release ownership and suppress auto-collapse while it stays squeezed.
    return {
      state: {
        ...next,
        autoCollapsed: false,
        restoreBelowVtWidth: null,
        manualOverride: true,
        manualOverrideVtWidth: input.vtWidth,
      },
      action: "none",
    };
  }

  if (next.manualOverride) {
    // Release the override once the user gives the toolbar room to be fully
    // visible again (or pulls VT back below the width where they opened it).
    const insideEnough =
      input.sidenavRight <= input.viewportRight - SIDENAV_REARM_MARGIN;
    const shrankAway =
      next.manualOverrideVtWidth !== null &&
      input.vtWidth < next.manualOverrideVtWidth - 4;
    if (insideEnough || shrankAway) {
      next.manualOverride = false;
      next.manualOverrideVtWidth = null;
    } else {
      return { state: next, action: "none" };
    }
  }

  const sidenavWidth =
    input.sidenavWidth > 0 ? input.sidenavWidth : SIDENAV_WIDTH_FALLBACK;
  const visibleSidenavWidth = Math.max(
    0,
    Math.min(sidenavWidth, input.viewportRight - input.sidenavLeft),
  );

  if (visibleSidenavWidth > SIDENAV_COLLAPSE_VISIBLE_WIDTH) {
    return { state: next, action: "none" };
  }

  // Sidenav is squeezed down to its left margin sliver (or completely past
  // the edge): collapse and compute the restore baseline geometrically.
  // When in overflow, sidenav.right shifts ~1:1 with VT width. The VT width
  // at which sidenav.right would just touch viewportRight is:
  const overshoot = Math.max(0, input.sidenavRight - input.viewportRight);
  const edgeCrossingVtWidth = input.vtWidth - overshoot;
  const restoreBelowVtWidth =
    edgeCrossingVtWidth - ITEM_PANE_RESTORE_HYSTERESIS;

  return {
    state: {
      ...next,
      autoCollapsed: true,
      restoreBelowVtWidth,
      manualOverride: false,
      manualOverrideVtWidth: null,
    },
    action: "collapse",
  };
}

type ItemPaneElement = Element & { collapsed?: boolean };

function isPaneCollapsedDom(pane: Element): boolean {
  if (pane.hasAttribute("collapsed")) return true;
  try {
    return (pane as ItemPaneElement).collapsed === true;
  } catch {
    return false;
  }
}

function isElementVisible(el: Element | null | undefined): el is Element {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  if (el.getClientRects().length === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findVisibleItemPane(doc: Document, win: Window): Element | null {
  const zoteroPane = (win as unknown as { ZoteroPane?: any }).ZoteroPane;
  const candidates: (Element | null | undefined)[] = [
    zoteroPane?.libraryView?.itemPane,
    doc.getElementById("zotero-item-pane"),
  ];
  for (const candidate of candidates) {
    if (isElementVisible(candidate)) return candidate;
  }
  const all = Array.from(doc.querySelectorAll("item-pane")) as Element[];
  for (const candidate of all) {
    if (isElementVisible(candidate)) return candidate;
  }
  return null;
}

function applyFallbackCollapsed(
  win: Window,
  pane: Element,
  collapsed: boolean,
): void {
  const prev = pane.previousElementSibling;
  const splitter =
    prev &&
    prev.localName === "splitter" &&
    prev.getAttribute("hidden") !== "true"
      ? prev
      : null;
  if (collapsed) {
    pane.setAttribute("collapsed", "true");
    pane.removeAttribute("width");
    pane.removeAttribute("height");
    splitter?.setAttribute("state", "collapsed");
    splitter?.setAttribute("substate", "after");
  } else {
    pane.removeAttribute("collapsed");
    splitter?.setAttribute("state", "");
    splitter?.setAttribute("substate", "after");
  }
  const winEvent = (win as unknown as { Event?: new (type: string) => Event })
    .Event;
  if (winEvent) win.dispatchEvent(new winEvent("resize"));
}

function setPaneCollapsedNative(
  win: Window,
  pane: Element,
  collapsed: boolean,
): void {
  let applied = false;
  try {
    // Native <item-pane> setter (Zotero's collapsiblePane.mjs): updates the
    // collapsed attribute, adjacent splitter state and dispatches resize.
    (pane as ItemPaneElement).collapsed = collapsed;
    applied = collapsed
      ? pane.getAttribute("collapsed") === "true"
      : !pane.hasAttribute("collapsed");
  } catch {
    applied = false;
  }
  if (!applied) {
    try {
      applyFallbackCollapsed(win, pane, collapsed);
    } catch {
      // Ignore — never break VT resizing because of an item-pane quirk.
    }
  }
  try {
    (
      win as unknown as { ZoteroPane?: any }
    ).ZoteroPane?.updateLayoutConstraints?.();
  } catch {
    // Best-effort layout refresh.
  }
}

interface ItemPaneObserverEntry {
  wrapper: HTMLElement;
  cleanup: (restore: boolean) => void;
}

const observers = new WeakMap<Document, ItemPaneObserverEntry>();

export function observeItemPaneAutoCollapse(
  doc: Document,
  wrapper: HTMLElement,
): void {
  const existing = observers.get(doc);
  if (existing?.wrapper === wrapper) return;
  existing?.cleanup(true);

  const win = doc.defaultView;
  if (!win) return;

  let state = createInitialItemPaneAutoCollapseState(
    wrapper.getBoundingClientRect().width,
  );
  let autoCollapsedPane: Element | null = null;
  let disposed = false;

  const evaluate = () => {
    if (disposed) return;
    const vtWidth = wrapper.getBoundingClientRect().width;
    const pane = findVisibleItemPane(doc, win);
    const docClientWidth = doc.documentElement?.clientWidth || 0;
    const viewportRight =
      docClientWidth > 0
        ? Math.min(win.innerWidth, docClientWidth)
        : win.innerWidth;

    let paneCollapsed = false;
    let sidenavLeft = 0;
    let sidenavRight = 0;
    let sidenavWidth = SIDENAV_WIDTH_FALLBACK;
    if (pane) {
      paneCollapsed = isPaneCollapsedDom(pane);
      const paneRect = pane.getBoundingClientRect();
      const sidenavEl = pane.querySelector("item-pane-sidenav");
      const sidenavRect = isElementVisible(sidenavEl)
        ? sidenavEl.getBoundingClientRect()
        : null;
      if (sidenavRect) {
        sidenavLeft = sidenavRect.left;
        sidenavRight = sidenavRect.right;
        sidenavWidth = sidenavRect.width;
      } else {
        sidenavWidth = SIDENAV_WIDTH_FALLBACK;
        sidenavRight = paneRect.right;
        sidenavLeft = paneRect.right - sidenavWidth;
      }
    }

    const stacked = pane
      ? !!pane.closest('[orient="vertical"]') || !!pane.closest(".stacked")
      : false;

    const result = resolveItemPaneAutoCollapse(state, {
      vtWidth,
      paneFound: !!pane,
      paneCollapsed,
      sidenavLeft,
      sidenavRight,
      sidenavWidth,
      viewportRight,
      stacked,
    });
    state = result.state;

    if (result.action === "collapse" && pane) {
      autoCollapsedPane = pane;
      setPaneCollapsedNative(win, pane, true);
      return;
    }
    if (result.action === "expand") {
      // Only re-open the pane instance we collapsed (and only if it is still
      // the visible item pane); otherwise just clear our bookkeeping.
      const target =
        autoCollapsedPane && autoCollapsedPane === pane
          ? autoCollapsedPane
          : pane;
      if (target && isElementVisible(target)) {
        setPaneCollapsedNative(win, target, false);
      }
      autoCollapsedPane = null;
    }
  };

  const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver })
    .ResizeObserver;
  let disconnect: () => void = () => {};
  if (RO) {
    const ro = new RO(() => evaluate());
    ro.observe(wrapper);
    const paneTarget = findVisibleItemPane(doc, win);
    if (paneTarget && isElementVisible(paneTarget)) ro.observe(paneTarget);
    disconnect = () => ro.disconnect();
  } else if (typeof win.setInterval === "function") {
    const timer = win.setInterval(() => {
      if (!wrapper.isConnected) {
        cleanup(true);
        return;
      }
      evaluate();
    }, 100);
    disconnect = () => win.clearInterval(timer);
  }
  win.addEventListener("resize", evaluate);

  const cleanup = (restore: boolean) => {
    if (disposed) return;
    disposed = true;
    disconnect();
    win.removeEventListener("resize", evaluate);
    if (restore && state.autoCollapsed && autoCollapsedPane) {
      if (autoCollapsedPane.getClientRects().length > 0) {
        setPaneCollapsedNative(win, autoCollapsedPane, false);
      }
    }
    autoCollapsedPane = null;
    if (observers.get(doc)?.cleanup === cleanup) observers.delete(doc);
  };

  observers.set(doc, { wrapper, cleanup });
}

export function clearItemPaneAutoCollapse(doc: Document, restore = true): void {
  observers.get(doc)?.cleanup(restore);
}
