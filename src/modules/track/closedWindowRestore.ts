/**
 * Restore manually closed main windows on the next Zotero restart, and provide
 * the "Dissolve Window" action that permanently closes a window without
 * restoring it (and without keeping its sidebar categories).
 *
 * Why a separate list instead of relying only on Zotero's `session.json`?
 * Zotero 11 intentionally removes a main window from `Session` state when the
 * user closes it via × (`ZoteroPane.destroy()` only keeps it in memory `_closed`
 * for in-session reopen, and closing the last window overwrites `_state.windows`
 * with just that window). So we persist closed-window `sessionState` snapshots
 * in `BVT-vertical-tabs.json` (`closedWindows`) and reopen the missing ones via
 * `Zotero.openMainWindow({ sessionState })` after the next startup's native
 * session restore has settled.
 */

import { getPref, setPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import { setDialogOpen } from "../sidebar/state";
import { fillDialogSurface } from "../ui/dialogSurface";
import { stopTracking } from "./itemTracker";
import {
  appendClosedWindowRecord,
  clearSavedWindowsExcept,
  deleteWindowLayoutRecords,
  scheduleSessionOrderSync,
  takeClosedWindowRecords,
  type VerticalTabsData,
} from "./dataStore";
import {
  buildClosedWindowOpenSessionState,
  getDocClaimedRecordID,
  isSessionStateOpenInMainWindows,
  isWindowDissolving,
  markWindowDissolving,
  scheduleZoteroSessionSave,
  getDocSyncWindowId,
} from "./windowSessionOrder";
import { notifySyncWindowRemoved } from "../sync/syncService";
import {
  installWindowInnerHTMLGuard,
  disarmWindowItemTreeUpdates,
} from "../core/dyingDocumentGuard";

const STARTUP_RESTORE_STARTED_KEY = Symbol.for(
  "bvt-vt-closed-windows-startup-restore-started",
);

function getCurrentProcessID(): number | undefined {
  try {
    const pid = (Services as any)?.appinfo?.processID;
    return typeof pid === "number" ? pid : undefined;
  } catch {
    return undefined;
  }
}

function getWindowRuntimeID(win: Window): string {
  try {
    const wid = (win as any).Zotero_Tabs?.windowID;
    return typeof wid === "string" ? wid : "";
  } catch {
    return "";
  }
}

/** Synchronously capture the window's tab/geometry/settings state before closeAll(). */
function captureWindowSessionState(win: Window): Record<string, any> | null {
  let state: any = null;
  try {
    state = (win as any).ZoteroPane?.getState?.() ?? null;
  } catch {
    state = null;
  }
  if (!state || !Array.isArray(state.tabs)) {
    try {
      const tabs =
        (win as any).Zotero_Tabs?.getState?.() ??
        (win as any).Zotero_Tabs?._tabs;
      if (Array.isArray(tabs) && tabs.length > 0) {
        state = { type: "pane", tabs };
      }
    } catch {
      state = null;
    }
  }
  if (!state || !Array.isArray(state.tabs) || state.tabs.length === 0) {
    return null;
  }
  try {
    return JSON.parse(JSON.stringify(state));
  } catch {
    return null;
  }
}

/**
 * Called synchronously at the very start of `onMainWindowUnload(win)` — inside
 * `ZoteroPane.destroy()` Zotero notifies plugin main-window-unload hooks BEFORE
 * `Zotero_Tabs.closeAll()`, so tabs and `ZoteroPane.getState()` are still intact.
 */
export function recordClosedWindowOnUnload(
  win: Window,
  layoutData?: VerticalTabsData,
): Promise<void> {
  try {
    if (isWindowDissolving(win)) return Promise.resolve();
    // Full application quit: Zotero saves all still-open windows into
    // session.json itself; only manual window closes need extra records.
    if ((Zotero as any).closing === true) return Promise.resolve();

    const windowID = getWindowRuntimeID(win);
    const processID = getCurrentProcessID();

    if (getPref("verticalTabs.restoreClosedWindows") === false) {
      // Manual close with restore disabled = permanent close. Delete this
      // window's tabs/categories from cross-device sync too (and drop its
      // local layout record by exact runtime IDs, without session-tab multiset
      // matching so an identical sibling window is never touched).
      notifySyncWindowRemoved(win);
      const recordIDs = [
        windowID,
        getDocClaimedRecordID(win.document),
      ].filter((id): id is string => !!id);
      return recordIDs.length
        ? deleteWindowLayoutRecords(recordIDs).catch(() => {})
        : Promise.resolve();
    }

    const sessionState = captureWindowSessionState(win);
    if (!sessionState) return Promise.resolve();

    const syncWindowId = getDocSyncWindowId(win.document);
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      closedAt: Date.now(),
      ...(processID !== undefined ? { processID } : {}),
      ...(windowID ? { recordWindowID: windowID } : {}),
      ...(syncWindowId ? { syncWindowId } : {}),
      sessionState,
      ...(layoutData
        ? { layoutData: JSON.parse(JSON.stringify(layoutData)) }
        : {}),
    };

    // Keep Zotero's own session.json fresh so it reflects the remaining open
    // windows (and `npm start`'s taskkill /f cannot resurrect stale panes).
    scheduleZoteroSessionSave(1500);
    // Remaining windows shift up by one position in Zotero's save order.
    scheduleSessionOrderSync(1800);
    return appendClosedWindowRecord(entry).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/** Restore windows closed in a PREVIOUS Zotero process, once per process. */
export function restoreClosedWindowsAtStartup(): void {
  const globalObj = globalThis as unknown as Record<symbol, boolean>;
  if (globalObj[STARTUP_RESTORE_STARTED_KEY]) return;
  globalObj[STARTUP_RESTORE_STARTED_KEY] = true;

  setTimeout(() => {
    void runClosedWindowRestoreAtStartup().catch(() => {});
  }, 2500);
}

async function runClosedWindowRestoreAtStartup(): Promise<void> {
  const enabled = getPref("verticalTabs.restoreClosedWindows") !== false;
  const currentPid = getCurrentProcessID();

  const entries = await takeClosedWindowRecords((entry) => {
    if (!enabled) return true; // Clear queued records when feature is disabled.
    // Entries closed earlier in THIS process are left queued for the next real
    // Zotero restart (e.g. the plugin was merely hot-reloaded).
    if (typeof entry.processID !== "number" || typeof currentPid !== "number") {
      return true;
    }
    return entry.processID !== currentPid;
  }).catch(() => []);

  if (!enabled) {
    // Restore was disabled while windows were sitting in the closed-window
    // queue: those windows will never be restored, so drop their sync records.
    for (const entry of entries) {
      if (entry.syncWindowId) notifySyncWindowRemoved(entry.syncWindowId);
    }
    return;
  }
  if (entries.length === 0) return;

  const openMainWindow = (Zotero as any).openMainWindow;
  if (typeof openMainWindow !== "function") return;

  entries.sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
  let openedAny = false;
  for (const entry of entries) {
    // Skip if Zotero's own session restore already brought this window back
    // (or the user reopened its tabs before quitting).
    if (isSessionStateOpenInMainWindows(entry.sessionState)) continue;

    const sessionState = buildClosedWindowOpenSessionState(
      entry.sessionState,
      entry.layoutData,
      entry.recordWindowID,
      entry.syncWindowId,
    );
    if (!sessionState) continue;

    try {
      openMainWindow.call(Zotero, { sessionState });
      openedAny = true;
    } catch (error) {
      try {
        Zotero.logError(error instanceof Error ? error : new Error(String(error)));
      } catch {
        // Ignore logging failure.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }

  if (openedAny) {
    // Persist the newly reopened panes into session.json once their tab restore
    // has settled (second pass covers slower PDF reader initialization).
    scheduleZoteroSessionSave(6000);
    scheduleSessionOrderSync(6500);
    setTimeout(() => scheduleZoteroSessionSave(0), 16000);
    setTimeout(() => scheduleSessionOrderSync(0), 16500);
  }
}

export function countLiveMainWindows(): number {
  try {
    return (Zotero.getMainWindows?.() ?? []).filter(
      (w: any) => w && !(w as any).closed,
    ).length;
  } catch {
    return 1;
  }
}

function resolveWindowForDoc(doc: Document): Window | undefined {
  const fromDoc = doc.defaultView as Window | null;
  if (fromDoc) return fromDoc;
  try {
    return (Zotero.getMainWindows() as Window[]).find(
      (w) => w.document === doc,
    );
  } catch {
    return undefined;
  }
}

/** Open the confirmation dialog for "解散本窗口" and dissolve on confirm. */
export async function promptDissolveMainWindow(doc: Document): Promise<void> {
  const win = resolveWindowForDoc(doc);
  if (!win || isWindowDissolving(win)) return;
  if (countLiveMainWindows() <= 1) return;
  if (getPref("verticalTabs.confirmDissolveWindow") === false) {
    await dissolveMainWindow(win);
    return;
  }

  setDialogOpen(doc, true);
  const dialogData: { [key: string]: any } = { dontAskAgain: false };

  const dialog = new ztoolkit.Dialog(2, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      properties: {
        textContent: getString("vertical-tabs-dissolve-window-confirm-message"),
      },
      styles: {
        padding: "4px 0",
        fontSize: "13px",
        lineHeight: "1.5",
        maxWidth: "360px",
      },
    })
    .addCell(
      1,
      0,
      {
        tag: "label",
        namespace: "html",
        styles: {
          display: "flex",
          alignItems: "center",
          gap: "6px",
          cursor: "pointer",
          margin: "6px 0 2px",
          fontSize: "13px",
        },
        children: [
          {
            tag: "input",
            namespace: "html",
            id: "vt-dissolve-dont-ask-checkbox",
            attributes: {
              type: "checkbox",
              "data-bind": "dontAskAgain",
              "data-prop": "checked",
            },
            styles: { margin: "0" },
          },
          {
            tag: "span",
            namespace: "html",
            properties: {
              textContent: getString("vertical-tabs-dont-ask-again"),
            },
          },
        ],
      },
      false,
    )
    .addButton(getString("vertical-tabs-confirm"), "confirm")
    .addButton(getString("vertical-tabs-cancel"), "cancel")
    .setDialogData(dialogData)
    .open(getString("vertical-tabs-dissolve-window-confirm-title"));

  dialogData.loadCallback = () => {
    fillDialogSurface(dialog.window.document);
  };

  try {
    await dialogData.unloadLock.promise;
  } finally {
    setDialogOpen(doc, false);
  }

  if (dialogData._lastButtonId !== "confirm") return;
  if (dialogData.dontAskAgain === true) {
    setPref("verticalTabs.confirmDissolveWindow", false);
  }
  if (isWindowDissolving(win)) return;
  // Another window may have been closed while the dialog was open.
  if (countLiveMainWindows() <= 1) return;

  await dissolveMainWindow(win);
}

async function dissolveMainWindow(win: Window): Promise<void> {
  // Mark BEFORE closing so:
  //  - recordClosedWindowOnUnload never records it into closedWindows;
  //  - categoryManager persist/writeDataForDoc become no-ops for this doc
  //    (Zotero's closeAll() during teardown cannot re-create its layout record);
  //  - BVT render guards treat win.document as closing and never write DOM to it.
  markWindowDissolving(win);
  // Arm DOM write guards and stop the window's React itemTree from enqueueing
  // innerHTML commits before win.close() tears down the document.
  installWindowInnerHTMLGuard(win);
  disarmWindowItemTreeUpdates(win);

  // Capture pure JS state snapshots synchronously BEFORE close (never read
  // win.document after win.close()).
  const recordIDs = [
    getWindowRuntimeID(win),
    getDocClaimedRecordID(win.document),
  ].filter((id): id is string => !!id);
  const closingSessionState = captureWindowSessionState(win) ?? undefined;
  const syncWindowId = getDocSyncWindowId(win.document);

  // Stop tracking before close (pure state/timer cleanup, no DOM writes).
  try {
    stopTracking(win.document);
  } catch {
    // Continue closing even if tracking teardown had nothing to stop.
  }

  // Close IMMEDIATELY like Zotero's native × button — do NOT `await` layout
  // deletion or run a sync upload while the window is still alive but marked
  // dissolving. Zotero then runs ZoteroPane.destroy() + closeAll() cleanly with
  // onMainWindowUnload doing only non-DOM listener/timer teardown.
  try {
    win.close();
  } catch {
    // Ignore if the window is already closing.
  }

  // Post-close bookkeeping: operates on the shared data file and the global
  // sync removal list only — never on the closing window's DOM.
  const removeLayoutPromise = deleteWindowLayoutRecords(
    recordIDs,
    closingSessionState,
  ).catch(() => {});

  // Dissolving permanently removes this window's tabs/categories from sync.
  if (syncWindowId) {
    try {
      notifySyncWindowRemoved(syncWindowId);
    } catch {
      // Sync bookkeeping must never block window dissolution.
    }
  }
  scheduleZoteroSessionSave(800);
  scheduleSessionOrderSync(1200);

  await removeLayoutPromise;
}

let deleteSavedWindowsRunning = false;

function getLiveMainWindowsList(): Window[] {
  try {
    return (Zotero.getMainWindows() as Window[]).filter(
      (w) => w && !(w as any).closed,
    );
  } catch {
    return [];
  }
}

/**
 * Pick the main window that last performed an action:
 * 1. If preferences is embedded in a main window, that window itself;
 * 2. Otherwise walk `window.opener` (the window that opened preferences);
 * 3. Otherwise the main window with the largest `ZoteroPane.lastActivated`
 *    (fallback: most recent window / first main window).
 */
function resolveKeepMainWindow(
  prefsWin: Window,
  mainWindows: Window[],
): Window {
  if (mainWindows.length === 1) return mainWindows[0];
  if (mainWindows.includes(prefsWin)) return prefsWin;

  let current: Window | null = prefsWin;
  for (let hop = 0; current && hop < 5; hop++) {
    if (mainWindows.includes(current)) return current;
    try {
      current = (current as any).opener ?? null;
    } catch {
      current = null;
    }
  }

  let best: Window | undefined;
  let bestActivated = -1;
  for (const w of mainWindows) {
    let activated = 0;
    try {
      activated = Number((w as any).ZoteroPane?.lastActivated) || 0;
    } catch {
      activated = 0;
    }
    if (activated > bestActivated) {
      bestActivated = activated;
      best = w;
    }
  }
  if (best) return best;

  try {
    const recent = (Services as any)?.wm?.getMostRecentWindow?.(
      "navigator:browser",
    );
    if (recent && mainWindows.includes(recent)) return recent;
  } catch {
    // Ignore window manager lookup failures.
  }
  return mainWindows[0];
}

/** Preferences action: dissolve all other windows and clear saved window records. */
export async function promptDeleteAllSavedWindows(
  prefsWin: Window,
): Promise<void> {
  if (deleteSavedWindowsRunning || prefsWin.closed) return;
  deleteSavedWindowsRunning = true;

  setDialogOpen(prefsWin.document, true);
  const dialogData: { [key: string]: any } = {};
  const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      properties: {
        textContent: getString(
          "vertical-tabs-delete-saved-windows-confirm-message",
        ),
      },
      styles: {
        padding: "4px 0",
        fontSize: "13px",
        lineHeight: "1.5",
        maxWidth: "380px",
      },
    })
    .addButton(getString("vertical-tabs-confirm"), "confirm")
    .addButton(getString("vertical-tabs-cancel"), "cancel")
    .setDialogData(dialogData)
    .open(getString("vertical-tabs-delete-saved-windows"));

  dialogData.loadCallback = () => {
    fillDialogSurface(dialog.window.document);
  };

  try {
    await dialogData.unloadLock.promise;
  } finally {
    setDialogOpen(prefsWin.document, false);
  }

  try {
    if (dialogData._lastButtonId !== "confirm") return;

    const mainWindows = getLiveMainWindowsList();
    if (mainWindows.length === 0) return;
    const keepWin = resolveKeepMainWindow(prefsWin, mainWindows);

    for (const w of mainWindows) {
      if (w === keepWin || (w as any).closed || isWindowDissolving(w)) {
        continue;
      }
      // Never close the last remaining window.
      if (countLiveMainWindows() <= 1) break;
      await dissolveMainWindow(w).catch(() => {});
    }

    const keepRecordIDs = keepWin.document
      ? [
          getWindowRuntimeID(keepWin),
          getDocClaimedRecordID(keepWin.document),
        ].filter((id): id is string => !!id)
      : [];
    await clearSavedWindowsExcept(keepRecordIDs).catch(() => {});

    scheduleZoteroSessionSave(600);
    scheduleSessionOrderSync(1000);
  } finally {
    deleteSavedWindowsRunning = false;
  }
}
