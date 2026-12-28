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

import { getPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import { setDialogOpen } from "../sidebar/state";
import { stopTracking } from "./itemTracker";
import {
  appendClosedWindowRecord,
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
} from "./windowSessionOrder";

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
    if (getPref("verticalTabs.restoreClosedWindows") === false) {
      return Promise.resolve();
    }
    // Full application quit: Zotero saves all still-open windows into
    // session.json itself; only manual window closes need extra records.
    if ((Zotero as any).closing === true) return Promise.resolve();

    const sessionState = captureWindowSessionState(win);
    if (!sessionState) return Promise.resolve();

    const windowID = getWindowRuntimeID(win);
    const processID = getCurrentProcessID();
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      closedAt: Date.now(),
      ...(processID !== undefined ? { processID } : {}),
      ...(windowID ? { recordWindowID: windowID } : {}),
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

  if (!enabled || entries.length === 0) return;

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

  setDialogOpen(doc, true);
  const dialogData: { [key: string]: any } = {};

  const dialog = new ztoolkit.Dialog(1, 1)
    .addCell(0, 0, {
      tag: "div",
      namespace: "html",
      properties: {
        textContent: getString("vertical-tabs-dissolve-window-confirm-message"),
      },
      styles: {
        padding: "8px 0",
        fontSize: "13px",
        lineHeight: "1.5",
        maxWidth: "360px",
      },
    })
    .addButton(getString("vertical-tabs-confirm"), "confirm")
    .addButton(getString("vertical-tabs-cancel"), "cancel")
    .setDialogData(dialogData)
    .open(getString("vertical-tabs-dissolve-window-confirm-title"));

  try {
    await dialogData.unloadLock.promise;
  } finally {
    setDialogOpen(doc, false);
  }

  if (dialogData._lastButtonId !== "confirm") return;
  if (isWindowDissolving(win)) return;
  // Another window may have been closed while the dialog was open.
  if (countLiveMainWindows() <= 1) return;

  await dissolveMainWindow(win);
}

async function dissolveMainWindow(win: Window): Promise<void> {
  // Mark BEFORE closing so:
  //  - recordClosedWindowOnUnload never records it into closedWindows;
  //  - categoryManager persist/writeDataForDoc become no-ops for this doc
  //    (Zotero's closeAll() during teardown cannot re-create its layout record).
  markWindowDissolving(win);
  try {
    stopTracking(win.document);
  } catch {
    // Continue closing even if tracking teardown had nothing to stop.
  }

  const recordIDs = [
    getWindowRuntimeID(win),
    getDocClaimedRecordID(win.document),
  ].filter((id): id is string => !!id);

  const closingSessionState = captureWindowSessionState(win) ?? undefined;
  await deleteWindowLayoutRecords(recordIDs, closingSessionState).catch(
    () => {},
  );

  try {
    win.close();
  } catch {
    // Ignore if the window is already closing.
  }
  scheduleZoteroSessionSave(800);
  scheduleSessionOrderSync(1200);
}
