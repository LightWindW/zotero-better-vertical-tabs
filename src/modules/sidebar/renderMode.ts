/**
 * Sidebar mode rendering (pinned / floating / minimal) and pin/mode switching.
 *
 * Extracted from `sidebar.ts` during the follow-up split. `createSidebar` and
 * `destroySidebar` stay in `sidebar.ts` (DOM shell + event wiring); this module
 * receives them through `registerSidebarModeDeps` so it never has to import
 * `sidebar.ts` (that would create a module cycle).
 *
 * Behavior/order unchanged: pref writes use the absolute (global) pref names,
 * the WeakSet bookkeeping still skips the self-animated window, and
 * renderSidebarMode keeps its exact class/style/timer sequence.
 */
import { config } from "../../../package.json";
import { dispatchVtEvent } from "../core/events";
import { applyTabHeightStyle } from "../render/tabHeight";
import {
  animatePinToggle,
  applyCollapsedStripPresentation,
  applyFloatingWrapperPresentation,
  areExpandCollapseAnimationsEnabled,
  cancelFloatingWrapperAnimation,
  cancelMinimalIconFadeIn,
  cancelPinAnimation,
  clearMinimalFadeStyles,
  isAutoExpandEnabled,
  isCompactStripEnabled,
  isExpandAnimating,
  isPinned,
  scheduleCollapse,
  setDocPinned,
  setExpandAnimating,
  startDisplayRefreshTimer,
  stopDisplayRefreshTimer,
} from "./animation";
import {
  applySidebarClasses,
  getSidebar,
  setResizeHandleVisible,
} from "./elements";
import {
  clearHoverTimer,
  clearInputPositionListener,
  clearLeaveTimer,
  getDocState,
  isFloatingExpanded,
  setFloatingExpanded,
  setWaitMouseMoveAfterInput,
} from "./state";
import { setWrapperAndSplitter } from "./width";

const PREF_NAMESPACE = config.prefsPrefix;

// ── Sidebar shell dependency ──
//
// renderSidebarMode needs the sidebar DOM shell, which stays in `sidebar.ts`.
// `sidebar.ts` registers the two functions once at module init.

export interface SidebarModeDeps {
  createSidebar: (doc: Document) => HTMLElement;
  destroySidebar: (doc: Document) => void;
}

let _deps: SidebarModeDeps | null = null;

export function registerSidebarModeDeps(deps: SidebarModeDeps): void {
  _deps = deps;
}

/**
 * The three expand modes exposed in the "more" menu, mapped onto the two
 * stored prefs (autoExpand + compactStrip):
 * - auto: hovering the collapsed strip expands VT (autoExpand on).
 * - manual: hover does not expand; only the pin button opens the panel.
 * - minimal: manual + the collapsed strip is a 20px bar (plugin icon only).
 */
export type ExpandMode = "auto" | "manual" | "minimal";

export function setPinned(pinned: boolean, doc?: Document): void {
  if (doc) setDocPinned(doc, pinned);
  // Keep the pref updated only as the initial default for newly opened windows;
  // the per-window pin state itself never broadcasts to other open windows.
  Zotero.Prefs.set(`${PREF_NAMESPACE}.verticalTabs.pinned`, pinned, true);
}

export function getExpandMode(): ExpandMode {
  if (isAutoExpandEnabled()) return "auto";
  return isCompactStripEnabled() ? "minimal" : "manual";
}

/**
 * Switch the expand mode. Zotero.Prefs.set's 3rd arg is `global` — `true`
 * writes the ABSOLUTE pref name (matching the readers above and the prefs.js
 * defaults); `false` would silently write to a double-prefixed ghost pref
 * (the historical reason the menu items appeared to do nothing).
 *
 * The switch always lands UNPINNED in the new mode's collapsed strip:
 * - pinned (incl. manual/minimal, where the more-menu requires pin): unpin
 *   and collapse to the new mode's strip — a visible change.
 * - floating hover-expanded (auto): collapse to the new mode's strip.
 * animatePinToggle(false) covers both start states, incl. the minimal-mode
 * cross-fade when the target strip is the 20px bar. Other windows sync via
 * the pref observers (which skip this doc).
 */
export function setExpandMode(doc: Document, mode: ExpandMode): void {
  if (getExpandMode() === mode) return;
  _modeSwitchHandledDocs.add(doc);
  Zotero.Prefs.set(
    `${PREF_NAMESPACE}.verticalTabs.autoExpand`,
    mode === "auto",
    true,
  );
  Zotero.Prefs.set(
    `${PREF_NAMESPACE}.verticalTabs.compactStrip`,
    mode === "minimal",
    true,
  );
  if (isPinned(doc)) {
    // This window unpins itself for the mode switch; other pinned windows stay pinned.
    _pinToggleHandledDocs.add(doc);
    setPinned(false, doc);
  }
  animatePinToggle(doc, false, finishPinToggle);
}

/** Docs currently handled (animated) by their own setExpandMode call. */
const _modeSwitchHandledDocs = new WeakSet<Document>();

/** The lazyInit pref observers skip these docs (they animate themselves). */
export function isModeSwitchHandled(doc: Document): boolean {
  return _modeSwitchHandledDocs.has(doc);
}

// ── Hover / input-position helpers (used by createSidebar handlers) ──

const EDGE_COLLAPSE_ZONE_PX = 5;

export function isMouseOverVt(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  const sidebar = getSidebar(doc);
  if (!sidebar) return false;
  const rect = sidebar.getBoundingClientRect();
  return (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  );
}

export function isPointInRightEdgeGraceZone(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  const sidebar = getSidebar(doc);
  if (!sidebar) return false;
  const rect = sidebar.getBoundingClientRect();
  return (
    clientX >= rect.right &&
    clientX <= rect.right + EDGE_COLLAPSE_ZONE_PX &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  );
}

const HOME_BLOCK_CLASS = "vertical-tabs-home-block";

/**
 * Strip zones that must NOT trigger auto-expand on hover: the "home"
 * (library) button block and the header (pin button area). Once VT is
 * expanded they still count as VT area (both live inside the sidebar).
 */
const NO_EXPAND_ZONE_SELECTOR = `.${HOME_BLOCK_CLASS}, .vertical-tabs-header`;

export function isPointOverNoExpandZone(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  const el = doc.elementFromPoint(clientX, clientY);
  return !!el && !!(el as Element).closest?.(NO_EXPAND_ZONE_SELECTOR);
}

export function setupInputPositionListener(doc: Document): void {
  clearInputPositionListener(doc);
  const state = getDocState(doc);
  state.waitMouseMoveAfterInput = true;

  const handler = (e: MouseEvent) => {
    if (!state.waitMouseMoveAfterInput) return;
    if (isPinned(doc)) return;
    if (!isFloatingExpanded(doc)) return;

    if (
      isMouseOverVt(doc, e.clientX, e.clientY) ||
      isPointInRightEdgeGraceZone(doc, e.clientX, e.clientY)
    ) {
      // Mouse is still inside VT; keep waiting for a decisive move/outside click.
      return;
    }

    // Mouse moved outside VT — schedule delayed collapse and stop waiting.
    clearInputPositionListener(doc);
    state.waitMouseMoveAfterInput = false;
    const searchInput = getSidebar(doc)?.querySelector(
      ".vertical-tabs-search",
    ) as HTMLInputElement | null;
    searchInput?.blur();
    scheduleCollapse(doc);
  };

  doc.addEventListener("mousemove", handler);
  doc.addEventListener("mousedown", handler);
  state.inputPositionCleanup = () => {
    doc.removeEventListener("mousemove", handler);
    doc.removeEventListener("mousedown", handler);
  };
}

// ── Pin toggle ──

function updatePinButtonVisual(doc: Document): void {
  const sidebar = getSidebar(doc);
  if (sidebar && (sidebar as any).__updatePinBtn) {
    (sidebar as any).__updatePinBtn();
  }
}

export function togglePinned(
  doc: Document,
  options: {
    durationMs?: number;
    targetWidth?: () => number;
    wrapperTargetWidth?: () => number;
    beforeFinish?: (doc: Document) => void;
  } = {},
): void {
  const newPinned = !isPinned(doc);
  // Pin is per window: only this document flips, with its own width animation.
  _pinToggleHandledDocs.add(doc);
  setPinned(newPinned, doc);
  updatePinButtonVisual(doc);
  animatePinToggle(
    doc,
    newPinned,
    (finishedDoc) => {
      options.beforeFinish?.(finishedDoc);
      finishPinToggle(finishedDoc);
    },
    options,
  );
}

/**
 * Finish a pin/unpin animation: clear this doc's WeakSet bookkeeping, then
 * re-apply the canonical mode state. Runs from animatePinToggle's finish hook
 * after the animation cleared its inline styles (same order as before the
 * wave-5 split).
 */
function finishPinToggle(doc: Document): void {
  _pinToggleHandledDocs.delete(doc);
  // Also cleared here: setExpandMode routes through this same animation.
  _modeSwitchHandledDocs.delete(doc);
  renderSidebarMode(doc);
  updatePinButtonVisual(doc);
  void import("./nativeTabBarToggle")
    .then((m) => m.syncNativeTabBarLayout(doc, isPinned(doc)))
    .catch(() => {});
}

/** Docs currently handled (animated) by their own togglePinned call. */
const _pinToggleHandledDocs = new WeakSet<Document>();

/**
 * Whether this doc's pinned-pref change is already being handled by its own
 * togglePinned (animated). The lazyInit pinned-pref observer skips these so
 * it does not snap the final state mid-animation.
 */
export function isPinToggleHandled(doc: Document): boolean {
  return _pinToggleHandledDocs.has(doc);
}

/** Apply the animation preference and settle any in-flight transition. */
export function applyExpandCollapseAnimationPreference(doc: Document): void {
  const sidebar = getSidebar(doc);
  if (!sidebar) return;

  const enabled = areExpandCollapseAnimationsEnabled();
  sidebar.classList.toggle("vertical-tabs-sidebar-no-animations", !enabled);
  if (enabled) return;

  cancelFloatingWrapperAnimation(doc);
  cancelMinimalIconFadeIn(sidebar);
  // Settle a hover/manual expand that is still waiting for its width
  // transition; with the preference off nothing will complete it. This used
  // to run only for embedded automatic expansion, which left the manual /
  // minimal modes animating.
  if (isExpandAnimating(doc)) {
    getDocState(doc).expandAnimationToken = null;
    setExpandAnimating(doc, false);
    dispatchVtEvent(doc, "vertical-tabs:expand-animation-complete", {});
  }

  const pinAnimationWasRunning = getDocState(doc).pinAnimRaf !== null;
  cancelPinAnimation(doc);
  if (pinAnimationWasRunning) {
    sidebar.classList.remove("vertical-tabs-sidebar-resizing");
    sidebar.style.width = "";
    sidebar.style.boxShadow = "";
    sidebar.style.borderRightColor = "";
    clearMinimalFadeStyles(sidebar);
    _pinToggleHandledDocs.delete(doc);
    _modeSwitchHandledDocs.delete(doc);
    renderSidebarMode(doc);
    updatePinButtonVisual(doc);
    return;
  }

  if (!isPinned(doc)) {
    applyFloatingWrapperPresentation(doc);
  }
}

export function renderSidebarMode(doc: Document): HTMLElement | null {
  const globallyEnabled = Zotero.Prefs.get(
    `${PREF_NAMESPACE}.verticalTabs.enabled`,
    true,
  ) as boolean;
  if (!globallyEnabled) {
    _deps?.destroySidebar(doc);
    return null;
  }

  clearHoverTimer(doc);
  clearLeaveTimer(doc);
  clearInputPositionListener(doc);
  cancelPinAnimation(doc);
  cancelFloatingWrapperAnimation(doc);
  getDocState(doc).expandAnimationToken = null;
  setExpandAnimating(doc, false);
  setWaitMouseMoveAfterInput(doc, false);

  const pinned = isPinned(doc);
  let sidebar = getSidebar(doc);
  if (!sidebar) {
    if (!_deps) return null;
    sidebar = _deps.createSidebar(doc);
  }
  sidebar.classList.toggle(
    "vertical-tabs-sidebar-no-animations",
    !areExpandCollapseAnimationsEnabled(),
  );

  // Ensure tab height CSS variable is up-to-date.
  applyTabHeightStyle(doc);

  if (pinned) {
    applySidebarClasses(sidebar, "pinned");
    sidebar.classList.remove("vertical-tabs-sidebar-expanded");
    sidebar.classList.remove("vertical-tabs-sidebar-embedded-expanded");
    sidebar.classList.remove("vertical-tabs-sidebar-minimal");
    sidebar.removeAttribute("hidden");
    sidebar.style.display = "";
    sidebar.style.width = "100%";
    sidebar.style.setProperty("--vt-content-opacity", "1");
    setFloatingExpanded(doc, false);
    setResizeHandleVisible(doc, true);
    setWrapperAndSplitter(doc, "pinned");
    // The 1-minute display refresh timer covers the pinned time labels too
    // (the redundant 15-minute pinned timer was removed).
    startDisplayRefreshTimer();
  } else {
    applySidebarClasses(sidebar, "floating");
    sidebar.classList.remove("vertical-tabs-sidebar-expanded");
    sidebar.removeAttribute("hidden");
    sidebar.style.display = "";
    sidebar.style.width = "";
    sidebar.style.setProperty("--vt-content-opacity", "0");
    setFloatingExpanded(doc, false);
    sidebar.classList.remove("vertical-tabs-sidebar-embedded-expanded");
    setResizeHandleVisible(doc, true);
    applyCollapsedStripPresentation(doc);
    stopDisplayRefreshTimer();
  }

  updatePinButtonVisual(doc);
  return sidebar;
}
