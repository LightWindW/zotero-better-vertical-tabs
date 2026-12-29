/**
 * Floating-sidebar expand/collapse and pin/unpin animation orchestration.
 *
 * Extracted from `sidebar.ts` during the wave-5 split. This module depends on
 * `state.ts`, `elements.ts` and style helpers only; it must NOT import
 * `sidebar.ts` (that would create a cycle).
 *
 * To stay cycle-free, the pref/layout getters the animation subsystem reads
 * directly (pinned / autoExpand / strip widths / saved width) live here too;
 * `sidebar.ts` imports them and re-exports the ones that were part of its
 * public API. The WeakSet "pin toggle handled" bookkeeping stays in
 * `sidebar.ts`: `animatePinToggle` receives a finish callback instead of
 * touching it.
 *
 * Animation timings, easing, inline styles and state resets are unchanged from
 * the original in-file implementation.
 */
import { config } from "../../../package.json";
import { dispatchVtEvent } from "../core/events";
import { isDarkMode } from "../render/colorUtils";
import { SIDEBAR_ID } from "../render/styles";
import { dispatchTimeTick } from "../track/itemTracker";
import {
  applySidebarClasses,
  DEFAULT_WIDTH,
  findOrCreateWrapper,
  getSidebar,
  MAX_WIDTH,
  MIN_WIDTH,
  setResizeHandleVisible,
} from "./elements";
import { shouldAnimateSidebarTransition } from "./animationPolicy";
import {
  clearEdgeGraceTimer,
  clearHoverTimer,
  clearLeaveTimer,
  clearWidthObserver,
  getDocState,
  getHoverTimer,
  isContextMenuOpen,
  isDialogOpen,
  isFloatingExpanded,
  isSearchFocused,
  isWaitingMouseMoveAfterInput,
  setContextMenuOpen,
  setFloatingExpanded,
  setHoverTimer,
  setLeaveTimer,
} from "./state";

const PREF_NAMESPACE = config.prefsPrefix;

const HOVER_STRIP_WIDTH = 35;
const MINIMAL_STRIP_WIDTH = 20;
const COLLAPSE_FADE_START_WIDTH = 40;
const HOVER_DELAY_MS = 300;
const LEAVE_DELAY_MS = 250;
const EDGE_COLLAPSE_GRACE_MS = 4000;
const DISPLAY_REFRESH_INTERVAL_MS = 60 * 1000; // 1 minute

const DOC_PINNED_KEY = "__vtPinned";

export function setDocPinned(doc: Document, pinned: boolean): void {
  (doc as any)[DOC_PINNED_KEY] = pinned;
}

export function isPinned(doc?: Document): boolean {
  // Pin/collapse is per main window. Uninitialized windows inherit the global
  // pref as their initial default (also keeps bare isPinned(doc) tests working).
  if (doc) {
    const local = (doc as any)[DOC_PINNED_KEY];
    if (typeof local === "boolean") return local;
  }
  // `true` = absolute pref name (real branch; prefs.js default + prefs UI).
  return (
    (Zotero.Prefs.get(`${PREF_NAMESPACE}.verticalTabs.pinned`, true) as
      | boolean
      | undefined) ?? false
  );
}

/**
 * Whether hovering the collapsed floating strip auto-expands VT (pref
 * `verticalTabs.autoExpand`, default true). Read live on every hover so the
 * toggle takes effect without any re-render.
 */
export function isAutoExpandEnabled(): boolean {
  return (
    (Zotero.Prefs.get(`${PREF_NAMESPACE}.verticalTabs.autoExpand`, true) as
      | boolean
      | undefined) ?? true
  );
}

/**
 * Whether automatic hover expansion should reserve layout space for the
 * expanded sidebar instead of painting over the main content.
 *
 * This is intentionally separate from `autoExpand`: the latter controls the
 * hover behavior, while this preference only controls the expanded layout.
 */
export function isAutoExpandEmbeddedEnabled(): boolean {
  return (
    (Zotero.Prefs.get(
      `${PREF_NAMESPACE}.verticalTabs.autoExpandEmbedded`,
      true,
    ) as boolean | undefined) ?? false
  );
}

/** Whether sidebar expand/collapse transitions are enabled (default true). */
export function areExpandCollapseAnimationsEnabled(): boolean {
  return (
    (Zotero.Prefs.get(
      `${PREF_NAMESPACE}.verticalTabs.applyExpandCollapseAnimation`,
      true,
    ) as boolean | undefined) ?? true
  );
}

/** Whether the current automatic expansion uses the embedded layout. */
export function isEmbeddedAutoExpansionEnabled(): boolean {
  return isAutoExpandEnabled() && isAutoExpandEmbeddedEnabled();
}

/**
 * Whether sidebar expand/collapse transitions may animate.
 *
 * The preference is the single gate for every mode — embedded automatic
 * expansion, normal hover expansion, manual/pin expansion and the minimal
 * (compact strip) expand/collapse. The old logic was
 * `!isEmbeddedAutoExpansionEnabled() || prefEnabled`, so disabling the
 * preference still animated hover/manual/minimal mode.
 */
export function isSidebarExpandAnimationEnabled(): boolean {
  return shouldAnimateSidebarTransition({
    prefEnabled: areExpandCollapseAnimationsEnabled(),
    embeddedAutoExpansion: isEmbeddedAutoExpansionEnabled(),
    autoExpand: isAutoExpandEnabled(),
    compactStrip: isCompactStripEnabled(),
  });
}

/** Pref `verticalTabs.compactStrip` (default false): 20px minimal bar.
 *  NOTE: Zotero.Prefs.get's 2nd arg is `global` (absolute pref path), NOT a
 *  default value — pass `true` so the absolute name (and the prefs.js
 *  default) is used. */
export function isCompactStripEnabled(): boolean {
  return (
    (Zotero.Prefs.get(`${PREF_NAMESPACE}.verticalTabs.compactStrip`, true) as
      | boolean
      | undefined) ?? false
  );
}

export function getSavedWidth(): number {
  // `true` = absolute pref name (real branch written by saveWidth).
  const saved = Zotero.Prefs.get(
    `${PREF_NAMESPACE}.verticalTabs.width`,
    true,
  ) as number | undefined;
  if (typeof saved === "number" && saved >= MIN_WIDTH && saved <= MAX_WIDTH) {
    return saved;
  }
  return DEFAULT_WIDTH;
}

/**
 * Pure: collapsed floating strip width in px. The minimal 20px bar (plugin
 * icon only) applies only when not pinned, auto-expand off, and the
 * compact-strip pref on; otherwise the regular 35px icon strip.
 */
export function resolveCollapsedStripWidth(
  pinned: boolean,
  autoExpand: boolean,
  compactStrip: boolean,
): number {
  return !pinned && !autoExpand && compactStrip
    ? MINIMAL_STRIP_WIDTH
    : HOVER_STRIP_WIDTH;
}

/**
 * Pure layout helper for the floating wrapper. Automatic embedded expansion
 * is active only while the sidebar is actually hover-expanded, and only when
 * automatic expansion is enabled. Manual/pinned mode keeps its own layout.
 */
export function resolveFloatingWrapperWidth(
  pinned: boolean,
  expanded: boolean,
  autoExpand: boolean,
  embedded: boolean,
  savedWidth: number,
  collapsedWidth: number,
): number {
  return !pinned && expanded && autoExpand && embedded
    ? savedWidth
    : collapsedWidth;
}

export function getCollapsedStripWidth(doc?: Document): number {
  return resolveCollapsedStripWidth(
    isPinned(doc),
    isAutoExpandEnabled(),
    isCompactStripEnabled(),
  );
}

function updateContentOpacity(sidebar: HTMLElement): void {
  const width = sidebar.clientWidth;
  const opacity = Math.max(
    0,
    Math.min(
      1,
      (width - HOVER_STRIP_WIDTH) /
        (COLLAPSE_FADE_START_WIDTH - HOVER_STRIP_WIDTH),
    ),
  );
  sidebar.style.setProperty("--vt-content-opacity", opacity.toFixed(3));
}

export function attachWidthFadeTracker(
  sidebar: HTMLElement,
  doc: Document,
): void {
  const win = doc.defaultView;
  if (!win) return;

  let rafId: number | null = null;
  let safetyId: number | null = null;

  const cleanup = () => {
    if (rafId !== null) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (safetyId !== null) {
      win.clearTimeout(safetyId);
      safetyId = null;
    }
  };

  const onEnd = (e?: TransitionEvent) => {
    if (e && e.propertyName !== "width") return;
    cleanup();
    updateContentOpacity(sidebar);
  };

  const step = () => {
    updateContentOpacity(sidebar);
    rafId = win.requestAnimationFrame(step);
  };

  const onRun = (e: TransitionEvent) => {
    if (e.propertyName !== "width") return;
    cleanup();
    rafId = win.requestAnimationFrame(step);
    safetyId = win.setTimeout(cleanup, 500);
  };

  sidebar.addEventListener("transitionrun", onRun);
  sidebar.addEventListener("transitionend", onEnd);
  sidebar.addEventListener("transitioncancel", onEnd);
  (sidebar as any).__vtFadeCleanup = cleanup;
}

export function startHoverExpandTimer(doc: Document): void {
  // A resize gesture owns the pointer until mouseup. In particular, a
  // collapse animation must not turn the still-held pointer into a hover.
  if (getDocState(doc).resizing) {
    clearHoverTimer(doc);
    return;
  }
  // A pin/strip width animation is driving the widths — don't interfere.
  if (getDocState(doc).pinAnimRaf !== null) return;
  if (getHoverTimer(doc)) return;
  const timer = setTimeout(() => {
    setHoverTimer(doc, null);
    if (getDocState(doc).resizing) return;
    expandFloatingSidebar(doc);
  }, HOVER_DELAY_MS);
  setHoverTimer(doc, timer);
}

export function startEdgeGraceTimer(doc: Document): void {
  const state = getDocState(doc);
  if (state.edgeGraceTimer) return;
  clearLeaveTimer(doc);
  state.edgeGraceTimer = setTimeout(() => {
    state.edgeGraceTimer = null;
    collapseFloatingSidebar(doc);
  }, EDGE_COLLAPSE_GRACE_MS);
}

export function scheduleCollapse(doc: Document): void {
  if (
    getDocState(doc).resizing ||
    isContextMenuOpen(doc) ||
    isSearchFocused(doc) ||
    isWaitingMouseMoveAfterInput(doc) ||
    isDialogOpen(doc)
  )
    return;
  clearLeaveTimer(doc);
  clearEdgeGraceTimer(doc);
  const timer = setTimeout(() => {
    setLeaveTimer(doc, null);
    collapseFloatingSidebar(doc);
  }, LEAVE_DELAY_MS);
  setLeaveTimer(doc, timer);
}

let _displayRefreshTimer: ReturnType<typeof setInterval> | null = null;

export function startDisplayRefreshTimer(): void {
  if (_displayRefreshTimer) return;
  _displayRefreshTimer = setInterval(() => {
    // In-place time-label refresh so relative "last read" labels age
    // (1 min → 2 min, etc.) without a full re-render — which also means a
    // drag session or hover card can no longer be destroyed by the timer.
    dispatchTimeTick();
  }, DISPLAY_REFRESH_INTERVAL_MS);
}

export function stopDisplayRefreshTimer(): void {
  if (!_displayRefreshTimer) return;
  clearInterval(_displayRefreshTimer);
  _displayRefreshTimer = null;
}

export function cancelPinAnimation(doc: Document): void {
  const state = getDocState(doc);
  if (state.pinAnimRaf !== null) {
    doc.defaultView?.cancelAnimationFrame(state.pinAnimRaf);
    state.pinAnimRaf = null;
  }
}

export function cancelFloatingWrapperAnimation(doc: Document): void {
  const state = getDocState(doc);
  if (state.wrapperAnimRaf !== null) {
    doc.defaultView?.cancelAnimationFrame(state.wrapperAnimRaf);
    state.wrapperAnimRaf = null;
  }
}

const PIN_ANIMATION_MS = 220;
/** Expand: right-side content (names, counts, search) fades in over the LAST
 * 100ms so the panel grows first and the text appears as it settles. */
const PIN_EXPAND_CONTENT_FADE_MS = 100;
/** Collapse: content starts fading out immediately, done in 150ms. */
const PIN_COLLAPSE_CONTENT_FADE_MS = 150;

/**
 * Animate the wrapper (vbox) and sidebar width between the collapsed strip
 * width and the saved pinned width, so pin/unpin glides instead of snapping
 * and the content to the right resizes smoothly with it. XUL vbox does not
 * run CSS width transitions, so the width is driven per frame via rAF
 * (same pattern as the native tab bar height animation).
 *
 * During the animation the sidebar stays in floating + expanded classes:
 * full row layout with inline width (the pinned class has
 * `width: 100% !important`, which would override the per-frame width).
 * The canonical mode state is applied by the finish callback (sidebar's
 * renderSidebarMode) at the end.
 *
 * The `vertical-tabs-sidebar-resizing` class kills the sidebar's own CSS
 * width transition for the duration — otherwise every per-frame inline
 * width is itself re-transitioned over 0.2s, the sidebar lags behind the
 * wrapper and then catches up in a rush at the end (the "too fast at the
 * end" artifact).
 */
export function animatePinToggle(
  doc: Document,
  toPinned: boolean,
  onFinish: (doc: Document) => void,
  options: {
    durationMs?: number;
    targetWidth?: () => number;
    wrapperTargetWidth?: () => number;
  } = {},
): void {
  const finish = () => {
    const sb = getSidebar(doc);
    if (sb) {
      sb.classList.remove("vertical-tabs-sidebar-resizing");
      sb.style.boxShadow = "";
      sb.style.borderRightColor = "";
      clearMinimalFadeStyles(sb);
    }
    onFinish(doc);
  };
  const sidebar = getSidebar(doc);
  const target = findOrCreateWrapper(doc);
  const win = doc.defaultView;
  if (!sidebar || !target || !win) {
    finish();
    return;
  }
  const { wrapper } = target;

  cancelPinAnimation(doc);
  cancelFloatingWrapperAnimation(doc);
  if (!isSidebarExpandAnimationEnabled()) {
    // The preference disables the pin/unpin cross-fade for every mode
    // (embedded, manual and minimal strip): settle immediately.
    finish();
    return;
  }

  // Already floating-expanded (hover-expanded VT being pinned): the sidebar
  // is visually at the saved width while the wrapper is still at strip
  // width. The sidebar starts from its CURRENT visual width (usually equal
  // to the target — no motion, no re-fade), but the WRAPPER must still
  // glide from strip width to the saved width: it is the wrapper that
  // pushes the rest of Zotero's layout, and snapping it makes every other
  // element jump.
  const wasExpanded = sidebar.classList.contains(
    "vertical-tabs-sidebar-expanded",
  );
  const parsedContentOpacity = Number.parseFloat(
    sidebar.style.getPropertyValue("--vt-content-opacity"),
  );
  const startingContentOpacity = Number.isFinite(parsedContentOpacity)
    ? parsedContentOpacity
    : wasExpanded
      ? 1
      : 0;
  const defaultEndWidth = toPinned ? getSavedWidth() : getCollapsedStripWidth(doc);
  const getEndWidth = options.targetWidth ?? (() => defaultEndWidth);
  const getWrapperEndWidth = options.wrapperTargetWidth ?? getEndWidth;
  const endWidth = getEndWidth();
  const wrapperEndWidth = getWrapperEndWidth();
  const durationMs = Math.max(1, options.durationMs ?? PIN_ANIMATION_MS);
  const expandFadeMs = Math.min(PIN_EXPAND_CONTENT_FADE_MS, durationMs * 0.5);
  const collapseFadeMs = Math.min(
    PIN_COLLAPSE_CONTENT_FADE_MS,
    durationMs * 0.65,
  );
  const wrapperFrom =
    wrapper.clientWidth ||
    (toPinned ? getCollapsedStripWidth(doc) : getSavedWidth());
  const sidebarFrom = wasExpanded
    ? sidebar.offsetWidth || wrapperFrom
    : wrapperFrom;
  if (wrapperFrom === wrapperEndWidth && sidebarFrom === endWidth) {
    finish();
    return;
  }

  // Minimal mode (20px strip ↔ panel): the whole content group and the
  // plugin icon cross-fade instead of the text-only --vt-content-opacity
  // fade — pin fades the icon out while the content fades in with the
  // expansion; unpin fades everything out during the collapse and the icon
  // back in at the end.
  const minimalMode = !isAutoExpandEnabled() && isCompactStripEnabled();
  const contentEls = minimalMode
    ? (Array.from(
        sidebar.querySelectorAll<HTMLElement>(
          ":scope > .vertical-tabs-header, :scope > .vertical-tabs-home-block, :scope > .vertical-tabs-categories",
        ),
      ) as HTMLElement[])
    : [];
  const minimalIconEl = minimalMode
    ? (sidebar.querySelector(
        ":scope > .vertical-tabs-minimal-icon",
      ) as HTMLElement | null)
    : null;

  applySidebarClasses(sidebar, "floating");
  sidebar.classList.remove("vertical-tabs-sidebar-minimal");
  sidebar.classList.add("vertical-tabs-sidebar-expanded");
  sidebar.classList.add("vertical-tabs-sidebar-resizing");
  sidebar.style.width = `${sidebarFrom}px`;
  // Keep the right divider CONSTANT through the animation: the expanded
  // class sets border-right-color transparent, so without this the divider
  // would be invisible mid-animation and pop in at the end.
  sidebar.style.borderRightColor = isDarkMode(doc) ? "#555" : "#DBDBDB";
  setFloatingExpanded(doc, true);
  setResizeHandleVisible(doc, false);
  wrapper.style.minWidth = "0px";
  wrapper.style.maxWidth = "none";
  wrapper.style.width = `${wrapperFrom}px`;
  wrapper.removeAttribute("hidden");

  if (minimalMode) {
    // A collapse-time icon fade-in may still be pending: cancel it before
    // driving the icon per frame — its leftover inline `transition` would
    // re-transition every frame write and lag the animation.
    cancelMinimalIconFadeIn(sidebar);
    // The minimal class is gone for the animation, so the icon's CSS hides
    // it — show it inline and drive its fade per frame.
    if (minimalIconEl) {
      minimalIconEl.style.display = "block";
      minimalIconEl.style.opacity = toPinned ? "1" : "0";
    }
    const startOpacity = toPinned ? "0" : "1";
    for (const el of contentEls) el.style.opacity = startOpacity;
  }

  // The expanded class carries `box-shadow: 2px 0 8px rgba(0,0,0,0.15)`,
  // which the resizing class would otherwise hold at full strength for the
  // whole animation. Drive its alpha on the same time axis: OUT over the
  // first 150ms while collapsing (no shadow trailing the shrinking panel),
  // IN across the expansion (instead of popping on at the start).
  const shadowFrom = toPinned ? (wasExpanded ? 0.15 : 0) : 0.15;
  const shadowTo = toPinned ? 0.15 : 0;
  const shadowFadeMs = toPinned ? durationMs : collapseFadeMs;

  const startTime = Date.now();
  // Expand: linear (ease-out made the late phase feel rushed once combined
  // with the content fade-in). Collapse: ease-out cubic (felt good already).
  const ease = toPinned
    ? (t: number) => t
    : (t: number) => 1 - Math.pow(1 - t, 3);

  const step = () => {
    const elapsed = Date.now() - startTime;
    const t = Math.min(1, elapsed / durationMs);
    const eased = ease(t);
    const targetWidth = getEndWidth();
    const targetWrapperWidth = getWrapperEndWidth();
    wrapper.style.width = `${Math.round(wrapperFrom + (targetWrapperWidth - wrapperFrom) * eased)}px`;
    sidebar.style.width = `${Math.round(sidebarFrom + (targetWidth - sidebarFrom) * eased)}px`;
    const shadowT = Math.min(1, elapsed / shadowFadeMs);
    const shadowAlpha = shadowFrom + (shadowTo - shadowFrom) * shadowT;
    sidebar.style.boxShadow = `2px 0 8px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`;
    if (minimalMode) {
      sidebar.style.setProperty("--vt-content-opacity", "1");
      let contentOpacity: number;
      let iconOpacity: number;
      if (toPinned) {
        // Content fades in across the whole expansion; the icon clears
        // early (first 150ms).
        contentOpacity = t;
        iconOpacity = Math.max(0, 1 - elapsed / collapseFadeMs);
      } else {
        // Everything fades out together in the first 150ms; the icon fades
        // back in over the last 100ms as the strip reaches minimal width.
        contentOpacity = Math.max(0, 1 - elapsed / collapseFadeMs);
        iconOpacity = Math.min(
          1,
          Math.max(0, (elapsed - (durationMs - expandFadeMs)) / expandFadeMs),
        );
      }
      for (const el of contentEls) {
        el.style.opacity = contentOpacity.toFixed(3);
      }
      if (minimalIconEl) {
        minimalIconEl.style.opacity = iconOpacity.toFixed(3);
      }
    } else {
      // Time-based content fade (not width-based): pinning from the collapsed
      // strip holds the text hidden until the final 100ms; pinning an
      // already-expanded VT keeps it fully visible (only the width glides);
      // unpinning fades the text out over the first 150ms.
      let opacity: number;
      if (toPinned && wasExpanded && startingContentOpacity >= 1) {
        opacity = 1;
      } else if (toPinned) {
        if (wasExpanded) {
          opacity = startingContentOpacity + (1 - startingContentOpacity) * t;
        } else {
          const fadeStart = durationMs - expandFadeMs;
          opacity =
            elapsed <= fadeStart
              ? 0
              : Math.min(1, (elapsed - fadeStart) / expandFadeMs);
        }
      } else {
        opacity = Math.max(0, 1 - elapsed / collapseFadeMs);
      }
      sidebar.style.setProperty("--vt-content-opacity", opacity.toFixed(3));
    }
    if (t < 1) {
      getDocState(doc).pinAnimRaf = win.requestAnimationFrame(step);
      return;
    }
    getDocState(doc).pinAnimRaf = null;
    finish();
  };
  getDocState(doc).pinAnimRaf = win.requestAnimationFrame(step);
}

/** Remove the inline fade styles driven by the minimal-mode pin animation
 * so the CSS (minimal class or normal rules) takes over again. */
export function clearMinimalFadeStyles(sidebar: HTMLElement): void {
  const els = sidebar.querySelectorAll<HTMLElement>(
    ":scope > .vertical-tabs-header, :scope > .vertical-tabs-home-block, :scope > .vertical-tabs-categories",
  );
  for (const el of Array.from(els) as HTMLElement[]) {
    el.style.opacity = "";
  }
  const icon = sidebar.querySelector(
    ":scope > .vertical-tabs-minimal-icon",
  ) as HTMLElement | null;
  if (icon) {
    icon.style.display = "";
    icon.style.opacity = "";
  }
}

// ── Minimal-icon fade-in on floating collapse ──
//
// performCollapse applies the minimal class in the same tick the width starts
// transitioning back to the 20px strip, and the class's `display: block`
// makes the plugin icon pop in. startMinimalIconFadeIn pins the icon inline
// (transparent, one-shot delayed opacity transition) so it fades in over the
// collapse's tail instead; the pending cleanup hands the icon back to CSS on
// transition end/cancel (safety timeout if the icon is hidden mid-fade).

const ICON_FADE_STATE_KEY = "__vtMinimalIconFade";

interface MinimalIconFadeState {
  cleanup: () => void;
}

function startMinimalIconFadeIn(doc: Document, icon: HTMLElement): void {
  // Supersede any still-pending fade (rapid collapse→expand→collapse): the
  // old fade's listeners are removed and its stale timeout turns into a
  // no-op, so it can never wipe THIS fade's inline styles mid-flight.
  const prev = (icon as any)[ICON_FADE_STATE_KEY] as
    | MinimalIconFadeState
    | undefined;
  const state: MinimalIconFadeState = { cleanup: () => {} };
  (icon as any)[ICON_FADE_STATE_KEY] = state;
  prev?.cleanup();

  icon.style.display = "block";
  icon.style.opacity = "0";
  // 0.1s fade after a 0.1s delay: the icon appears over the collapse's last
  // 100ms (the width transition is 0.2s), like the unpin cross-fade.
  icon.style.transition = "opacity 0.1s ease-out 0.1s";

  state.cleanup = () => {
    icon.removeEventListener("transitionend", state.cleanup);
    icon.removeEventListener("transitioncancel", state.cleanup);
    // Superseded by a newer fade — it owns the inline styles now.
    if ((icon as any)[ICON_FADE_STATE_KEY] !== state) return;
    delete (icon as any)[ICON_FADE_STATE_KEY];
    icon.style.display = "";
    icon.style.opacity = "";
    icon.style.transition = "";
  };
  icon.addEventListener("transitionend", state.cleanup);
  icon.addEventListener("transitioncancel", state.cleanup);
  // Safety net: transitionend doesn't fire when the icon is hidden mid-fade
  // (re-expansion removes the minimal class) — hand styles back to CSS.
  doc.defaultView?.setTimeout(state.cleanup, 300);
}

/**
 * Cancel a pending collapse fade-in: clear the icon's inline styles so CSS
 * decides its visibility (expanded/pinned states hide it). Also required
 * before animatePinToggle drives the icon's opacity per frame — a leftover
 * inline `transition` would re-transition every frame write.
 */
export function cancelMinimalIconFadeIn(sidebar: HTMLElement): void {
  const icon = sidebar.querySelector(
    ":scope > .vertical-tabs-minimal-icon",
  ) as HTMLElement | null;
  const state = (icon as any)?.[ICON_FADE_STATE_KEY] as
    | MinimalIconFadeState
    | undefined;
  state?.cleanup();
}

export function setExpandAnimating(doc: Document, animating: boolean): void {
  (doc as any).__vtExpandAnimating = animating;
}

export function isExpandAnimating(doc: Document): boolean {
  return (doc as any).__vtExpandAnimating ?? false;
}

export function expandFloatingSidebar(doc: Document): void {
  if (isPinned(doc)) return;
  const sidebar = getSidebar(doc);
  if (!sidebar) return;

  // Refresh the relative "last read" labels IN PLACE on expand (targeted
  // time-text update, no DOM rebuild). A full dispatchPDFsChanged() re-render
  // here would rebuild the rows with their final margin/padding/active
  // highlight already applied, so the CSS transitions that glide the icon and
  // highlight rect on collapse could never play on expand — rows snapped.
  dispatchTimeTick();

  const savedWidth = getSavedWidth();
  sidebar.style.setProperty("--vt-expanded-width", `${savedWidth}px`);
  sidebar.style.width = "";
  sidebar.classList.remove("vertical-tabs-sidebar-minimal");
  sidebar.classList.add("vertical-tabs-sidebar-expanded");
  sidebar.classList.toggle(
    "vertical-tabs-sidebar-embedded-expanded",
    isAutoExpandEnabled() && isAutoExpandEmbeddedEnabled(),
  );
  // A collapse-time icon fade-in may still be pending (rapid collapse→
  // expand): cancel it so its inline display/opacity doesn't keep the icon
  // visible over the expanding panel.
  cancelMinimalIconFadeIn(sidebar);
  updateContentOpacity(sidebar);
  setResizeHandleVisible(doc, true);
  setFloatingExpanded(doc, true);
  animateFloatingWrapper(doc, true);

  // Keep the relative "last read" labels aging while VT stays visible.
  startDisplayRefreshTimer();

  // Block hover card until the width expand animation finishes. The
  // preference is the single gate for every expand mode (embedded automatic,
  // normal hover, manual and minimal strip): when it is off the panel appears
  // instantly and no animation-complete wait is needed.
  const animationsEnabled = isSidebarExpandAnimationEnabled();
  const expandAnimationToken = animationsEnabled ? {} : null;
  getDocState(doc).expandAnimationToken = expandAnimationToken;
  setExpandAnimating(doc, animationsEnabled);
  if (!animationsEnabled) {
    dispatchVtEvent(doc, "vertical-tabs:expand-animation-complete", {});
  }
  const onEnd = (e?: TransitionEvent) => {
    if (e && e.propertyName !== "width") return;
    sidebar.removeEventListener("transitionend", onEnd);
    sidebar.removeEventListener("transitioncancel", onEnd);
    if (getDocState(doc).expandAnimationToken !== expandAnimationToken) {
      return;
    }
    getDocState(doc).expandAnimationToken = null;
    if (!isExpandAnimating(doc)) return;
    setExpandAnimating(doc, false);
    dispatchVtEvent(doc, "vertical-tabs:expand-animation-complete", {});
  };
  if (animationsEnabled) {
    sidebar.addEventListener("transitionend", onEnd);
    sidebar.addEventListener("transitioncancel", onEnd);
    // Safety net in case transition events don't fire.
    setTimeout(() => {
      if (getDocState(doc).expandAnimationToken !== expandAnimationToken) {
        return;
      }
      getDocState(doc).expandAnimationToken = null;
      if (!isExpandAnimating(doc)) return;
      sidebar.removeEventListener("transitionend", onEnd);
      sidebar.removeEventListener("transitioncancel", onEnd);
      setExpandAnimating(doc, false);
      dispatchVtEvent(doc, "vertical-tabs:expand-animation-complete", {});
    }, 350);
  }

  dispatchVtEvent(doc, "vertical-tabs:visibility-changed", { visible: true });
}

function performCollapse(doc: Document): void {
  const sidebar = getSidebar(doc);
  if (!sidebar) return;
  if (!isFloatingExpanded(doc)) return;

  // Collapsing closes any open context menu so it does not float over the
  // collapsed strip (its token is already stale, so its late close callback
  // is a no-op).
  doc.getElementById("vertical-tabs-item-menu")?.remove();
  doc.getElementById("vertical-tabs-context-menu")?.remove();
  if (isContextMenuOpen(doc)) setContextMenuOpen(doc, false);

  // Blur search so the focused state doesn't keep VT expanded next time.
  const searchInput = sidebar.querySelector(
    ".vertical-tabs-search",
  ) as HTMLInputElement | null;
  searchInput?.blur();

  const animationsEnabled = isSidebarExpandAnimationEnabled();
  sidebar.style.width = "";
  sidebar.classList.remove("vertical-tabs-sidebar-expanded");
  sidebar.classList.remove("vertical-tabs-sidebar-embedded-expanded");
  updateContentOpacity(sidebar);
  setResizeHandleVisible(doc, false);
  setFloatingExpanded(doc, false);
  getDocState(doc).expandAnimationToken = null;
  setExpandAnimating(doc, false);
  stopDisplayRefreshTimer();
  dispatchVtEvent(doc, "vertical-tabs:visibility-changed", { visible: false });
  // Minimal-mode collapse: the minimal class (applied below) would switch the
  // plugin icon to display:block instantly. Pin it inline at opacity 0 first,
  // then fade it in over the collapse's tail — mirroring the unpin
  // cross-fade's last 100ms — instead of popping in.
  const toMinimal = getCollapsedStripWidth(doc) === MINIMAL_STRIP_WIDTH;
  const minimalIcon = toMinimal
    ? (sidebar.querySelector(
        ":scope > .vertical-tabs-minimal-icon",
      ) as HTMLElement | null)
    : null;
  if (minimalIcon && animationsEnabled) {
    startMinimalIconFadeIn(doc, minimalIcon);
  }
  // Collapsed now: the minimal 16px strip may apply (prefs changed while
  // expanded never gets the class, so it is applied here on collapse).
  applyCollapsedStripPresentation(doc, true);
  if (minimalIcon && animationsEnabled) {
    void minimalIcon.offsetHeight;
    minimalIcon.style.opacity = "1";
  }
}

export function collapseFloatingSidebar(doc: Document): void {
  if (isPinned(doc)) return;
  if (getDocState(doc).resizing) return;
  if (
    isContextMenuOpen(doc) ||
    isSearchFocused(doc) ||
    isWaitingMouseMoveAfterInput(doc) ||
    isDialogOpen(doc)
  )
    return;
  const sidebar = getSidebar(doc);
  if (!sidebar) return;
  if (!isFloatingExpanded(doc)) return;

  // Check if mouse is currently over sidebar — if so, don't collapse
  const hovered = doc.querySelector(":hover");
  if (hovered && hovered.closest(`#${SIDEBAR_ID}`)) {
    return;
  }

  performCollapse(doc);
}

/** Collapse immediately for actions that must remove the expanded sidebar. */
export function collapseFloatingSidebarNow(doc: Document): void {
  if (isPinned(doc) || !isFloatingExpanded(doc)) return;
  performCollapse(doc);
}

/**
 * Keep the floating wrapper in the same layout mode as its sidebar. In the
 * default floating mode the wrapper stays at the narrow strip width, letting
 * the expanded sidebar paint over the main content. When embedded auto-expand
 * is enabled, the wrapper grows with the hover-expanded sidebar instead.
 */
export function applyFloatingWrapperPresentation(doc: Document): void {
  if (isPinned(doc)) return;
  cancelFloatingWrapperAnimation(doc);
  const target = findOrCreateWrapper(doc);
  if (!target) return;

  const { wrapper, splitter } = target;
  const width = resolveFloatingWrapperWidth(
    false,
    isFloatingExpanded(doc),
    isAutoExpandEnabled(),
    isAutoExpandEmbeddedEnabled(),
    getSavedWidth(),
    getCollapsedStripWidth(doc),
  );
  wrapper.style.width = `${width}px`;
  wrapper.style.minWidth = `${width}px`;
  wrapper.style.maxWidth = `${width}px`;
  wrapper.removeAttribute("hidden");
  splitter.setAttribute("hidden", "true");
  splitter.style.display = "none";
  clearWidthObserver(doc);
}

/** Animate the floating wrapper to match an automatic embedded expansion. */
function animateFloatingWrapper(doc: Document, expanded: boolean): void {
  if (isPinned(doc)) return;
  const target = findOrCreateWrapper(doc);
  const win = doc.defaultView;
  if (!target || !win) return;

  const { wrapper } = target;
  cancelFloatingWrapperAnimation(doc);

  if (!isSidebarExpandAnimationEnabled()) {
    // The preference disables the floating wrapper animation for every mode
    // (it used to be skipped only for embedded automatic expansion).
    applyFloatingWrapperPresentation(doc);
    return;
  }

  const targetWidth = resolveFloatingWrapperWidth(
    false,
    expanded,
    isAutoExpandEnabled(),
    isAutoExpandEmbeddedEnabled(),
    getSavedWidth(),
    getCollapsedStripWidth(doc),
  );
  const startWidth = wrapper.clientWidth || getCollapsedStripWidth(doc);
  if (startWidth === targetWidth) {
    applyFloatingWrapperPresentation(doc);
    return;
  }

  // XUL vboxes do not animate CSS width transitions reliably, so drive the
  // layout width per frame, in sync with the sidebar's 0.2s transition.
  wrapper.style.minWidth = "0px";
  wrapper.style.maxWidth = "none";
  wrapper.removeAttribute("hidden");
  const startTime = Date.now();
  const duration = 220;
  const ease = expanded
    ? (t: number) => t
    : (t: number) => 1 - Math.pow(1 - t, 3);

  const step = () => {
    const t = Math.min(1, (Date.now() - startTime) / duration);
    const eased = ease(t);
    const width = Math.round(startWidth + (targetWidth - startWidth) * eased);
    wrapper.style.width = `${width}px`;
    if (t < 1) {
      getDocState(doc).wrapperAnimRaf = win.requestAnimationFrame(step);
      return;
    }
    getDocState(doc).wrapperAnimRaf = null;
    applyFloatingWrapperPresentation(doc);
  };

  wrapper.style.width = `${startWidth}px`;
  getDocState(doc).wrapperAnimRaf = win.requestAnimationFrame(step);
}

/**
 * Apply the collapsed-strip presentation for the current prefs: toggles the
 * minimal (16px, plugin-icon-only) class on the sidebar and refreshes the
 * wrapper width. Called by renderSidebarMode, after each floating collapse,
 * and by the autoExpand/compactStrip pref observers so toggles apply live.
 */
export function applyCollapsedStripPresentation(
  doc: Document,
  animateEmbedded = false,
): void {
  const sidebar = getSidebar(doc);
  if (!sidebar) return;
  const minimal =
    !isPinned(doc) &&
    !isFloatingExpanded(doc) &&
    getCollapsedStripWidth(doc) === MINIMAL_STRIP_WIDTH;
  sidebar.classList.toggle("vertical-tabs-sidebar-minimal", minimal);
  sidebar.classList.toggle(
    "vertical-tabs-sidebar-embedded-expanded",
    isFloatingExpanded(doc) &&
      isAutoExpandEnabled() &&
      isAutoExpandEmbeddedEnabled(),
  );
  if (!isPinned(doc)) {
    if (
      animateEmbedded &&
      isAutoExpandEnabled() &&
      isAutoExpandEmbeddedEnabled()
    ) {
      animateFloatingWrapper(doc, false);
    } else {
      applyFloatingWrapperPresentation(doc);
    }
  }
}
