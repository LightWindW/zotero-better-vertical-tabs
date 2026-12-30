/**
 * Lazy initializer for vertical tabs.
 */
import { config } from "../../../package.json";
import {
  destroyCategoryManager,
  getData,
  initCategoryManager,
  cleanupStaleTabIds,
  restoreCategoriesAtStartup,
  forceReload,
  teardownCategoryManagerForClose,
} from "../track/categoryManager";
import { destroyHoverCard, initHoverCard } from "../ui/hoverCard";
import { getPopupColors } from "../render/popupStyleUtils";
import { syncLayeredShadowClass } from "../render/shadowPref";
import {
  destroyCategoryHoverCard,
  initCategoryHoverCard,
} from "../ui/categoryHoverCard";
import {
  destroyLibraryHoverCard,
  initLibraryHoverCard,
} from "../ui/libraryHoverCard";
import {
  destroySidebar,
  setSidebarVisibility,
  renderSidebarMode,
  isModeSwitchHandled,
  applyCollapsedStripPresentation,
  applyExpandCollapseAnimationPreference,
} from "../sidebar/sidebar";
import {
  getOpenedPDFs,
  refreshOpenedPDFs,
  scanOpenedTabs,
  startTracking,
  stopTracking,
  markStartupRestoreDone,
  applyLastReadTimesToOpenedPDFs,
  loadLastReadTimes,
  loadStartupReadTimeCandidates,
} from "../track/itemTracker";
import {
  subscribeToRenderEvents,
  unsubscribeFromRenderEvents,
  setupCategoryDarkMode,
  teardownCategoryDarkMode,
  destroySelectionEvents,
} from "../render/uiRenderer";
import { destroyTabSelection } from "../drag/multiSelect";
import { destroyMultiDrag } from "../drag/multiDrag";
import { destroyAutoClose, initAutoClose } from "../track/autoClose";
import {
  destroyReaderReleaseTimer,
  initReaderReleaseTimer,
} from "../track/readerReleaseTimer";
import { dispatchVtEvent } from "./events";
import {
  scheduleSessionOrderSync,
  syncWindowSessionOrder,
} from "../track/dataStore";
import {
  attachWindowSessionTracking,
  scheduleZoteroSessionSave,
  markDocWindowClosing,
} from "../track/windowSessionOrder";
import {
  installWindowInnerHTMLGuard,
  disarmWindowItemTreeUpdates,
} from "./dyingDocumentGuard";
import {
  clearHoverTimer,
  clearLeaveTimer,
  clearEdgeGraceTimer,
  clearInputPositionListener,
  clearWidthObserver,
  getDocState as getSidebarDocState,
} from "../sidebar/state";
import { initMainPaneDrop, destroyMainPaneDrop } from "../drag/mainPaneDrop";
import {
  initNewCategoryDrop,
  destroyNewCategoryDrop,
} from "../drag/newCategoryDrop";
import { destroyCategoryDragSource } from "../drag/categoryDragSource";
import { destroyCategoryGapPreview } from "../drag/categoryGapPreview";
import { destroyCategoryRelease } from "../drag/categoryRelease";
import { destroyPreviewState } from "../drag/dropPreview";
import { destroyCategoryPreviewState } from "../drag/categoryPreview";
import {
  applyNativeTabBarVisibility,
  destroyNativeTabBarToggle,
  setNativeTabBarHiddenAnimated,
  syncNativeTabBarLayout,
} from "../sidebar/nativeTabBarToggle";
import { initLibraryTabsSection } from "../sidebar/libraryTabsSection";
import {
  destroyLibraryTabDrop,
  initLibraryTabDrop,
} from "../drag/libraryTabDrop";
import {
  destroyCrossWindowDrag,
  initCrossWindowDrag,
} from "../drag/crossWindowDrag";
import { scheduleStartupUpdateCheck } from "../update/versionInfo";
import { destroyUpdateBadge, initUpdateBadge } from "../update/updateBadge";
import {
  destroyFeaturesBadge,
  initFeaturesBadge,
} from "../features/featuresBadge";
import { closeHelpDialog } from "../save/helpDialog";
import { closeImportDialog } from "../save/importCategoryDialog";
import { closeFeaturesDialog } from "../features/featuresDialog";
import { destroyToasts } from "../ui/toast";
import {
  destroyCrossDeviceSync,
  initCrossDeviceSync,
} from "../sync/syncService";

function vtLog(msg: string): void {
  Zotero.logError(new Error("[BVT] " + msg));
}

const WINDOW_STATE_KEY = Symbol.for(`${config.addonRef}-vertical-tabs-state`);
const PREF_NAMESPACE = config.prefsPrefix;

let _prefsObserverID: symbol | null = null;
let _showExtraObserverID: symbol | null = null;
let _pinnedObserverID: symbol | null = null;
let _autoExpandObserverID: symbol | null = null;
let _autoExpandEmbeddedObserverID: symbol | null = null;
let _expandCollapseAnimationObserverID: symbol | null = null;
let _compactStripObserverID: symbol | null = null;
let _nativeTabBarHiddenObserverID: symbol | null = null;
let _layeredShadowObserverID: symbol | null = null;

interface WindowState {
  initialized: boolean;
  visible: boolean;
  /**
   * Startup session-restore retry timers for THIS window. Tracked so
   * destroyVerticalTabs() can cancel them (they touch win.document), and kept
   * per-window so destroying one main window never cancels another window's
   * pending retries.
   */
  startupTimers?: Array<ReturnType<typeof setTimeout>>;
}

function getWindowState(win: Window): WindowState {
  const existing = (win as any)[WINDOW_STATE_KEY] as WindowState | undefined;
  if (existing) return existing;
  const state: WindowState = { initialized: false, visible: false };
  (win as any)[WINDOW_STATE_KEY] = state;
  return state;
}

export async function initVerticalTabs(
  win: _ZoteroTypes.MainWindow,
): Promise<void> {
  try {
    installWindowInnerHTMLGuard(win);
  } catch {
    // Best-effort safety net; install before the initialized early return.
  }
  const state = getWindowState(win);
  if (state.initialized) return;

  const enabled = Zotero.Prefs.get(
    `${PREF_NAMESPACE}.verticalTabs.enabled`,
    true,
  ) as boolean;
  const visible = enabled;

  // Apply native tab bar visibility BEFORE the async tab/PDF/category awaits
  // below — otherwise a hot reload leaves the native strip visible for the
  // whole async init window (onShutdown had restored it).
  applyNativeTabBarVisibility(win.document);

  // Track and scan THIS window first so per-window category restoration can
  // match saved layouts by their overlap with this window's open tabs.
  startTracking(win.document);
  attachWindowSessionTracking(win, () => {
    scheduleSessionOrderSync();
    scheduleZoteroSessionSave();
  });
  scheduleZoteroSessionSave(1500);
  await refreshOpenedPDFs(win.document);
  await initCategoryManager(win.document);
  loadStartupReadTimeCandidates(getData(win.document));

  // Categories only track currently open tabs; dormant/remembered slots have
  // been removed. Any leftover stale tabIds are cleaned up after Zotero finishes
  // restoring tabs (see retry loop below).

  initHoverCard(win.document);
  initCategoryHoverCard(win.document);
  initLibraryHoverCard(win.document);
  setupCategoryDarkMode(win.document);

  // Subscribe to render events BEFORE creating sidebar
  subscribeToRenderEvents(
    win.document,
    () => Promise.resolve(getData(win.document)),
    () => getOpenedPDFs(win.document),
    () => getData(win.document),
  );

  if (visible) {
    setSidebarVisibility(win.document, true);
  }

  state.initialized = true;
  state.visible = visible;

  // Register preference observer for enable/disable toggle
  if (!_prefsObserverID) {
    _prefsObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.enabled`,
      async (value: boolean) => {
        for (const w of Zotero.getMainWindows()) {
          const ws = getWindowState(w);
          if (!ws.initialized) continue;
          if (value) {
            // Re-enabling the sidebar stops and starts tracking without
            // rebuilding the category manager. Restore the persisted clocks
            // before scanning tabs; otherwise stopTracking() has cleared the
            // in-memory maps and every existing tab is stamped with Date.now.
            await forceReload(w.document);
            const persistedData = getData(w.document);
            loadLastReadTimes(persistedData.lastReadTimes ?? {});
            loadStartupReadTimeCandidates(persistedData);
            startTracking(w.document);
            setSidebarVisibility(w.document, true);
            initMainPaneDrop(w.document);
            initNewCategoryDrop(w.document);
            ws.visible = true;
            // Re-apply the hidden native tab bar; the upper library-tabs
            // section is always visible and mirrors all native library tabs.
            applyNativeTabBarVisibility(w.document);
            initLibraryTabsSection(w.document);
            initLibraryTabDrop(w.document);
            initCrossWindowDrag(w.document);
            // Re-scan existing tabs to re-inject reader VT
            await scanOpenedTabs(w.document);
            dispatchVtEvent(w.document, "vertical-tabs:visibility-changed", {
              visible: true,
            });
          } else {
            destroyMainPaneDrop(w.document);
            destroyNewCategoryDrop(w.document);
            destroyLibraryTabDrop(w.document);
            destroyCrossWindowDrag(w.document);
            destroyCategoryDragSource(w.document);
            destroyCategoryGapPreview(w.document);
            destroySelectionEvents(w.document);
            destroyTabSelection(w.document);
            destroyMultiDrag(w.document);
            stopTracking(w.document);
            // Force-restore the native tab bar so the user keeps a tab UI.
            destroyNativeTabBarToggle(w.document);
            destroySidebar(w.document);
            ws.visible = false;
          }
        }
      },
      true,
    );
  }

  // Register preference observer for showExtra toggle
  if (!_showExtraObserverID) {
    _showExtraObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.showExtra`,
      () => {
        for (const w of Zotero.getMainWindows()) {
          const ws = getWindowState(w);
          if (!ws.initialized) continue;
          dispatchVtEvent(w.document, "vertical-tabs:data-changed");
        }
      },
      true,
    );
  }

  // Pin state is per window (see renderMode.ts setPinned / togglePinned).
  // Do NOT register a global pinned pref observer that re-renders every window:
  // pinning in window A must leave window B's collapsed/expanded state alone.
  for (const w of Zotero.getMainWindows()) {
    if (getWindowState(w).initialized) {
      syncNativeTabBarLayout(w.document);
    }
  }

  // Register preference observers for the floating presentation:
  // autoExpand off + compactStrip on swaps the 35px icon strip for the 20px
  // minimal bar (and back), while autoExpandEmbedded controls whether a
  // hover-expanded sidebar reserves layout space. The `true` global flag is
  // required — the writers use absolute pref names; without it the observer
  // watches a double-prefixed ghost branch that never fires.
  const refreshCollapsedStrip = () => {
    for (const w of Zotero.getMainWindows()) {
      const ws = getWindowState(w);
      if (!ws.initialized || !ws.visible) continue;
      // The window where the user clicked the mode item animates itself —
      // applying here would snap the target width mid-animation.
      if (isModeSwitchHandled(w.document)) continue;
      applyCollapsedStripPresentation(w.document);
    }
  };
  if (!_autoExpandObserverID) {
    _autoExpandObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.autoExpand`,
      refreshCollapsedStrip,
      true,
    );
  }
  if (!_autoExpandEmbeddedObserverID) {
    _autoExpandEmbeddedObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.autoExpandEmbedded`,
      refreshCollapsedStrip,
      true,
    );
  }
  if (!_expandCollapseAnimationObserverID) {
    _expandCollapseAnimationObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.applyExpandCollapseAnimation`,
      () => {
        for (const w of Zotero.getMainWindows()) {
          const ws = getWindowState(w);
          if (!ws.initialized || !ws.visible) continue;
          applyExpandCollapseAnimationPreference(w.document);
        }
      },
      true,
    );
  }
  if (!_compactStripObserverID) {
    _compactStripObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.compactStrip`,
      refreshCollapsedStrip,
      true,
    );
  }
  if (!_nativeTabBarHiddenObserverID) {
    _nativeTabBarHiddenObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.nativeTabBarHidden`,
      (hidden: boolean) => {
        // Only applies while VT is enabled; a disabled plugin force-restores
        // the native tab strip (see destroyNativeTabBarToggle).
        const enabled = Zotero.Prefs.get(
          `${PREF_NAMESPACE}.verticalTabs.enabled`,
          true,
        ) as boolean;
        if (!enabled) return;
        for (const w of Zotero.getMainWindows()) {
          const ws = getWindowState(w);
          if (!ws.initialized) continue;
          setNativeTabBarHiddenAnimated(w.document, !!hidden);
        }
      },
      true,
    );
  }
  if (!_layeredShadowObserverID) {
    _layeredShadowObserverID = Zotero.Prefs.registerObserver(
      `${PREF_NAMESPACE}.verticalTabs.applyLayeredShadow`,
      () => {
        for (const w of Zotero.getMainWindows()) {
          const doc = w.document;
          syncLayeredShadowClass(doc);
          // Refresh an already-visible hover card immediately; drag cards and
          // newly opened menus/tooltips read the new shadow on next paint/open.
          const card = doc.getElementById(
            "vertical-tabs-hover-card",
          ) as HTMLElement | null;
          if (card) {
            card.style.boxShadow = getPopupColors(doc, "hover").shadow;
          }
        }
      },
      true,
    );
  }

  // Scan existing tabs (immediate attempt — clears and re-scans)
  await refreshOpenedPDFs(win.document);
  // Restore categories/order right away so the initial VT render already shows
  // the previous session's layout. Session restore may still be adding tabs, so
  // we run another restore on each retry and a final cleanup at the end.
  restoreCategoriesAtStartup(win.document);
  loadLastReadTimes(getData(win.document).lastReadTimes);
  applyLastReadTimesToOpenedPDFs(win.document);

  // Zotero can restore tabs later when a macOS main window is closed and
  // reopened while the application remains running. Keep matching persisted
  // category slots by itemId throughout the restore window, even when the
  // number of tabs has not changed (tab metadata may hydrate after discovery).
  const RETRY_DELAYS = [1000, 2500, 5000, 10000, 15000];
  // Keep the timer handles so destroyVerticalTabs() can cancel this window's
  // pending retries instead of letting them run against a destroyed document.
  const startupTimers: Array<ReturnType<typeof setTimeout>> = [];
  state.startupTimers = startupTimers;
  RETRY_DELAYS.forEach((delay, index) => {
    startupTimers.push(
      setTimeout(async () => {
        // scanOpenedTabs is asynchronous: Zotero may still be constructing the
        // reader/tab info when the retry fires. Wait for it before restoring
        // categories or marking startup complete, otherwise the late tabs are
        // classified as newly opened and lose their stored read time.
        loadStartupReadTimeCandidates(getData(win.document));
        await scanOpenedTabs(win.document);
        applyLastReadTimesToOpenedPDFs(win.document);
        // Retry unconditionally. A stable tab count does not mean the tabId ↔
        // itemId mapping is ready, and matching lets categories survive a
        // window close/reopen that assigns fresh tab IDs.
        restoreCategoriesAtStartup(win.document);
        loadLastReadTimes(getData(win.document).lastReadTimes);
        applyLastReadTimesToOpenedPDFs(win.document);
        dispatchVtEvent(win.document, "vertical-tabs:pdfs-changed");

        if (index === RETRY_DELAYS.length - 1) {
          // Once session restore is likely complete, do a final restore and mark
          // all subsequently opened tabs as "new" so they are never auto-restored.
          restoreCategoriesAtStartup(win.document);
          loadLastReadTimes(getData(win.document).lastReadTimes);
          applyLastReadTimesToOpenedPDFs(win.document);
          markStartupRestoreDone(win.document);
          cleanupStaleTabIds(win.document);
          initCrossDeviceSync(win.document);
        }
      }, delay),
    );
  });

  // Start auto-close timer if enabled
  initAutoClose();

  // Start PDF reader release timer if enabled
  initReaderReleaseTimer();

  // Enable dragging items from the main Zotero item pane into the VT sidebar.
  initMainPaneDrop(win.document);
  // Quick-create-category drop zone at the top of the sidebar (internal and
  // external drags). Registered after mainPaneDrop so its sidebar dragover
  // handler runs last within the same tick.
  initNewCategoryDrop(win.document);

  // Create the always visible upper library-tabs section (mirrors all Zotero
  // 11 library tabs); native tab bar visibility was already applied above.
  initLibraryTabsSection(win.document);
  initLibraryTabDrop(win.document);
  initCrossWindowDrag(win.document);

  // 新版本红点（读本地缓存）+ 启动后延迟检查（24h 节流，不阻塞启动）。
  initUpdateBadge(win.document);
  initFeaturesBadge(win.document);
  scheduleStartupUpdateCheck();

  // Trigger initial render
  dispatchVtEvent(win.document, "vertical-tabs:visibility-changed", {
    visible,
  });
}

/**
 * Window-unload teardown (`onMainWindowUnload`): runs synchronously INSIDE
 * ZoteroPane.destroy() right before Zotero_Tabs.closeAll().
 *
 * CRITICAL: never mutate this window's DOM, styles, classes, or native tab bar
 * here. The window is about to be destroyed wholesale by Gecko anyway, and any
 * DOM/layout mutation here (restoreNativeTabBar's layout sync, removeWrapper,
 * sidebar.remove(), style removal) schedules React itemTree re-renders that
 * execute after nsDocument teardown begins — crashing Zotero in xul.dll's
 * innerHTML XML fragment parser (NULL NodeInfoManager).
 * Only detach listeners, disconnect observers, cancel timers/rAF, and drop
 * per-doc JS state so nothing belonging to BVT fires on this document later.
 */
function teardownWindowOnClose(win: Window, state: any): void {
  const doc = win.document;
  markDocWindowClosing(doc);
  try {
    installWindowInnerHTMLGuard(win);
    disarmWindowItemTreeUpdates(win);
  } catch {
    // Ignore guard failures during close.
  }
  state.initialized = false;
  state.visible = false;

  if (state.startupTimers) {
    for (const timer of state.startupTimers) clearTimeout(timer);
    state.startupTimers = undefined;
  }

  try {
    unsubscribeFromRenderEvents(doc);
  } catch {}
  try {
    teardownCategoryManagerForClose(doc);
  } catch {}
  try {
    destroyNativeTabBarToggle(doc, false);
  } catch {}
  try {
    destroyCrossWindowDrag(doc);
  } catch {}
  try {
    destroySelectionEvents(doc);
  } catch {}
  try {
    stopTracking(doc);
  } catch {}
  try {
    destroyCrossDeviceSync(doc);
  } catch {}
  try {
    clearHoverTimer(doc);
  } catch {}
  try {
    clearLeaveTimer(doc);
  } catch {}
  try {
    clearEdgeGraceTimer(doc);
  } catch {}
  try {
    clearInputPositionListener(doc);
  } catch {}
  try {
    clearWidthObserver(doc);
  } catch {}
  try {
    const ss = getSidebarDocState(doc);
    if (ss.searchDebounceTimer) {
      clearTimeout(ss.searchDebounceTimer);
      ss.searchDebounceTimer = null;
    }
    if (ss.pinAnimRaf !== null && ss.pinAnimRaf !== undefined) {
      try {
        doc.defaultView?.cancelAnimationFrame(ss.pinAnimRaf);
      } catch {}
      ss.pinAnimRaf = null;
    }
    if (ss.wrapperAnimRaf !== null && ss.wrapperAnimRaf !== undefined) {
      try {
        doc.defaultView?.cancelAnimationFrame(ss.wrapperAnimRaf);
      } catch {}
      ss.wrapperAnimRaf = null;
    }
  } catch {}

  cleanupGlobalResourcesIfLastWindow(win);
}

function cleanupGlobalResourcesIfLastWindow(win: Window): void {
  const remaining = Zotero.getMainWindows().filter(
    (w) => w !== win && getWindowState(w).initialized,
  );
  if (remaining.length === 0) {
    destroyAutoClose();
    destroyReaderReleaseTimer();
    if (_prefsObserverID) {
      Zotero.Prefs.unregisterObserver(_prefsObserverID);
      _prefsObserverID = null;
    }
    if (_showExtraObserverID) {
      Zotero.Prefs.unregisterObserver(_showExtraObserverID);
      _showExtraObserverID = null;
    }
    if (_pinnedObserverID) {
      Zotero.Prefs.unregisterObserver(_pinnedObserverID);
      _pinnedObserverID = null;
    }
    if (_autoExpandObserverID) {
      Zotero.Prefs.unregisterObserver(_autoExpandObserverID);
      _autoExpandObserverID = null;
    }
    if (_autoExpandEmbeddedObserverID) {
      Zotero.Prefs.unregisterObserver(_autoExpandEmbeddedObserverID);
      _autoExpandEmbeddedObserverID = null;
    }
    if (_expandCollapseAnimationObserverID) {
      Zotero.Prefs.unregisterObserver(_expandCollapseAnimationObserverID);
      _expandCollapseAnimationObserverID = null;
    }
    if (_compactStripObserverID) {
      Zotero.Prefs.unregisterObserver(_compactStripObserverID);
      _compactStripObserverID = null;
    }
    if (_nativeTabBarHiddenObserverID) {
      Zotero.Prefs.unregisterObserver(_nativeTabBarHiddenObserverID);
      _nativeTabBarHiddenObserverID = null;
    }
    if (_layeredShadowObserverID) {
      Zotero.Prefs.unregisterObserver(_layeredShadowObserverID);
      _layeredShadowObserverID = null;
    }
  }
}

export function destroyVerticalTabs(
  win: Window,
  options?: { windowClosing?: boolean },
): void {
  const state = getWindowState(win);
  if (!state.initialized) return;

  if (options?.windowClosing) {
    teardownWindowOnClose(win, state);
    return;
  }

  destroyNativeTabBarToggle(win.document);
  destroyUpdateBadge(win.document);
  destroyFeaturesBadge(win.document);

  // Close plugin-owned overlays and toasts for this window before the sidebar
  // teardown: they hold window DOM plus document-level listeners (Esc /
  // outside-click / inline rename) and, in the toast case, pending timers.
  // Their close functions are idempotent and no-op when nothing is open.
  closeHelpDialog(win.document);
  closeImportDialog(win.document);
  closeFeaturesDialog(win.document);
  destroyToasts(win.document);
  destroyCrossDeviceSync(win.document);

  unsubscribeFromRenderEvents(win.document);
  destroyHoverCard(win.document);
  destroyCategoryHoverCard(win.document);
  destroyLibraryHoverCard(win.document);
  teardownCategoryDarkMode(win.document);
  destroyCategoryManager(win.document);
  destroyCrossWindowDrag(win.document);
  destroySidebar(win.document);
  destroyLibraryTabDrop(win.document);
  destroyMainPaneDrop(win.document);
  destroyNewCategoryDrop(win.document);
  destroyCategoryDragSource(win.document);
  destroyCategoryGapPreview(win.document);
  destroyCategoryRelease(win.document);
  destroySelectionEvents(win.document);
  destroyTabSelection(win.document);
  destroyMultiDrag(win.document);
  destroyPreviewState(win.document);
  destroyCategoryPreviewState(win.document);
  stopTracking(win.document);

  // Cancel this window's startup restore retries: they touch win.document and
  // must not fire after the window is destroyed.
  if (state.startupTimers) {
    for (const timer of state.startupTimers) clearTimeout(timer);
    state.startupTimers = undefined;
  }

  // Mark this window destroyed BEFORE computing `remaining`. During window
  // unload / plugin shutdown the closing window is still listed by
  // Zotero.getMainWindows(), so computing `remaining` first made it count
  // itself and the unregister block below was unreachable — the 7 pref
  // observers were never unregistered. With the flag cleared first, the LAST
  // window to be destroyed sees an empty list and unregisters them; while any
  // other initialized window remains, the observers are kept on purpose.
  state.initialized = false;
  state.visible = false;

  // Unregister global timers and prefs observers only if no windows remain
  // (also exclude `win` explicitly in case getMainWindows() still lists it).
  cleanupGlobalResourcesIfLastWindow(win);
}
