/**
 * Post-drop foreground keeper for external drags coming from another Zotero
 * main window's main pane (item tree `zotero/item`, library-level rows or
 * collections/searches) into this window's sidebar.
 *
 * Uses the EXACT same detection and raise recipe as sidebar-tab cross-window
 * drag (`crossWindowDrag.ts`), which is verified to work on Windows:
 * - Foreground check: `Services.wm.getMostRecentWindow("navigator:browser") ===
 *   doc.defaultView`, falling back to `doc.hasFocus()`.
 * - Raise action: restore if minimized then `win.focus()`, only when B is not
 *   already foreground.
 * - Pre-raise during `dragover` while the cursor is over B (before drop), so B
 *   is already active by the time OLE `DoDragDrop` runs.
 * - Keep loop after consumed drop AND on source A `dragend`: immediate raise,
 *   then 0/120/300ms checks that re-focus B ONLY while source A holds foreground
 *   (never steals from external apps).
 *
 * All listeners are attached on each window's `window` object in CAPTURE phase
 * (runs before `document` capture, so internal stopPropagation cannot hide
 * them; also covers `dragover` dispatched in B while the cursor is inside B).
 */

import { SIDEBAR_ID } from "../render/styles";

const MAIN_PANE_DRAG_MIMES = new Set([
  "zotero/item",
  "zotero/collection",
  "zotero/search",
  "application/x-vt-library-entry",
]);

const WINDOW_RAISE_COOLDOWN_MS = 250;
const DROP_TO_DRAGEND_MAX_MS = 3000;

interface ExternalRaiseTrack {
  sourceDoc: Document;
  raisedDoc: Document | null;
  lastSwitchAt: number;
  targetDoc: Document | null;
  lastDropAt: number;
}

interface DocFocusGuard {
  cleanup: () => void;
}

const _guardsByDoc = new Map<Document, DocFocusGuard>();
const _keepTimersByTargetDoc = new Map<
  Document,
  Array<{ win: Window; id: number }>
>();

let _extTrack: ExternalRaiseTrack | null = null;
let _lastExternalDrop: {
  sourceDoc: Document | null;
  targetDoc: Document;
  at: number;
} | null = null;

function isWindowAlive(doc: Document | null | undefined): doc is Document {
  if (!doc) return false;
  const win = doc.defaultView as (Window & { closed?: boolean }) | null;
  if (!win) return false;
  try {
    return !win.closed && !!doc.documentElement?.isConnected;
  } catch {
    return false;
  }
}

/** Identical foreground detection to crossWindowDrag.isWindowInForeground. */
export function isWindowInForeground(
  doc: Document | null | undefined,
): boolean {
  if (!doc || !isWindowAlive(doc)) return false;
  const win = doc.defaultView as any;
  if (!win) return false;
  try {
    const recent = (globalThis as any)?.Services?.wm?.getMostRecentWindow?.(
      "navigator:browser",
    );
    if (recent) return recent === win;
  } catch {
    // Ignore window manager lookup failures.
  }
  try {
    return typeof doc.hasFocus === "function" ? doc.hasFocus() : false;
  } catch {
    return false;
  }
}

/** Identical raise action to crossWindowDrag.raiseWindowForDrag. */
export function raiseWindowToForeground(doc: Document): void {
  if (!isWindowAlive(doc)) return;
  if (isWindowInForeground(doc)) return;
  const win = doc.defaultView as any;
  if (!win) return;
  try {
    // Gecko windowState: STATE_NORMAL = 1, STATE_MINIMIZED = 2.
    if (typeof win.windowState === "number" && win.windowState === 2) {
      win.windowState = 1;
    }
  } catch {
    // Ignore windowState access errors.
  }
  try {
    if (typeof win.focus === "function") win.focus();
  } catch {
    // Ignore focus denial.
  }
}

/** Identical screen hit-test to crossWindowDrag.isScreenPointInWindow. */
function isScreenPointInWindow(
  doc: Document,
  screenX: number,
  screenY: number,
): boolean {
  if (
    !Number.isFinite(screenX) ||
    !Number.isFinite(screenY) ||
    (screenX === 0 && screenY === 0)
  ) {
    return false;
  }
  const win = doc.defaultView as any;
  if (!win) return false;
  const left =
    typeof win.mozOuterScreenX === "number"
      ? win.mozOuterScreenX
      : win.mozInnerScreenX;
  const top =
    typeof win.mozOuterScreenY === "number"
      ? win.mozOuterScreenY
      : win.mozInnerScreenY;
  const w =
    typeof win.outerWidth === "number" && win.outerWidth > 0
      ? win.outerWidth
      : win.innerWidth;
  const h =
    typeof win.outerHeight === "number" && win.outerHeight > 0
      ? win.outerHeight
      : win.innerHeight;
  if (
    typeof left !== "number" ||
    typeof top !== "number" ||
    !(w > 0) ||
    !(h > 0)
  ) {
    return false;
  }
  return (
    screenX >= left &&
    screenX <= left + w &&
    screenY >= top &&
    screenY <= top + h
  );
}

/** Mirror of crossWindowDrag.noteWindowRaisedForSession. */
function noteWindowRaisedForExternal(
  track: ExternalRaiseTrack,
  doc: Document | null,
): void {
  if (track.raisedDoc === doc) {
    // Already tracking this window; only re-raise if it somehow lost foreground.
    if (doc) raiseWindowToForeground(doc);
    return;
  }
  const now = Date.now();
  if (now - track.lastSwitchAt < WINDOW_RAISE_COOLDOWN_MS) return;
  track.lastSwitchAt = now;
  track.raisedDoc = doc;
  if (!doc) return;
  raiseWindowToForeground(doc);
}

function clearDropFocusTimers(docB: Document): void {
  const timers = _keepTimersByTargetDoc.get(docB);
  if (!timers) return;
  for (const t of timers) {
    try {
      t.win.clearTimeout(t.id);
    } catch {
      // Ignore.
    }
  }
  _keepTimersByTargetDoc.delete(docB);
}

function clearAllKeepTimers(): void {
  for (const doc of Array.from(_keepTimersByTargetDoc.keys())) {
    clearDropFocusTimers(doc);
  }
}

/**
 * Mirror of crossWindowDrag.keepTargetForegroundAfterDrop, parameterized with
 * the explicit source document A of the external drag.
 */
function keepExternalTargetForeground(
  docB: Document,
  sourceDocA: Document | null,
): void {
  if (!isWindowAlive(docB)) return;
  const winB = docB.defaultView;
  if (!winB) return;
  clearDropFocusTimers(docB);
  // Bring B forward immediately on a consumed drop as well as after OLE returns.
  raiseWindowToForeground(docB);
  const timers: Array<{ win: Window; id: number }> = [];
  for (const delay of [0, 120, 300]) {
    const id = winB.setTimeout(() => {
      const list = _keepTimersByTargetDoc.get(docB);
      if (list) {
        const idx = list.findIndex((t) => t.id === id);
        if (idx >= 0) list.splice(idx, 1);
      }
      if (!isWindowAlive(docB)) return;
      if (isWindowInForeground(docB)) return;
      // Only pull B back when source A reclaimed foreground (OLE return) — never
      // when the user switched to a third app.
      if (
        (sourceDocA && isWindowInForeground(sourceDocA)) ||
        (!sourceDocA && anyOtherZoteroWindowForeground(docB))
      ) {
        raiseWindowToForeground(docB);
      }
    }, delay);
    timers.push({ win: winB, id });
  }
  _keepTimersByTargetDoc.set(docB, timers);
}

function anyOtherZoteroWindowForeground(docB: Document): boolean {
  try {
    const mainWindows = ((Zotero as any).getMainWindows?.() ?? []) as any[];
    for (const w of mainWindows) {
      const d = (w?.document ?? w?.wrappedJSObject?.document) as
        | Document
        | undefined;
      if (d && d !== docB && isWindowInForeground(d)) return true;
    }
  } catch {
    // Ignore.
  }
  return false;
}

/**
 * Called by mainPaneDrop / libraryTabDrop when an external drop is consumed.
 */
export function keepWindowForegroundAfterExternalDrop(docB: Document): void {
  if (!isWindowAlive(docB)) return;
  const sourceDocA =
    _extTrack && _extTrack.sourceDoc !== docB ? _extTrack.sourceDoc : null;
  _lastExternalDrop = {
    sourceDoc: sourceDocA,
    targetDoc: docB,
    at: Date.now(),
  };
  keepExternalTargetForeground(docB, sourceDocA);
}

function isMainPaneDragDataTransfer(dt: DataTransfer | null): boolean {
  const types = dt?.types;
  if (!types) return false;
  try {
    for (const t of Array.from(types)) {
      if (MAIN_PANE_DRAG_MIMES.has(String(t).toLowerCase())) return true;
    }
  } catch {
    // Ignore protected DataTransfer errors.
  }
  return false;
}

function pointInSidebar(doc: Document, e: DragEvent): boolean {
  const sidebar = doc.getElementById(SIDEBAR_ID);
  if (!sidebar) return false;
  try {
    const target = e.target as Node | null;
    if (target) {
      const base = target.nodeType === 1 ? target : target.parentNode;
      if (base && sidebar.contains(base)) return true;
    }
  } catch {
    // Ignore target checks; fall back to geometry below.
  }
  const r = sidebar.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return (
    e.clientX >= r.left - 4 &&
    e.clientX <= r.right + 4 &&
    e.clientY >= r.top - 4 &&
    e.clientY <= r.bottom + 4
  );
}

function findOtherZoteroWindowAtPoint(
  excludeDoc: Document,
  screenX: number,
  screenY: number,
): Document | null {
  try {
    const mainWindows = ((Zotero as any).getMainWindows?.() ?? []) as any[];
    for (const w of mainWindows) {
      const d = (w?.document ?? w?.wrappedJSObject?.document) as
        | Document
        | undefined;
      if (!d || d === excludeDoc || !isWindowAlive(d)) continue;
      if (isScreenPointInWindow(d, screenX, screenY)) return d;
    }
  } catch {
    // Ignore.
  }
  return null;
}

/**
 * Install per-window source/target drag listeners on `window` capture phase.
 * Idempotent per document. Call from window init so BOTH source A and target B
 * run the exact same dragover/drop/dragend foreground dance as sidebar tabs.
 */
export function initExternalDropWindowFocus(doc: Document): void {
  if (_guardsByDoc.has(doc)) return;
  const win = doc.defaultView;
  if (!win) return;

  const onDragStart = (ev: Event) => {
    const e = ev as DragEvent;
    if (!isMainPaneDragDataTransfer(e.dataTransfer)) return;
    _extTrack = {
      sourceDoc: doc,
      raisedDoc: doc,
      lastSwitchAt: 0,
      targetDoc: null,
      lastDropAt: 0,
    };
    _lastExternalDrop = null;
  };

  // Runs on BOTH A (while cursor still over A) and B (once cursor enters B).
  const onDragOver = (ev: Event) => {
    const e = ev as DragEvent;
    const isMainPane = isMainPaneDragDataTransfer(e.dataTransfer);
    if (!isMainPane) return;
    if (!_extTrack) {
      _extTrack = {
        sourceDoc: doc,
        raisedDoc: doc,
        lastSwitchAt: 0,
        targetDoc: null,
        lastDropAt: 0,
      };
    }
    const track = _extTrack;
    // OS dispatches `dragover` ONLY to the topmost window under the pointer.
    // So if THIS window is source A, the pointer is genuinely over A's
    // uncovered area; if THIS window is B (any spot inside B, overlapping A or
    // not), the pointer is over B and A never receives dragover there.
    if (doc !== track.sourceDoc && isWindowAlive(doc)) {
      track.targetDoc = doc;
      noteWindowRaisedForExternal(track, doc);
      return;
    }
    if (isScreenPointInWindow(track.sourceDoc, e.screenX, e.screenY)) {
      noteWindowRaisedForExternal(track, track.sourceDoc);
    }
  };

  const onTargetDrop = (ev: Event) => {
    const e = ev as DragEvent;
    if (!isMainPaneDragDataTransfer(e.dataTransfer)) return;
    if (!pointInSidebar(doc, e)) return;
    const sourceDocA =
      _extTrack && _extTrack.sourceDoc !== doc ? _extTrack.sourceDoc : null;
    _lastExternalDrop = {
      sourceDoc: sourceDocA,
      targetDoc: doc,
      at: Date.now(),
    };
    if (_extTrack) _extTrack.lastDropAt = Date.now();
    keepExternalTargetForeground(doc, sourceDocA);
  };

  const onSourceDragEnd = (ev: Event) => {
    const e = ev as DragEvent;
    const now = Date.now();
    const track = _extTrack && _extTrack.sourceDoc === doc ? _extTrack : null;
    if (!track && !isMainPaneDragDataTransfer(e.dataTransfer)) return;

    // Resolve target B exactly like sidebar cross-window: prefer the window that
    // consumed drop within the last 3s, otherwise find window at dragend point.
    let docB: Document | null = null;
    if (
      _lastExternalDrop &&
      _lastExternalDrop.targetDoc !== doc &&
      now - _lastExternalDrop.at <= DROP_TO_DRAGEND_MAX_MS
    ) {
      docB = _lastExternalDrop.targetDoc;
    } else if (track?.targetDoc && track.lastDropAt > 0) {
      docB = track.targetDoc;
    } else {
      const candidate = findOtherZoteroWindowAtPoint(doc, e.screenX, e.screenY);
      if (candidate && !isScreenPointInWindow(doc, e.screenX, e.screenY)) {
        docB = candidate;
      }
    }

    if (track) _extTrack = null;
    if (!docB || docB === doc || !isWindowAlive(docB)) return;

    // Identical to crossWindowDrag.onSourceDragEnd: re-run keep after OLE loop
    // finishes returning foreground to A, and once more after A's own handlers.
    keepExternalTargetForeground(docB, doc);
    const winB = docB.defaultView;
    if (winB) {
      winB.setTimeout(() => {
        if (isWindowAlive(docB) && isWindowInForeground(doc)) {
          keepExternalTargetForeground(docB, doc);
        }
      }, 20);
    }
  };

  win.addEventListener("dragstart", onDragStart, true);
  win.addEventListener("dragover", onDragOver, true);
  win.addEventListener("drop", onTargetDrop, true);
  win.addEventListener("dragend", onSourceDragEnd, true);

  _guardsByDoc.set(doc, {
    cleanup: () => {
      win.removeEventListener("dragstart", onDragStart, true);
      win.removeEventListener("dragover", onDragOver, true);
      win.removeEventListener("drop", onTargetDrop, true);
      win.removeEventListener("dragend", onSourceDragEnd, true);
      clearAllKeepTimers();
      _extTrack = null;
    },
  });
}

export function destroyExternalDropWindowFocus(doc: Document): void {
  const guard = _guardsByDoc.get(doc);
  if (!guard) return;
  _guardsByDoc.delete(doc);
  guard.cleanup();
}
