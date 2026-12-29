/**
 * Drag source for library-level rows in Zotero's main-pane collection tree.
 *
 * Zotero only makes collections / saved searches natively draggable, and its
 * `collectionTree` re-render writes `draggable="false"` back onto library-level
 * rows on every selection/state update. This module:
 *   1. keeps every eligible library-level row `draggable="true"` via a
 *      MutationObserver (guarded writes so there is no observer feedback loop)
 *      plus a mousedown fast-path,
 *   2. on dragstart (bubble phase, AFTER Zotero's own row handler), serialises
 *      `{ treeViewID, title, icon }` (or an array of them when several library
 *      rows are dragged together) into `LIBRARY_ENTRY_TRANSFER_TYPE`, which
 *      libraryTabDrop.ts turns into library tab(s) in whichever window's
 *      library-tabs section receives the drop (same window or cross-window).
 *
 * The MIME is treated as a library-section drag by `isLibraryTabDrag`, so other
 * sidebar regions never accept the drop, never show item previews, and never
 * open the "New Category" zone.
 */

import { LIBRARY_ENTRY_TRANSFER_TYPE } from "../sidebar/libraryTabsSection";

const BINDINGS_KEY = "__vtLibraryRowDragSource";
const ROW_ID_RE = /-row-(\d+)$/;
const ROW_SELECTOR =
  '.zotero-collections-tree .row, [id^="zotero-collections-tree"] .row';
const APPLY_DEBOUNCE_MS = 16;

/** Row types that open a standalone library tab view. */
const ELIGIBLE_ROW_TYPES = new Set([
  "library",
  "group",
  "feed",
  "recentlyRead",
  "publications",
  "duplicates",
  "unfiled",
  "retracted",
  "trash",
]);

interface LibraryRowDragBindings {
  onMouseDown: (e: Event) => void;
  onDragStart: (e: Event) => void;
  observer: MutationObserver | null;
  applyTimer: number | undefined;
}

interface LibraryEntryPayload {
  treeViewID: string;
  title: string;
  icon: string | null;
}

function findCollectionRow(target: EventTarget | null): HTMLElement | null {
  const el = target as Element | null;
  if (!el || typeof el.closest !== "function") return null;
  const row = el.closest(ROW_SELECTOR) as HTMLElement | null;
  if (!row || !ROW_ID_RE.test(row.id)) return null;
  return row;
}

function getCollectionsView(doc: Document): any {
  const win = doc.defaultView as any;
  return win?.ZoteroPane?.collectionsView ?? win?.ZoteroPane_Local?.collectionsView;
}

function resolveRowIndex(rowEl: HTMLElement): number | null {
  const match = ROW_ID_RE.exec(rowEl.id);
  if (!match) return null;
  const index = Number(match[1]);
  return Number.isInteger(index) && index >= 0 ? index : null;
}

function buildPayloadForRow(
  view: any,
  row: any,
  index: number,
): LibraryEntryPayload | null {
  if (!row || !ELIGIBLE_ROW_TYPES.has(String(row.type ?? ""))) return null;
  let treeViewID = "";
  try {
    treeViewID = String(row.id ?? "");
  } catch {
    return null;
  }
  if (!treeViewID) return null;
  let title = "";
  try {
    title = typeof row.getName === "function" ? String(row.getName() ?? "") : "";
  } catch {
    title = "";
  }
  let icon: string | null = null;
  try {
    icon =
      typeof view.getIconName === "function"
        ? (view.getIconName(index) ?? null)
        : null;
  } catch {
    icon = null;
  }
  return { treeViewID, title, icon };
}

function resolveEntry(
  doc: Document,
  rowEl: HTMLElement,
): LibraryEntryPayload | null {
  const view = getCollectionsView(doc);
  if (!view || typeof view.getRow !== "function") return null;
  const index = resolveRowIndex(rowEl);
  if (index === null) return null;
  try {
    return buildPayloadForRow(view, view.getRow(index), index);
  } catch {
    return null;
  }
}

/**
 * Collect every library-level row participating in this drag (supports
 * multi-selected library-level rows via TreeView's `_dragIndices` when all
 * dragged rows are eligible; otherwise falls back to the origin row alone).
 */
function collectDraggedEntries(
  doc: Document,
  originRowEl: HTMLElement,
): LibraryEntryPayload[] {
  const view = getCollectionsView(doc);
  const originEntry = resolveEntry(doc, originRowEl);
  if (!originEntry || !view || typeof view.getRow !== "function") {
    return originEntry ? [originEntry] : [];
  }
  const originIndex = resolveRowIndex(originRowEl);
  const dragIndices: unknown = view._dragIndices;
  if (
    Array.isArray(dragIndices) &&
    dragIndices.length > 1 &&
    typeof originIndex === "number" &&
    dragIndices.includes(originIndex)
  ) {
    const out: LibraryEntryPayload[] = [];
    const seen = new Set<string>();
    for (const rawIdx of dragIndices) {
      const idx = Number(rawIdx);
      if (!Number.isInteger(idx) || idx < 0) continue;
      try {
        const payload = buildPayloadForRow(view, view.getRow(idx), idx);
        if (!payload || seen.has(payload.treeViewID)) continue;
        seen.add(payload.treeViewID);
        out.push(payload);
      } catch {
        // Skip rows removed mid-drag.
      }
    }
    if (out.length > 1) return out;
  }
  return [originEntry];
}

/** Set `draggable="true"` on all currently rendered eligible library rows. */
function applyDraggableToRows(doc: Document): void {
  if (!doc.documentElement) return;
  const rows = doc.querySelectorAll<HTMLElement>(ROW_SELECTOR);
  for (const rowEl of Array.from<HTMLElement>(rows)) {
    if (rowEl.getAttribute("draggable") === "true") continue;
    if (!resolveEntry(doc, rowEl)) continue;
    rowEl.setAttribute("draggable", "true");
  }
}

function scheduleApplyDraggable(doc: Document, bindings: LibraryRowDragBindings): void {
  const win = doc.defaultView;
  if (!win || bindings.applyTimer !== undefined) return;
  bindings.applyTimer = win.setTimeout(() => {
    bindings.applyTimer = undefined;
    applyDraggableToRows(doc);
  }, APPLY_DEBOUNCE_MS);
}

export function initLibraryRowDragSource(doc: Document): void {
  destroyLibraryRowDragSource(doc);

  const bindings: LibraryRowDragBindings = {
    onMouseDown: () => {},
    onDragStart: () => {},
    observer: null,
    applyTimer: undefined,
  };

  bindings.onMouseDown = (ev: Event) => {
    const e = ev as MouseEvent;
    if (e.button !== 0) return;
    const rowEl = findCollectionRow(e.target);
    if (!rowEl) return;
    if (resolveEntry(doc, rowEl)) {
      rowEl.setAttribute("draggable", "true");
    }
    // Zotero's mousedown updates selection, which re-renders rows and resets
    // `draggable`. Re-assert once React has flushed that render.
    scheduleApplyDraggable(doc, bindings);
  };

  bindings.onDragStart = (ev: Event) => {
    const e = ev as DragEvent;
    const rowEl = findCollectionRow(e.target);
    if (!rowEl) return;
    const entries = collectDraggedEntries(doc, rowEl);
    if (!entries.length) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    try {
      dt.setData(
        LIBRARY_ENTRY_TRANSFER_TYPE,
        JSON.stringify(entries.length === 1 ? entries[0] : entries),
      );
      dt.effectAllowed = "copyMove";
    } catch {
      return;
    }
  };

  doc.addEventListener("mousedown", bindings.onMouseDown, true);
  // Bubble phase on doc: runs after collectionTree's own row dragstart handler
  // so `_dragIndices` is already populated, and library-level rows are ignored
  // by Zotero's native handler (it only serialises collection/search rows).
  doc.addEventListener("dragstart", bindings.onDragStart, false);

  const MutationObserverCtor = doc.defaultView?.MutationObserver;
  if (MutationObserverCtor && doc.documentElement) {
    const observer = new MutationObserverCtor(() => {
      scheduleApplyDraggable(doc, bindings);
    });
    bindings.observer = observer;
    observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["draggable"],
    });
  }
  applyDraggableToRows(doc);

  (doc as any)[BINDINGS_KEY] = bindings;
}

export function destroyLibraryRowDragSource(doc: Document): void {
  const bound = (doc as any)[BINDINGS_KEY] as
    | LibraryRowDragBindings
    | undefined;
  if (!bound) return;
  doc.removeEventListener("mousedown", bound.onMouseDown, true);
  doc.removeEventListener("dragstart", bound.onDragStart, false);
  bound.observer?.disconnect();
  bound.observer = null;
  if (bound.applyTimer !== undefined) {
    doc.defaultView?.clearTimeout(bound.applyTimer);
    bound.applyTimer = undefined;
  }
  delete (doc as any)[BINDINGS_KEY];
}
