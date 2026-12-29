import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { injectStyles, removeStyles, SIDEBAR_ID } from "../render/styles";
import { applyTabHeightStyle } from "../render/tabHeight";
import { attachScrollbarAutoHide } from "../render/scrollbarAutoHide";
import { dispatchVtEvent } from "../core/events";
import { isDarkMode } from "../render/colorUtils";
import {
  cloudIcon,
  moreIcon,
  pinFillIcon,
  pinIcon,
  svgElement,
} from "../ui/iconSvgs";
import { showSyncMenu } from "../sync/syncMenu";
import { isSyncIconVisible } from "../sync/syncPreferences";
import { setReaderResizeCursor } from "./readerResizeCursor";
import {
  attachWidthFadeTracker,
  animatePinToggle,
  applyFloatingWrapperPresentation,
  cancelFloatingWrapperAnimation,
  cancelPinAnimation,
  getCollapsedStripWidth,
  isAutoExpandEmbeddedEnabled,
  isAutoExpandEnabled,
  isPinned,
  scheduleCollapse,
  setExpandAnimating,
  startEdgeGraceTimer,
  startHoverExpandTimer,
  startDisplayRefreshTimer,
  stopDisplayRefreshTimer,
} from "./animation";
import {
  findOrCreateWrapper,
  getSidebar,
  MAX_WIDTH,
  MIN_WIDTH,
  removeWrapper,
  RESIZE_HANDLE_CLASS,
  setResizeHandleVisible,
} from "./elements";
import {
  isMouseOverVt,
  isPointInRightEdgeGraceZone,
  isPointOverNoExpandZone,
  registerSidebarModeDeps,
  renderSidebarMode,
  setupInputPositionListener,
  togglePinned,
} from "./renderMode";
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
import {
  resolveCollapsedPinGesture,
  resolveResizeGesture,
} from "./resizeGesture";
import { applyPinnedWidth, getPinnedMaxWidth, saveWidth } from "./width";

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

// Re-export the mode/pin surface (lazyInit, more-menu, preference script).
export {
  applyExpandCollapseAnimationPreference,
  getExpandMode,
  isModeSwitchHandled,
  isPinToggleHandled,
  renderSidebarMode,
  setExpandMode,
  setPinned,
} from "./renderMode";
export type { ExpandMode } from "./renderMode";

const PIN_BTN_CLASS = "vertical-tabs-pin-btn";
const PIN_ICON_CLASS = "vertical-tabs-pin-icon";
const DRAG_TOGGLE_ANIMATION_MS = 120;

interface ResizeGestureSession {
  mode: "pinned" | "auto";
  phase: "open" | "closed";
  lastOpenWidth: number;
  desiredWidth: number;
  startedCollapsed?: boolean;
}

function getIconColor(doc: Document): string {
  return isDarkMode(doc) ? "#A2A2A2" : "#6C6C6C";
}

function pinIconSvg(filled: boolean): string {
  // `currentColor` lets CSS light/dark rules recolor the pin icon live when
  // the theme switches, without rebuilding the SVG on every theme change.
  return filled ? pinFillIcon("currentColor") : pinIcon("currentColor");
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
                isPinned(doc) ? "vertical-tabs-unpin" : "vertical-tabs-pin",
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

  const header = sidebar.querySelector(".vertical-tabs-header");
  const moreButton = sidebar.querySelector(
    ".vertical-tabs-more-btn",
  ) as HTMLElement | null;
  if (header && moreButton) {
    const moreIconEl = svgElement(doc, moreIcon());
    if (moreIconEl) {
      moreButton.textContent = "";
      moreButton.appendChild(moreIconEl);
    }
    const syncButton = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLButtonElement;
    syncButton.className = "vertical-tabs-sync-btn";
    if (!isSyncIconVisible()) {
      syncButton.classList.add("vertical-tabs-sync-btn-hidden");
      syncButton.setAttribute("aria-hidden", "true");
      syncButton.tabIndex = -1;
    }
    syncButton.title = getString("vertical-tabs-sync-cloud");
    syncButton.setAttribute("aria-label", syncButton.title);
    const icon = svgElement(doc, cloudIcon(getIconColor(doc)));
    if (icon) syncButton.appendChild(icon);
    header.insertBefore(syncButton, moreButton);

    let hoverTimer: ReturnType<typeof setTimeout> | null = null;
    const openMenu = () => showSyncMenu(doc, syncButton);
    syncButton.addEventListener("mouseenter", () => {
      if (hoverTimer) return;
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        openMenu();
      }, 150);
    });
    syncButton.addEventListener("mouseleave", () => {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
    });
    syncButton.addEventListener("click", openMenu);
  }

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
      if (isPinned(doc)) return;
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
        isPinned(doc) ? "vertical-tabs-unpin" : "vertical-tabs-pin",
      );
      const icon = pinBtn.querySelector(
        `.${PIN_ICON_CLASS}`,
      ) as HTMLElement | null;
      if (icon) {
        // DOMParser insertion (not innerHTML) — Zotero's sanitizer strips
        // the svg xmlns with a console warning / flattens it without.
        icon.textContent = "";
        const svgEl = svgElement(doc, pinIconSvg(isPinned(doc)));
        if (svgEl) icon.appendChild(svgEl);
      }
    }
  };
  (sidebar as any).__updatePinBtn = updatePinBtn;
  // Initial fill of the pin icon span (the createElement spec leaves it empty).
  updatePinBtn();

  // Mouse enter to expand, mouse leave to collapse (only when floating / unpinned)
  sidebar.addEventListener("mouseenter", (e: MouseEvent) => {
    if (getDocState(doc).resizing) return;
    clearLeaveTimer(doc);
    clearEdgeGraceTimer(doc);
    // A menu click keeps the expanded panel open until the pointer returns.
    // Merely moving away from the row/menu must not release this suppression.
    releaseDeferredContextMenuOnSidebarEnter(doc);
    if (isPinned(doc) || isFloatingExpanded(doc)) return;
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
    if (getDocState(doc).resizing) {
      clearHoverTimer(doc);
      return;
    }
    if (isPinned(doc) || isFloatingExpanded(doc)) return;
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
    if (isPinned(doc) || !isFloatingExpanded(doc)) return;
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
    if (isPinned(doc) || !isFloatingExpanded(doc) || !isAutoExpandEnabled())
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
  function isResizeBlockedByMenu(): boolean {
    return [
      "vertical-tabs-item-menu",
      "vertical-tabs-context-menu",
      "vertical-tabs-more-menu",
      "vertical-tabs-sync-menu",
      "vt-reader-cat-menu",
    ].some((id) => !!doc.getElementById(id));
  }

  function isPointerOnMenu(target: EventTarget | null): boolean {
    const element = target as Element | null;
    return !!element?.closest?.(
      "[role='menu'], menupopup, popup, .vertical-tabs-more-menu, .vertical-tabs-context-menu, #vertical-tabs-item-menu, #vt-reader-cat-menu",
    );
  }

  function isResizeEdgePoint(x: number, y: number): boolean {
    if (isResizeBlockedByMenu()) return false;
    const rect = sidebar.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      x < rect.right - 3 ||
      x > rect.right + 6 ||
      y < rect.top ||
      y > rect.bottom
    )
      return false;
    if (isPinned(doc) || isFloatingExpanded(doc)) return true;
    if (!isAutoExpandEnabled()) return true;
    const rows = sidebar.querySelectorAll(
      ".vertical-tabs-header, .vertical-tabs-home-btn",
    ) as NodeListOf<HTMLElement>;
    for (let index = 0; index < rows.length; index++) {
      const bounds = rows[index].getBoundingClientRect();
      if (bounds.height > 0 && y >= bounds.top && y <= bounds.bottom)
        return true;
    }
    return false;
  }
  resizeHandle.addEventListener("mouseenter", () => {
    const wasOverHandle = sidebar.classList.contains(
      "vertical-tabs-sidebar-resize-handle-hover",
    );
    sidebar.classList.add("vertical-tabs-sidebar-resize-handle-hover");
    // Reuse the resize-start cleanup to dismiss any already visible card and
    // row highlight as soon as the pointer enters the resize affordance.
    if (!wasOverHandle) dispatchVtEvent(doc, "vertical-tabs:resize-start");
  });
  resizeHandle.addEventListener("mouseleave", () => {
    if (!getDocState(doc).resizing) {
      sidebar.classList.remove("vertical-tabs-sidebar-resize-handle-hover");
    }
  });

  // Drag-to-resize logic
  let startX = 0;
  let startWidth = 0;
  let resizeGesture: ResizeGestureSession | null = null;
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

  function applyResizeWidth(width: number): void {
    sidebar.style.setProperty("--vt-expanded-width", `${width}px`);
    if (isPinned(doc)) {
      const target = findOrCreateWrapper(doc);
      if (target) {
        applyPinnedWidth(target.wrapper, width);
        target.wrapper.style.maxWidth = `${getPinnedMaxWidth(doc, target.wrapper)}px`;
      }
    } else if (
      isFloatingExpanded(doc) &&
      isAutoExpandEnabled() &&
      isAutoExpandEmbeddedEnabled()
    ) {
      const target = findOrCreateWrapper(doc);
      if (target) {
        target.wrapper.style.width = `${width}px`;
        target.wrapper.style.minWidth = `${width}px`;
        target.wrapper.style.maxWidth = `${width}px`;
      }
    }
  }

  function finishAutoExpandedResize(width: number): void {
    const panel = getSidebar(doc);
    if (!panel) return;
    saveWidth(width);
    panel.style.width = "";
    panel.style.setProperty("--vt-expanded-width", `${width}px`);
    panel.style.setProperty("--vt-content-opacity", "1");
    panel.classList.remove("vertical-tabs-sidebar-minimal");
    panel.classList.add("vertical-tabs-sidebar-floating");
    panel.classList.add("vertical-tabs-sidebar-expanded");
    panel.classList.toggle(
      "vertical-tabs-sidebar-embedded-expanded",
      isAutoExpandEmbeddedEnabled(),
    );
    setFloatingExpanded(doc, true);
    setResizeHandleVisible(doc, true);
    if (getDocState(doc).resizing) {
      panel.classList.add("vertical-tabs-sidebar-resizing");
    }
    applyFloatingWrapperPresentation(doc);
    startDisplayRefreshTimer();
    setExpandAnimating(doc, false);
    dispatchVtEvent(doc, "vertical-tabs:expand-animation-complete", {});
    dispatchVtEvent(doc, "vertical-tabs:visibility-changed", { visible: true });
  }

  function beginDragCollapse(gesture: ResizeGestureSession): void {
    saveWidth(gesture.lastOpenWidth);
    applyResizeWidth(MIN_WIDTH);
    if (gesture.mode === "pinned") {
      togglePinned(doc, { durationMs: DRAG_TOGGLE_ANIMATION_MS });
      return;
    }

    animatePinToggle(
      doc,
      false,
      (finishedDoc) => {
        renderSidebarMode(finishedDoc);
        dispatchVtEvent(finishedDoc, "vertical-tabs:visibility-changed", {
          visible: false,
        });
      },
      {
        durationMs: DRAG_TOGGLE_ANIMATION_MS,
        targetWidth: () => getCollapsedStripWidth(doc),
      },
    );
  }

  function beginDragExpand(gesture: ResizeGestureSession): void {
    saveWidth(gesture.desiredWidth);
    if (gesture.mode === "pinned") {
      togglePinned(doc, {
        durationMs: DRAG_TOGGLE_ANIMATION_MS,
        targetWidth: () => gesture.desiredWidth,
        beforeFinish: () => saveWidth(gesture.desiredWidth),
      });
      return;
    }

    animatePinToggle(
      doc,
      true,
      () => finishAutoExpandedResize(gesture.desiredWidth),
      {
        durationMs: DRAG_TOGGLE_ANIMATION_MS,
        targetWidth: () => gesture.desiredWidth,
        wrapperTargetWidth: () =>
          isAutoExpandEmbeddedEnabled()
            ? gesture.desiredWidth
            : getCollapsedStripWidth(doc),
      },
    );
  }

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
    if (resizeGesture) {
      const gesture = resizeGesture;
      const target =
        gesture.mode === "pinned" || isPinned(doc)
          ? findOrCreateWrapper(doc)
          : null;
      const maxWidth = target
        ? getPinnedMaxWidth(doc, target.wrapper)
        : MAX_WIDTH;
      const action = gesture.startedCollapsed
        ? resolveCollapsedPinGesture(
            e.clientX - startX,
            MIN_WIDTH,
            maxWidth,
            getCollapsedStripWidth(doc),
          )
        : resolveResizeGesture(
            gesture.phase,
            newWidth,
            MIN_WIDTH,
            maxWidth,
            getCollapsedStripWidth(doc),
          );
      gesture.phase = action.phase;
      gesture.desiredWidth = action.width;

      if (action.type === "collapse") {
        beginDragCollapse(gesture);
        return;
      }
      if (action.type === "expand") {
        if (gesture.startedCollapsed) {
          startWidth = action.width;
          startX = e.clientX;
        }
        gesture.startedCollapsed = false;
        gesture.lastOpenWidth = action.width;
        beginDragExpand(gesture);
        return;
      }
      if (action.type === "resize") {
        gesture.lastOpenWidth = action.width;
        if (getDocState(doc).pinAnimRaf === null) {
          sidebar.classList.add("vertical-tabs-sidebar-resizing");
          applyResizeWidth(action.width);
        }
        return;
      }
      if (action.phase === "open" && getDocState(doc).pinAnimRaf === null) {
        sidebar.classList.add("vertical-tabs-sidebar-resizing");
        applyResizeWidth(MIN_WIDTH);
      }
      return;
    }

    const target = isPinned(doc) ? findOrCreateWrapper(doc) : null;
    const maxWidth = target
      ? getPinnedMaxWidth(doc, target.wrapper)
      : MAX_WIDTH;
    const clamped = Math.max(MIN_WIDTH, Math.min(maxWidth, newWidth));
    if (target) applyPinnedWidth(target.wrapper, clamped);
    sidebar.style.setProperty("--vt-expanded-width", `${clamped}px`);
    if (
      !isPinned(doc) &&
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
    const gesture = resizeGesture;
    if (getDocState(doc).pinAnimRaf === null) {
      sidebar.classList.remove("vertical-tabs-sidebar-resizing");
    }
    resizeOverlay?.remove();
    resizeOverlay = null;
    doc.removeEventListener("mousemove", onMouseMove);
    doc.removeEventListener("mouseup", onMouseUp);
    releaseResizeMouseCapture();
    getDocState(doc).resizing = false;
    const handleRect = resizeHandle.getBoundingClientRect();
    if (
      e.clientX < handleRect.left ||
      e.clientX > handleRect.right ||
      e.clientY < handleRect.top ||
      e.clientY > handleRect.bottom
    ) {
      sidebar.classList.remove("vertical-tabs-sidebar-resize-handle-hover");
    }
    resizeGesture = null;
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
    if (!gesture || gesture.phase === "open") {
      saveWidth(gesture?.desiredWidth ?? sidebar.offsetWidth);
      sidebar.style.setProperty("--vt-content-opacity", "1");
    }
    // Resume the normal hover policy only after the pointer is released. If
    // it was released outside the panel, schedule the usual delayed collapse;
    // releasing inside leaves the expanded panel open.
    if (
      (!gesture || gesture.phase === "open") &&
      !isPinned(doc) &&
      !isMouseOverVt(doc, e.clientX, e.clientY)
    ) {
      scheduleCollapse(doc);
    }
    if (
      gesture?.phase === "closed" &&
      !isPinned(doc) &&
      isAutoExpandEnabled() &&
      isMouseOverVt(doc, e.clientX, e.clientY) &&
      !isPointOverNoExpandZone(doc, e.clientX, e.clientY)
    ) {
      startHoverExpandTimer(doc);
    }
  }

  const onResizeMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0 || !isResizeEdgePoint(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    startX = Math.min(e.clientX, sidebar.getBoundingClientRect().right);
    startWidth = sidebar.offsetWidth;
    const pinned = isPinned(doc);
    resizeGesture =
      pinned || (isAutoExpandEnabled() && isFloatingExpanded(doc))
        ? {
            mode: pinned ? "pinned" : "auto",
            phase: "open",
            lastOpenWidth: startWidth,
            desiredWidth: startWidth,
          }
        : {
            mode: "pinned",
            phase: "closed",
            lastOpenWidth: MIN_WIDTH,
            desiredWidth: startWidth,
            startedCollapsed: true,
          };
    getDocState(doc).resizing = true;
    clearHoverTimer(doc);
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
  };
  resizeHandle.addEventListener("mousedown", onResizeMouseDown);

  // The sidebar clips overflow for its animated contents, so the wider
  // in-panel handle cannot extend past the splitter. Catch a small strip on
  // the splitter's right side at document capture phase and route it into the
  // same resize gesture.
  const resizeHitAreaHandler = (event: MouseEvent): void => {
    if (event.button !== 0 || getDocState(doc).resizing) return;
    if (isPointerOnMenu(event.target)) return;
    if (!isResizeEdgePoint(event.clientX, event.clientY)) return;
    onResizeMouseDown(event);
  };
  doc.addEventListener("mousedown", resizeHitAreaHandler, true);
  (sidebar as any).__vtResizeHitAreaHandler = resizeHitAreaHandler;
  const resizeHitAreaMoveHandler = (event: MouseEvent): void => {
    if (getDocState(doc).resizing) return;
    const overEdge =
      !isPointerOnMenu(event.target) &&
      isResizeEdgePoint(event.clientX, event.clientY);
    const wasOverEdge = sidebar.classList.contains(
      "vertical-tabs-sidebar-resize-handle-hover",
    );
    sidebar.classList.toggle(
      "vertical-tabs-sidebar-resize-handle-hover",
      overEdge,
    );
    if (!overEdge && isResizeBlockedByMenu()) {
      sidebar.classList.remove("vertical-tabs-sidebar-resize-handle-hover");
    }
    doc.documentElement?.classList.toggle(
      "vertical-tabs-resizing-cursor",
      overEdge,
    );
    if (overEdge) {
      clearLeaveTimer(doc);
      clearEdgeGraceTimer(doc);
      if (!wasOverEdge) dispatchVtEvent(doc, "vertical-tabs:resize-start");
    } else if (
      wasOverEdge &&
      !isMouseOverVt(doc, event.clientX, event.clientY)
    ) {
      scheduleCollapse(doc);
    }
  };
  doc.addEventListener("mousemove", resizeHitAreaMoveHandler, true);
  (sidebar as any).__vtResizeHitAreaMoveHandler = resizeHitAreaMoveHandler;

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
  const sidebar = getSidebar(doc);
  if (sidebar) {
    doc.removeEventListener(
      "mousedown",
      (sidebar as any).__vtResizeHitAreaHandler,
      true,
    );
    doc.removeEventListener(
      "mousemove",
      (sidebar as any).__vtResizeHitAreaMoveHandler,
      true,
    );
  }
  doc.documentElement?.classList.remove("vertical-tabs-resizing-cursor");
  clearHoverTimer(doc);
  clearLeaveTimer(doc);
  clearInputPositionListener(doc);
  clearWidthObserver(doc);
  cancelPinAnimation(doc);
  cancelFloatingWrapperAnimation(doc);
  getDocState(doc).expandAnimationToken = null;
  setExpandAnimating(doc, false);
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
  if (sidebar) {
    if ((sidebar as any).__vtFadeCleanup) {
      (sidebar as any).__vtFadeCleanup();
    }
    sidebar.remove();
  }
  removeWrapper(doc);
  removeStyles(doc);
  // Reset the reader-document resize cursor: a resize gesture interrupted by
  // VT disable/window close would otherwise leave `cursor: col-resize` in the
  // reader sandbox documents. Idempotent.
  setReaderResizeCursor(false);
}

// renderSidebarMode/destroySidebar live in different modules now (mode render
// vs DOM shell); wire the shell into renderMode once so it can avoid importing
// this module (cycle-free split).
registerSidebarModeDeps({ createSidebar, destroySidebar });

export { SIDEBAR_ID };
