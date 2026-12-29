/**
 * Zotero 11 multi-window session-order correspondence.
 *
 * Zotero's own session restore (`zoteroPane.js` / `session.js`) is strictly
 * positional:
 *  - `session.json` `_state.windows` is written as open panes sorted by
 *    `pane.lastActivated` ascending (least-recently activated first, most
 *    recently activated window LAST).
 *  - On startup the first main window consumes `_pendingPaneStates[0]`; the rest
 *    are opened in array order via `Zotero.openMainWindow({ sessionState })`, and
 *    each of those windows receives the EXACT `sessionState` object reference in
 *    `window.arguments[0].sessionState` (possibly boxed in `wrappedJSObject`).
 *
 * Because `_state.windows` is never mutated by `removePendingPaneState()` (that
 * only filters `_pendingPaneStates`), snapshotting `Session.state.windows` early
 * lets every restored window resolve its exact 0-based restore slot — even when
 * several windows open the exact same set of items.
 */

const SESSION_INDEX_KEY = Symbol.for("bvt-vt-session-restore-index");
const SESSION_FOCUS_HOOKED_KEY = Symbol.for("bvt-vt-session-focus-hooked");
const DISSOLVE_WINDOW_KEY = Symbol.for("bvt-vt-dissolve-window");
const DISSOLVE_DOC_KEY = Symbol.for("bvt-vt-dissolve-doc");
const CLAIMED_RECORD_ID_KEY = Symbol.for("bvt-vt-doc-claimed-record-id");
const SYNC_WINDOW_ID_KEY = Symbol.for("bvt-vt-doc-sync-window-id");

/** Custom non-session args attached by BVT when reopening a closed window. */
const RESTORED_LAYOUT_ARG = "__bvtLayoutData";
const SOURCE_RECORD_ARG = "__bvtSourceRecordWindowID";
const SYNC_WINDOW_ARG = "__bvtSyncWindowId";

let _startupSessionPanes: any[] | null = null;
let _sessionSaveTimer: ReturnType<typeof setTimeout> | null = null;

function getStartupSessionPanes(): any[] {
  if (_startupSessionPanes) return _startupSessionPanes;
  const session = (Zotero as any)?.Session;
  const windows = session?.state?.windows;
  if (Array.isArray(windows)) {
    _startupSessionPanes = windows.filter((x: any) => x && x.type === "pane");
  } else if (typeof session?.getPendingPaneStates === "function") {
    try {
      _startupSessionPanes = session.getPendingPaneStates() || [];
    } catch {
      _startupSessionPanes = [];
    }
  } else {
    _startupSessionPanes = [];
  }
  return _startupSessionPanes ?? [];
}

function getMainWindowsSafe(): Window[] {
  try {
    return (Zotero.getMainWindows?.() ?? []) as Window[];
  } catch {
    return [];
  }
}

function getWindowArgs(win: Window): Record<string, any> {
  let args: any = (win as any).arguments?.[0];
  if (args && args.wrappedJSObject) args = args.wrappedJSObject;
  return args && typeof args === "object" ? args : {};
}

function getSessionStateArg(win: Window): Record<string, any> {
  const sessionState = getWindowArgs(win).sessionState;
  return sessionState && typeof sessionState === "object" ? sessionState : {};
}

/** Layout data captured from a manually closed window, passed to its reopened window. */
export function getWindowRestoredLayoutData(win: Window): any | undefined {
  return getSessionStateArg(win)[RESTORED_LAYOUT_ARG];
}

export function getWindowRestoredSourceRecordID(win: Window): string | undefined {
  const value = getSessionStateArg(win)[SOURCE_RECORD_ARG];
  return typeof value === "string" && value ? value : undefined;
}

/** Stable cross-device identity for a main window's sidebar layout. */
export function getDocSyncWindowId(doc: Document): string | undefined {
  const value = (doc as any)[SYNC_WINDOW_ID_KEY];
  return typeof value === "string" && value ? value : undefined;
}

export function setDocSyncWindowId(
  doc: Document,
  syncWindowId: string | undefined,
): void {
  if (syncWindowId) (doc as any)[SYNC_WINDOW_ID_KEY] = syncWindowId;
  else delete (doc as any)[SYNC_WINDOW_ID_KEY];
}

export function getOrCreateDocSyncWindowId(doc: Document): string {
  const existing = getDocSyncWindowId(doc);
  if (existing) return existing;
  let id = "";
  try {
    id = crypto.randomUUID();
  } catch {
    id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
  setDocSyncWindowId(doc, id);
  return id;
}

export function getWindowRestoredSyncWindowId(
  win: Window,
): string | undefined {
  const value = getSessionStateArg(win)[SYNC_WINDOW_ARG];
  return typeof value === "string" && value ? value : undefined;
}

export function buildClosedWindowOpenSessionState(
  sessionState: any,
  layoutData: unknown,
  sourceRecordWindowID?: string,
  syncWindowId?: string,
): Record<string, any> | null {
  try {
    const cloned = JSON.parse(JSON.stringify(sessionState));
    if (layoutData !== undefined) {
      cloned[RESTORED_LAYOUT_ARG] = layoutData;
    }
    if (sourceRecordWindowID) {
      cloned[SOURCE_RECORD_ARG] = sourceRecordWindowID;
    }
    if (syncWindowId) {
      cloned[SYNC_WINDOW_ARG] = syncWindowId;
    }
    return cloned;
  } catch {
    return null;
  }
}

const CLOSING_WINDOW_DOC_KEY = Symbol.for("bvt-vt-window-closing-doc");

/**
 * Mark a document as belonging to a window that is closing/unloading (either
 * dissolved or closed via native ×). From this point on BVT renderers and
 * scheduled callbacks must NOT write to its DOM: Gecko has started tearing
 * down its nsDocument (releasing NodeInfoManager), and React's async
 * dangerouslySetInnerHTML / innerHTML updates on a dying XML document cause a
 * native xul.dll access violation.
 */
const _closingDocs = new WeakSet<object>();

function unwrapDoc(doc: Document): object {
  try {
    const cu = (globalThis as any).Components?.utils;
    if (cu?.waiveXrays) return cu.waiveXrays(doc) as object;
  } catch {
    // Fall back to the reference we already have.
  }
  return doc as unknown as object;
}

export function markDocWindowClosing(doc: Document): void {
  if (!doc) return;
  (doc as any)[CLOSING_WINDOW_DOC_KEY] = true;
  _closingDocs.add(unwrapDoc(doc));
  try {
    const real = (globalThis as any).Components?.utils?.waiveXrays?.(doc);
    if (real && real !== unwrapDoc(doc)) _closingDocs.add(real);
  } catch {
    // Ignore.
  }
}

export function isDocWindowClosing(doc: Document | null | undefined): boolean {
  if (!doc) return true;
  if ((doc as any)[CLOSING_WINDOW_DOC_KEY] === true) return true;
  if (_closingDocs.has(unwrapDoc(doc))) return true;
  try {
    return doc.defaultView?.closed === true;
  } catch {
    return true;
  }
}

/** Permanently mark a window as dissolving: never record or re-save its layout. */
export function markWindowDissolving(win: Window): void {
  (win as any)[DISSOLVE_WINDOW_KEY] = true;
  if (win.document) {
    (win.document as any)[DISSOLVE_DOC_KEY] = true;
    markDocWindowClosing(win.document);
  }
}

export function isWindowDissolving(win: Window): boolean {
  return (win as any)[DISSOLVE_WINDOW_KEY] === true;
}

export function isDocDissolving(doc: Document): boolean {
  return (doc as any)[DISSOLVE_DOC_KEY] === true;
}

export function setDocClaimedRecordID(
  doc: Document,
  recordID: string | undefined,
): void {
  if (recordID) (doc as any)[CLAIMED_RECORD_ID_KEY] = recordID;
  else delete (doc as any)[CLAIMED_RECORD_ID_KEY];
}

export function getDocClaimedRecordID(doc: Document): string | undefined {
  const value = (doc as any)[CLAIMED_RECORD_ID_KEY];
  return typeof value === "string" && value ? value : undefined;
}

function tabSignature(t: any): string {
  const type = String(t?.type ?? "").replace(/-unloaded$/, "");
  const itemID = t?.data?.itemID ?? 0;
  return `${type}:${itemID}`;
}

function buildTabMultiset(tabs: any[]): { keys: string[]; nonLibrary: number } {
  const keys = tabs.map(tabSignature).sort();
  const nonLibrary = tabs.filter((t) => (t?.data?.itemID ?? 0) > 0).length;
  return { keys, nonLibrary };
}

function multisetsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Whether a closed window's tab set is already open in one of the live main
 * windows (e.g. Zotero's native session restore already brought it back, or
 * the user reopened it manually). Bare library-only windows are never treated
 * as duplicates because every main window has one.
 */
export function isSessionStateOpenInMainWindows(sessionState: any): boolean {
  const targetTabs = sessionState?.tabs;
  if (!Array.isArray(targetTabs) || targetTabs.length === 0) return false;
  const target = buildTabMultiset(targetTabs);
  if (target.nonLibrary === 0) return false;

  let wins: Window[] = [];
  try {
    wins = (Zotero.getMainWindows?.() ?? []) as Window[];
  } catch {
    return false;
  }

  for (const w of wins) {
    if ((w as any).closed) continue;
    const candidates: any[] = [];
    const argTabs = getWindowArgs(w).sessionState?.tabs;
    if (Array.isArray(argTabs)) candidates.push(argTabs);
    try {
      const liveGetState = (w as any).Zotero_Tabs?.getState?.();
      if (Array.isArray(liveGetState)) candidates.push(liveGetState);
      else if (Array.isArray((w as any).Zotero_Tabs?._tabs)) {
        candidates.push((w as any).Zotero_Tabs._tabs);
      }
    } catch {
      // Ignore tab bar still initializing.
    }

    for (const tabs of candidates) {
      const candidate = buildTabMultiset(tabs);
      if (
        candidate.nonLibrary > 0 &&
        multisetsEqual(candidate.keys, target.keys)
      ) {
        return true;
      }
    }
  }
  return false;
}

function sameSessionTabs(a: any, b: any): boolean {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    const ta = a[i];
    const tb = b[i];
    const typeA = String(ta?.type ?? "").replace(/-unloaded$/, "");
    const typeB = String(tb?.type ?? "").replace(/-unloaded$/, "");
    if (
      typeA !== typeB ||
      (ta?.data?.itemID ?? null) !== (tb?.data?.itemID ?? null) ||
      !!ta?.selected !== !!tb?.selected
    ) {
      return false;
    }
  }
  return true;
}

function getWindowLiveItemIds(win: Window): Set<number> {
  const ids = new Set<number>();
  try {
    const tabs = (win as any).Zotero_Tabs?._tabs;
    if (Array.isArray(tabs)) {
      for (const t of tabs) {
        const itemId = t?.data?.itemID;
        if (typeof itemId === "number" && itemId > 0) ids.add(itemId);
      }
    }
  } catch {
    // Ignore partially constructed tab bars during window startup.
  }
  return ids;
}

function getPaneItemIds(paneState: any): Set<number> {
  const ids = new Set<number>();
  const tabs = paneState?.tabs;
  if (Array.isArray(tabs)) {
    for (const t of tabs) {
      const itemId = t?.data?.itemID;
      if (typeof itemId === "number" && itemId > 0) ids.add(itemId);
    }
  }
  return ids;
}

/**
 * Assign (and cache on the Window object via Symbol.for) the exact startup
 * session-restore slot index for every known main window. Synchronous and
 * idempotent, so async init completion order across windows never matters.
 */
function ensureSessionIndicesAssigned(): void {
  const panes = getStartupSessionPanes();
  if (panes.length === 0) return;
  const wins = getMainWindowsSafe();
  if (wins.length === 0) return;

  const claimed = new Set<number>();
  for (const w of wins) {
    const existing = (w as any)[SESSION_INDEX_KEY];
    if (typeof existing === "number" && existing >= 0 && existing < panes.length) {
      claimed.add(existing);
    }
  }

  // Pass 1: secondary windows restored via openMainWindow({ sessionState })
  // carry the exact object reference in window.arguments[0].
  for (const w of wins) {
    const cached = (w as any)[SESSION_INDEX_KEY];
    if (typeof cached === "number") continue;
    const sessionState = getWindowArgs(w).sessionState;
    if (!sessionState || typeof sessionState !== "object") continue;

    let idx = panes.indexOf(sessionState);
    if (idx >= 0 && claimed.has(idx)) idx = -1;
    if (idx < 0) {
      idx = panes.findIndex(
        (p, i) => !claimed.has(i) && sameSessionTabs(p?.tabs, sessionState.tabs),
      );
    }
    if (idx >= 0 && !claimed.has(idx)) {
      (w as any)[SESSION_INDEX_KEY] = idx;
      claimed.add(idx);
    }
  }

  // Pass 2: window #1 consumed _pendingPaneStates[0] directly and therefore
  // has no args.sessionState. Match by open itemId overlap, with the primary
  // window getting the first unclaimed slot (normally 0) at startup.
  for (const w of wins) {
    const cached = (w as any)[SESSION_INDEX_KEY];
    if (typeof cached === "number") continue;
    const unclaimedIndices = panes
      .map((_, i) => i)
      .filter((i) => !claimed.has(i));
    if (unclaimedIndices.length === 0) break;

    const liveIds = getWindowLiveItemIds(w);
    let bestIdx = -1;
    let bestScore = 0;
    for (const i of unclaimedIndices) {
      const paneIds = getPaneItemIds(panes[i]);
      let score = 0;
      for (const id of paneIds) if (liveIds.has(id)) score++;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    const isPrimaryWindow = wins[0] === w;
    const firstUnclaimed = unclaimedIndices[0];
    if (bestScore > 0 && bestIdx >= 0) {
      (w as any)[SESSION_INDEX_KEY] = bestIdx;
      claimed.add(bestIdx);
    } else if (isPrimaryWindow && firstUnclaimed === 0) {
      // First window may still have only its initial library tab (itemId 0).
      (w as any)[SESSION_INDEX_KEY] = firstUnclaimed;
      claimed.add(firstUnclaimed);
    }
  }
}

/**
 * Startup restore slot index (0-based position in `session.json` `_state.windows`
 * pane list) for a main window. Returns undefined for windows opened manually
 * later that have no session slot to restore.
 */
export function getWindowSessionRestoreIndex(
  win: Window,
): number | undefined {
  // Windows reopened from BVT's closed-window store carry their own exact
  // layoutData and do not consume a Zotero session.json pane slot.
  if (getWindowRestoredLayoutData(win) !== undefined) return undefined;
  ensureSessionIndicesAssigned();
  const cached = (win as any)[SESSION_INDEX_KEY];
  return typeof cached === "number" ? cached : undefined;
}

/**
 * Position this window WOULD occupy in Zotero's NEXT `session.json` write:
 * `Zotero.getZoteroPanes().sort((a, b) => a.lastActivated - b.lastActivated)`
 * (exactly the comparator and array source used by `Zotero.Session.save()`).
 */
export function getCurrentSessionOrderIndex(
  win: Window,
): number | undefined {
  try {
    const getPanes = (Zotero as any).getZoteroPanes;
    const ownPane = (win as any).ZoteroPane;
    if (typeof getPanes === "function" && ownPane) {
      const panes = (getPanes.call(Zotero) || []).slice();
      panes.sort(
        (a: any, b: any) => (a.lastActivated ?? 0) - (b.lastActivated ?? 0),
      );
      const idx = panes.indexOf(ownPane);
      return idx >= 0 ? idx : undefined;
    }
    const wins = getMainWindowsSafe().slice();
    wins.sort(
      (a, b) =>
        ((a as any).ZoteroPane?.lastActivated ?? 0) -
        ((b as any).ZoteroPane?.lastActivated ?? 0),
    );
    const idx = wins.indexOf(win);
    return idx >= 0 ? idx : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Flush Zotero's own session.json promptly (debounced). Zotero's default
 * Session.save debounce is 5 minutes and `npm start` kills Zotero with
 * `taskkill /f`, which skips saveFinalState() on quit. Keeping session.json
 * fresh lets a force-killed dev instance still restore all open windows.
 */
export function scheduleZoteroSessionSave(delayMs = 2000): void {
  if (typeof (Zotero as any)?.Session?.save !== "function") return;
  if (_sessionSaveTimer) clearTimeout(_sessionSaveTimer);
  _sessionSaveTimer = setTimeout(() => {
    _sessionSaveTimer = null;
    try {
      const session = (Zotero as any).Session;
      if (session && typeof session.save === "function") {
        void session.save();
      }
    } catch {
      // Never let session bookkeeping break tab tracking.
    }
  }, delayMs);
}

/**
 * Attach a focus listener on `win` (once per Window, cleaned up by GC when the
 * window closes) so both our sessionIndex order and Zotero's session.json stay
 * up to date whenever the user switches to a window.
 */
export function attachWindowSessionTracking(
  win: Window,
  onFocus: () => void,
): void {
  if ((win as any)[SESSION_FOCUS_HOOKED_KEY]) return;
  (win as any)[SESSION_FOCUS_HOOKED_KEY] = true;
  win.addEventListener("focus", onFocus, { passive: true });
}

/** Eagerly snapshot `Session.state.windows` before any session save replaces it. */
export function captureStartupSessionSnapshot(): void {
  getStartupSessionPanes();
}
