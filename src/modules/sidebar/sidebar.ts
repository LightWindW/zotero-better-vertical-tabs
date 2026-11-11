import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { injectStyles, removeStyles, SIDEBAR_ID } from "../render/styles";
import { applyTabHeightStyle } from "../render/tabHeight";
import { attachScrollbarAutoHide } from "../render/scrollbarAutoHide";
import { dispatchVtEvent } from "../core/events";
import { dispatchTimeTick } from "../track/itemTracker";
import { isDarkMode } from "../render/colorUtils";
import { pinFillIcon, pinIcon, svgElement } from "../ui/iconSvgs";
import { setReaderResizeCursor } from "./readerResizeCursor";
import {
  animatePinToggle,
  applyCollapsedStripPresentation,
  applyFloatingWrapperPresentation,
  areExpandCollapseAnimationsEnabled,
  attachWidthFadeTracker,
  cancelFloatingWrapperAnimation,
  cancelMinimalIconFadeIn,
  cancelPinAnimation,
  clearMinimalFadeStyles,
  getCollapsedStripWidth,
  getSavedWidth,
  isAutoExpandEmbeddedEnabled,
  isAutoExpandEnabled,
  isCompactStripEnabled,
  isEmbeddedAutoExpansionEnabled,
  isExpandAnimating,
  isPinned,
  scheduleCollapse,
  setExpandAnimating,
  startDisplayRefreshTimer,
  startEdgeGraceTimer,
  startHoverExpandTimer,
  stopDisplayRefreshTimer,
} from "./animation";
import {
  applySidebarClasses,
  findOrCreateWrapper,
  getSidebar,
  MAX_WIDTH,
  MIN_WIDTH,
  removeWrapper,
  RESIZE_HANDLE_CLASS,
  setResizeHandleVisible,
} from "./elements";
import {
  clearEdgeGraceTimer,
  clearHoverTimer,
  clearInputPositionListener,
  clearLeaveTimer,
  clearWidthObserver,
  getDocState,
  isFloatingExpanded,
  isWaitingMouseMoveAfterInput,
  releaseDeferredContextMenuOnSidebarEnter,
  setContextMenuOpen,
  setFloatingExpanded,
  setSearchFocused,
  setWaitMouseMoveAfterInput,
} from "./state";

// Re-export the per-document state helpers other modules import from this
// module (categoryManager, dialogs, drag, hover cards, …). Keeps this module's
// public surface unchanged after the wave-4 state split.
export {
  cancelPendingCollapse,
  claimContextMenuOpen,
  deferContextMenuReleaseUntilSidebarEnter,
  getFloatingExpanded,
  isSidebarResizing,
  releaseContextMenuOpen,
  releaseDeferredContextMenuOnSidebarEnter,
  setContextMenuOpen,
  setDialogOpen,
  setSearchFocused,
  setWaitMouseMoveAfterInput,
} from "./state";

// Re-export the animation/lookup helpers other modules import from here
// (lazyInit, drag, render, hover cards, …). Public surface unchanged after the
// wave-5 animation split.
export {
  applyCollapsedStripPresentation,
  areExpandCollapseAnimationsEnabled,
  collapseFloatingSidebar,
  collapseFloatingSidebarNow,
  expandFloatingSidebar,
  isAutoExpandEmbeddedEnabled,
  isAutoExpandEnabled,
  isCompactStripEnabled,
  isExpandAnimating,
  isPinned,
  resolveCollapsedStripWidth,
  resolveFloatingWrapperWidth,
  scheduleCollapse,
} from "./animation";
export { DEFAULT_WIDTH, getCategoriesContainer, getSidebar } from "./elements";

const PREF_NAMESPACE = config.prefsPrefix;
const PINNED_REFRESH_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const PIN_BTN_CLASS = "vertical-tabs-pin-btn";
const PIN_ICON_CLASS = "vertical-tabs-pin-icon";
const EDGE_COLLAPSE_ZONE_PX = 5;

function getIconColor(doc: Document): string {
  return isDarkMode(doc) ? "#A2A2A2" : "#6C6C6C";
}

function pinIconSvg(filled: boolean, doc: Document): string {
  const color = getIconColor(doc);
  return filled ? pinFillIcon(color) : pinIcon(color);
}

let _pinnedRefreshTimer: ReturnType<typeof setInterval> | null = null;

function saveWidth(width: number): void {
  Zotero.Prefs.set(
    `${PREF_NAMESPACE}.verticalTabs.width`,
    Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width)),
    true,
  );
}

export function setPinned(pinned: boolean): void {
  Zotero.Prefs.set(`${PREF_NAMESPACE}.verticalTabs.pinned`, pinned, true);
}

/**
 * The three expand modes exposed in the "more" menu, mapped onto the two
 * stored prefs (autoExpand + compactStrip):
 * - auto: hovering the collapsed strip expands VT (autoExpand on).
 * - manual: hover does not expand; only the pin button opens the panel.
 * - minimal: manual + the collapsed strip is a 20px bar (plugin icon only).
 */
export type ExpandMode = "auto" | "manual" | "minimal";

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
  if (isPinned()) {
    // Skip this window in the pinned-pref observer — it is animated below.
    _pinToggleHandledDocs.add(doc);
    setPinned(false);
  }
  animatePinToggle(doc, false, finishPinToggle);
}

/** Docs currently handled (animated) by their own setExpandMode call. */
const _modeSwitchHandledDocs = new WeakSet<Document>();

/** The lazyInit pref observers skip these docs (they animate themselves). */
export function isModeSwitchHandled(doc: Document): boolean {
  return _modeSwitchHandledDocs.has(doc);
}

function setupWidthObserver(doc: Document, wrapper: HTMLElement): void {
  clearWidthObserver(doc);
  const win = doc.defaultView;
  if (!win) return;

  let lastWidth = wrapper.clientWidth;
  let saveTimer: number | null = null;
  const flushSave = () => {
    if (saveTimer !== null) {
      win.clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveWidth(lastWidth);
  };
  const save = () => {
    const w = wrapper.clientWidth;
    if (w > 0 && w !== lastWidth) {
      lastWidth = w;
      // Debounce the pref write: during a window/splitter drag the observer
      // fires continuously, and Zotero.Prefs.set is not free.
      if (saveTimer !== null) win.clearTimeout(saveTimer);
      saveTimer = win.setTimeout(flushSave, 300);
    }
  };
  const cancelPendingSave = () => {
    if (saveTimer !== null) {
      win.clearTimeout(saveTimer);
      saveTimer = null;
    }
  };

  const RO = (win as any).ResizeObserver as
    | (new (cb: () => void) => {
        disconnect: () => void;
        observe: (el: Element) => void;
      })
    | undefined;
  if (RO) {
    const ro = new RO(save);
    ro.observe(wrapper);
    getDocState(doc).widthObserverCleanup = () => {
      cancelPendingSave();
      ro.disconnect();
    };
    return;
  }

  // Fallback: poll width every 500ms when wrapper is connected
  const timer = setInterval(() => {
    if (!wrapper.isConnected) {
      clearWidthObserver(doc);
      return;
    }
    save();
  }, 500);
  getDocState(doc).widthObserverCleanup = () => {
    cancelPendingSave();
    clearInterval(timer);
  };
}

function isMouseOverVt(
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

function isPointInRightEdgeGraceZone(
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

function isPointOverNoExpandZone(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  const el = doc.elementFromPoint(clientX, clientY);
  return !!el && !!(el as Element).closest?.(NO_EXPAND_ZONE_SELECTOR);
}

function setupInputPositionListener(doc: Document): void {
  clearInputPositionListener(doc);
  const state = getDocState(doc);
  state.waitMouseMoveAfterInput = true;

  const handler = (e: MouseEvent) => {
    if (!state.waitMouseMoveAfterInput) return;
    if (isPinned()) return;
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

export function createSidebar(doc: Document): HTMLElement {
  injectStyles(doc);

  const existing = doc.getElementById(SIDEBAR_ID);
  if (existing) return existing as HTMLElement;

  const sidebar = ztoolkit.UI.createElement(doc, "div", {
    id: SIDEBAR_ID,
    namespace: "html",
    classList: ["vertical-tabs-sidebar"],
    children: [
      {
        tag: "div",
        classList: ["vertical-tabs-header"],
        children: [
          {
            tag: "button",
            classList: [PIN_BTN_CLASS],
            attributes: {
              title: getString(
                isPinned() ? "vertical-tabs-unpin" : "vertical-tabs-pin",
              ),
            },
            children: [
              {
                tag: "span",
                classList: [PIN_ICON_CLASS],
                styles: {
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "16px",
                  height: "16px",
                },
              },
            ],
            listeners: [
              {
                type: "click",
                listener: (e: Event) => {
                  e.stopPropagation();
                  togglePinned(doc);
                },
              },
            ],
          },
          {
            tag: "input",
            classList: ["vertical-tabs-search"],
            attributes: {
              type: "text",
              placeholder: getString("vertical-tabs-search-placeholder"),
            },
            properties: {
              value: "",
            },
          },
          {
            tag: "button",
            classList: ["vertical-tabs-more-btn"],
            attributes: {
              title: getString("vertical-tabs-more-menu"),
            },
            properties: {
              textContent: "⋯",
            },
          },
        ],
      },
      {
        tag: "div",
        classList: ["vertical-tabs-categories"],
      },
      {
        // Plugin icon shown only in the minimal 16px strip (CSS-hidden
        // otherwise), vertically centered in the bar.
        tag: "img",
        classList: ["vertical-tabs-minimal-icon"],
        attributes: {
          src: `chrome://${config.addonRef}/content/icons/favicon.png`,
          alt: "",
        },
      },
    ],
  }) as HTMLElement;

  // Width is set by renderSidebarMode depending on pinned/floating mode.
  // Pinned: fills wrapper (100%). Floating: collapsed 35px or expanded savedWidth.

  // Search input: dispatch filter event on input (debounced — one render per
  // typing pause instead of one per keystroke)
  const searchInput = sidebar.querySelector(
    ".vertical-tabs-search",
  ) as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      const state = getDocState(doc);
      if (state.searchDebounceTimer) {
        clearTimeout(state.searchDebounceTimer);
      }
      state.searchDebounceTimer = setTimeout(() => {
        state.searchDebounceTimer = null;
        dispatchVtEvent(doc, "vertical-tabs:search", {
          query: searchInput.value.trim().toLowerCase(),
        });
      }, 120);

      // After typing, wait for the next mouse position before deciding collapse.
      // (This part must stay immediate — it is what keeps VT open while typing.)
      if (isPinned()) return;
      setWaitMouseMoveAfterInput(doc, true);
      clearLeaveTimer(doc);
      setupInputPositionListener(doc);
    });

    // Blur search when clicking outside the sidebar. Stored in DocState so
    // destroySidebar can unregister it — a re-created sidebar must not leave
    // one more copy of this document-level listener behind.
    const searchBlurHandler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(`#${SIDEBAR_ID}`)) {
        searchInput.blur();
      }
    };
    doc.addEventListener("mousedown", searchBlurHandler);
    getDocState(doc).docSearchBlurHandler = searchBlurHandler;

    // Suppress auto-collapse while search is focused
    searchInput.addEventListener("focus", () => {
      setSearchFocused(doc, true);
      clearLeaveTimer(doc);
    });
    searchInput.addEventListener("blur", () => {
      setSearchFocused(doc, false);
      // Keep waitMouseMoveAfterInput active: the next mouse move/down will decide.
    });
  }

  // Pin button hover title update helper
  const updatePinBtn = () => {
    const pinBtn = sidebar.querySelector(
      `.${PIN_BTN_CLASS}`,
    ) as HTMLElement | null;
    if (pinBtn) {
      pinBtn.title = getString(
        isPinned() ? "vertical-tabs-unpin" : "vertical-tabs-pin",
      );
      const icon = pinBtn.querySelector(
        `.${PIN_ICON_CLASS}`,
      ) as HTMLElement | null;
      if (icon) {
        // DOMParser insertion (not innerHTML) — Zotero's sanitizer strips
        // the svg xmlns with a console warning / flattens it without.
        icon.textContent = "";
        const svgEl = svgElement(doc, pinIconSvg(isPinned(), doc));
        if (svgEl) icon.appendChild(svgEl);
      }
    }
  };
  (sidebar as any).__updatePinBtn = updatePinBtn;
  // Initial fill of the pin icon span (the createElement spec leaves it empty).
  updatePinBtn();

  // Mouse enter to expand, mouse leave to collapse (only when floating / unpinned)
  sidebar.addEventListener("mouseenter", (e: MouseEvent) => {
    clearLeaveTimer(doc);
    clearEdgeGraceTimer(doc);
    // A menu click keeps the expanded panel open until the pointer returns.
    // Merely moving away from the row/menu must not release this suppression.
    releaseDeferredContextMenuOnSidebarEnter(doc);
    if (isPinned() || isFloatingExpanded(doc)) return;
    // Auto-expand disabled: hovering the strip never expands VT — only the
    // pin button does (pinned panel).
    if (!isAutoExpandEnabled()) return;
    // Hovering the "home" (library) button or the header (pin button area)
    // must not auto-expand VT.
    if (isPointOverNoExpandZone(doc, e.clientX, e.clientY)) return;
    startHoverExpandTimer(doc);
  });

  // Track movement within the collapsed strip so the expand timer only runs
  // while the pointer is OFF the no-expand zones (home button / header):
  // entering the strip on one of them then sliding onto the tab icons starts
  // the countdown, and sliding back cancels it.
  sidebar.addEventListener("mousemove", (e: MouseEvent) => {
    if (isPinned() || isFloatingExpanded(doc)) return;
    if (!isAutoExpandEnabled()) return;
    if (isPointOverNoExpandZone(doc, e.clientX, e.clientY)) {
      clearHoverTimer(doc);
      return;
    }
    startHoverExpandTimer(doc);
  });

  // Minimal 16px strip: nothing else is visible, so the whole bar acts as
  // one big pin button — clicking it opens the pinned panel (and unpinning
  // returns to the minimal strip).
  sidebar.addEventListener("click", () => {
    if (!sidebar.classList.contains("vertical-tabs-sidebar-minimal")) return;
    togglePinned(doc);
  });

  sidebar.addEventListener("mouseleave", (e: MouseEvent) => {
    // Always clear pending expand timer so a quick mouse pass doesn't expand VT
    clearHoverTimer(doc);
    if (isPinned() || !isFloatingExpanded(doc)) return;
    if (
      isAutoExpandEnabled() &&
      isPointInRightEdgeGraceZone(doc, e.clientX, e.clientY)
    ) {
      startEdgeGraceTimer(doc);
      return;
    }
    clearEdgeGraceTimer(doc);
    if (isWaitingMouseMoveAfterInput(doc)) {
      setWaitMouseMoveAfterInput(doc, false);
      clearInputPositionListener(doc);
      // New mouse position is outside VT → schedule delayed collapse.
      if (!isMouseOverVt(doc, e.clientX, e.clientY)) {
        scheduleCollapse(doc);
      }
      return;
    }
    scheduleCollapse(doc);
  });

  // Keep the expanded panel open while the pointer rests just beyond its
  // resize edge, giving the user time to bring the pointer onto the handle.
  // Leaving the 5px zone starts the normal collapse delay again. Stored in
  // DocState so destroySidebar can unregister it.
  const edgeGraceMoveHandler = (e: MouseEvent) => {
    if (isPinned() || !isFloatingExpanded(doc) || !isAutoExpandEnabled())
      return;
    if (isPointInRightEdgeGraceZone(doc, e.clientX, e.clientY)) {
      startEdgeGraceTimer(doc);
      return;
    }
    if (getDocState(doc).edgeGraceTimer) {
      clearEdgeGraceTimer(doc);
      if (!isMouseOverVt(doc, e.clientX, e.clientY)) scheduleCollapse(doc);
    }
  };
  doc.addEventListener("mousemove", edgeGraceMoveHandler);
  getDocState(doc).docEdgeGraceMoveHandler = edgeGraceMoveHandler;

  // Create resize handle
  const resizeHandle = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  resizeHandle.className = RESIZE_HANDLE_CLASS;
  sidebar.appendChild(resizeHandle);

  // Drag-to-resize logic
  let startX = 0;
  let startWidth = 0;
  let previousDocumentCursor = "";
  let resizeOverlay: HTMLElement | null = null;
  let mouseCaptured = false;

  function releaseResizeMouseCapture(): void {
    if (!mouseCaptured) return;
    mouseCaptured = false;
    try {
      (
        resizeHandle as HTMLElement & { releaseCapture?: () => void }
      ).releaseCapture?.();
    } catch {
      // The window may already have released capture during shutdown.
    }
  }

  // A resize release can generate a click on whichever row is underneath the
  // pointer. That click is part of the resize gesture, not a tab activation.
  // Captured on the document, so it must be removed on destroy (and the same
  // `true` capture flag passed to removeEventListener).
  const resizeClickGuardHandler = (e: MouseEvent) => {
    const state = getDocState(doc);
    if (!state.suppressResizeClick) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    state.suppressResizeClick = false;
  };
  doc.addEventListener("click", resizeClickGuardHandler, true);
  getDocState(doc).docResizeClickGuardHandler = resizeClickGuardHandler;

  function onMouseMove(e: MouseEvent): void {
    // Reader documents are sandboxed, so the main-window cursor rule cannot
    // override PDF text-layer cursors. Re-scan in case a reader loaded mid-drag.
    setReaderResizeCursor(true);
    // Moving the resize pointer outside the sidebar fires mouseleave on the
    // panel. Keep the expanded panel alive for the whole drag; the pointer
    // position is still the source of truth for the live width below.
    clearLeaveTimer(doc);
    const delta = e.clientX - startX;
    const newWidth = startWidth + delta;
    const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, newWidth));
    sidebar.style.setProperty("--vt-expanded-width", `${clamped}px`);
    if (
      !isPinned() &&
      isFloatingExpanded(doc) &&
      isAutoExpandEnabled() &&
      isAutoExpandEmbeddedEnabled()
    ) {
      const target = findOrCreateWrapper(doc);
      if (target) {
        target.wrapper.style.width = `${clamped}px`;
        target.wrapper.style.minWidth = `${clamped}px`;
        target.wrapper.style.maxWidth = `${clamped}px`;
      }
    }
  }

  function onMouseUp(e: MouseEvent): void {
    resizeHandle.classList.remove("active");
    sidebar.classList.remove("vertical-tabs-sidebar-resizing");
    resizeOverlay?.remove();
    resizeOverlay = null;
    doc.removeEventListener("mousemove", onMouseMove);
    doc.removeEventListener("mouseup", onMouseUp);
    releaseResizeMouseCapture();
    getDocState(doc).resizing = false;
    getDocState(doc).suppressResizeClick = true;
    setReaderResizeCursor(false);
    dispatchVtEvent(doc, "vertical-tabs:resize-end");
    const rootElement = doc.documentElement as HTMLElement | null;
    if (rootElement) {
      rootElement.style.cursor = previousDocumentCursor;
      rootElement.classList.remove("vertical-tabs-resizing-cursor");
    }
    sidebar.style.cursor = "";
    // Keep the guard only through the native click generated by mouseup.
    setTimeout(() => {
      getDocState(doc).suppressResizeClick = false;
    }, 0);
    const finalWidth = sidebar.offsetWidth;
    saveWidth(finalWidth);
    sidebar.style.setProperty("--vt-content-opacity", "1");
    // Resume the normal hover policy only after the pointer is released. If
    // it was released outside the panel, schedule the usual delayed collapse;
    // releasing inside leaves the expanded panel open.
    if (!isPinned() && !isMouseOverVt(doc, e.clientX, e.clientY)) {
      scheduleCollapse(doc);
    }
  }

  resizeHandle.addEventListener("mousedown", (e: MouseEvent) => {
    e.preventDefault();
    startX = e.clientX;
    startWidth = sidebar.offsetWidth;
    getDocState(doc).resizing = true;
    setReaderResizeCursor(true);
    clearLeaveTimer(doc);
    // Gecko's mouse capture keeps this resize handle as the active pointer
    // target while dragging outside the Zotero window, so the resize cursor
    // and mouseup tracking remain active until the user releases the button.
    try {
      const captureHandle = resizeHandle as HTMLElement & {
        setCapture?: (retargetToElement?: boolean) => void;
      };
      if (captureHandle.setCapture) {
        captureHandle.setCapture(false);
        mouseCaptured = true;
      }
    } catch {
      // CSS cursor rules still cover the main and reader documents.
    }
    const root = doc.documentElement as HTMLElement | null;
    previousDocumentCursor = root?.style.cursor ?? "";
    if (root) {
      root.style.cursor = "col-resize";
      root.classList.add("vertical-tabs-resizing-cursor");
    }
    sidebar.style.cursor = "col-resize";
    dispatchVtEvent(doc, "vertical-tabs:resize-start");
    resizeHandle.classList.add("active");
    sidebar.classList.add("vertical-tabs-sidebar-resizing");
    resizeOverlay = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    resizeOverlay.className = "vertical-tabs-resize-overlay";
    sidebar.appendChild(resizeOverlay);
    doc.addEventListener("mousemove", onMouseMove);
    doc.addEventListener("mouseup", onMouseUp);
  });

  // Insert into the wrapper vbox inside #browser (before #tabs-deck)
  const target = findOrCreateWrapper(doc);
  if (target) {
    target.wrapper.appendChild(sidebar);
  } else {
    const pane = doc.getElementById("zotero-pane") || doc.body;
    if (pane) {
      pane.insertBefore(sidebar, pane.firstChild);
    }
  }

  attachWidthFadeTracker(sidebar, doc);

  const moreBtn = sidebar.querySelector(
    ".vertical-tabs-more-btn",
  ) as HTMLElement | null;
  if (moreBtn) {
    let hoverTimer: ReturnType<typeof setTimeout> | null = null;
    const trigger = () => {
      if (doc.getElementById("vertical-tabs-more-menu")) return;
      dispatchVtEvent(doc, "vertical-tabs:show-more-menu");
    };
    moreBtn.addEventListener("mouseenter", () => {
      if (hoverTimer) return;
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        trigger();
      }, 150);
    });
    moreBtn.addEventListener("mouseleave", () => {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    });
  }

  // Apply the current tab height preference to the sidebar.
  applyTabHeightStyle(doc);

  // Hide the categories scrollbar until the user actually scrolls.
  attachScrollbarAutoHide(doc);

  return sidebar;
}

function updatePinButtonVisual(doc: Document): void {
  const sidebar = getSidebar(doc);
  if (sidebar && (sidebar as any).__updatePinBtn) {
    (sidebar as any).__updatePinBtn();
  }
}

function startPinnedRefreshTimer(): void {
  if (_pinnedRefreshTimer) return;
  _pinnedRefreshTimer = setInterval(() => {
    // In-place time-label refresh so pinned VT's relative "last read" labels
    // stay current — a full re-render is no longer needed for this.
    dispatchTimeTick();
  }, PINNED_REFRESH_INTERVAL_MS);
}

function stopPinnedRefreshTimer(): void {
  if (!_pinnedRefreshTimer) return;
  clearInterval(_pinnedRefreshTimer);
  _pinnedRefreshTimer = null;
}

function togglePinned(doc: Document): void {
  const newPinned = !isPinned();
  // Mark BEFORE writing the pref: the pinned-pref observer syncs the change
  // to every window — the window where the user clicked is handled right
  // here (animated), so the observer must skip it (other windows snap,
  // unseen by the user).
  _pinToggleHandledDocs.add(doc);
  setPinned(newPinned);
  updatePinButtonVisual(doc);
  animatePinToggle(doc, newPinned, finishPinToggle);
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

function setWrapperAndSplitter(
  doc: Document,
  mode: "pinned" | "floating",
): void {
  const target = findOrCreateWrapper(doc);
  if (!target) return;
  const { wrapper, splitter } = target;
  const savedWidth = getSavedWidth();

  if (mode === "pinned") {
    wrapper.style.width = `${savedWidth}px`;
    wrapper.style.minWidth = `${MIN_WIDTH}px`;
    wrapper.style.maxWidth = `${MAX_WIDTH}px`;
    wrapper.removeAttribute("hidden");
    splitter.removeAttribute("hidden");
    splitter.style.display = "";
    setupWidthObserver(doc, wrapper);
  } else {
    const stripWidth = getCollapsedStripWidth();
    wrapper.style.width = `${stripWidth}px`;
    wrapper.style.minWidth = `${stripWidth}px`;
    wrapper.style.maxWidth = `${stripWidth}px`;
    wrapper.removeAttribute("hidden");
    splitter.setAttribute("hidden", "true");
    splitter.style.display = "none";
    clearWidthObserver(doc);
  }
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
  const embeddedAutoExpansion = isEmbeddedAutoExpansionEnabled();
  if (embeddedAutoExpansion && isExpandAnimating(doc)) {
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

  if (!isPinned() && embeddedAutoExpansion) {
    applyFloatingWrapperPresentation(doc);
  }
}

export function renderSidebarMode(doc: Document): HTMLElement | null {
  const globallyEnabled = Zotero.Prefs.get(
    `${PREF_NAMESPACE}.verticalTabs.enabled`,
    true,
  ) as boolean;
  if (!globallyEnabled) {
    destroySidebar(doc);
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

  const pinned = isPinned();
  const sidebar = getSidebar(doc) ?? createSidebar(doc);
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
    setResizeHandleVisible(doc, false);
    setWrapperAndSplitter(doc, "pinned");
    startPinnedRefreshTimer();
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
    stopPinnedRefreshTimer();
    stopDisplayRefreshTimer();
  }

  updatePinButtonVisual(doc);
  return sidebar;
}

/**
 * Legacy helper: show/hide the sidebar entirely.
 * In the new design this delegates to renderSidebarMode or destroySidebar.
 */
export function setSidebarVisibility(
  doc: Document,
  visible: boolean,
): HTMLElement | null {
  if (visible) {
    return renderSidebarMode(doc);
  } else {
    destroySidebar(doc);
    return null;
  }
}

export function destroySidebar(doc: Document): void {
  clearHoverTimer(doc);
  clearLeaveTimer(doc);
  clearInputPositionListener(doc);
  clearWidthObserver(doc);
  cancelPinAnimation(doc);
  cancelFloatingWrapperAnimation(doc);
  getDocState(doc).expandAnimationToken = null;
  setExpandAnimating(doc, false);
  stopPinnedRefreshTimer();
  stopDisplayRefreshTimer();
  setWaitMouseMoveAfterInput(doc, false);
  const state = getDocState(doc);
  if (state.searchDebounceTimer) {
    clearTimeout(state.searchDebounceTimer);
    state.searchDebounceTimer = null;
  }
  // Unregister the document-level listeners createSidebar registered (search
  // blur / edge-grace mousemove / resize click guard). Without this they
  // survive the destroy and every later re-init (VT disable → enable) stacks
  // another copy, keeping the detached sidebar DOM alive.
  if (state.docSearchBlurHandler) {
    doc.removeEventListener("mousedown", state.docSearchBlurHandler);
    state.docSearchBlurHandler = null;
  }
  if (state.docEdgeGraceMoveHandler) {
    doc.removeEventListener("mousemove", state.docEdgeGraceMoveHandler);
    state.docEdgeGraceMoveHandler = null;
  }
  if (state.docResizeClickGuardHandler) {
    doc.removeEventListener("click", state.docResizeClickGuardHandler, true);
    state.docResizeClickGuardHandler = null;
  }
  // Reset the hover/gesture flags: a dialog/menu/search focus left open when
  // the sidebar is destroyed would otherwise keep scheduleCollapse()
  // permanently suppressed after the next re-init. (waitMouseMoveAfterInput
  // is already reset above; timer/token/rAF fields keep their own cleanup.)
  setContextMenuOpen(doc, false);
  state.searchFocused = false;
  state.dialogOpen = false;
  state.resizing = false;
  state.suppressResizeClick = false;
  const sidebar = getSidebar(doc);
  if (sidebar) {
    if ((sidebar as any).__vtFadeCleanup) {
      (sidebar as any).__vtFadeCleanup();
    }
    sidebar.remove();
  }
  removeWrapper(doc);
  removeStyles(doc);
}

export { SIDEBAR_ID };
