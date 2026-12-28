/**
 * Drag source for library-level rows in Zotero's main-pane collection tree.
 *
 * Zotero only makes collections / saved searches natively draggable. This
 * module enables dragging every library-level row (My Library, group / shared
 * libraries, Recently Read, My Publications, Duplicates, Unfiled, Retracted
 * and Trash) by:
 *   1. marking the hovered eligible row `draggable` on mousedown so Gecko can
 *      begin a drag gesture, and
 *   2. on dragstart, serialising `{ treeViewID, title, icon }` into a private
 *      MIME type (`LIBRARY_ENTRY_TRANSFER_TYPE`) that libraryTabDrop.ts turns
 *      into a new library tab when dropped on the sidebar's library-tabs area.
 *
 * The MIME is treated as a library-tab drag by `isLibraryTabDrag`, so other
 * sidebar regions never accept the drop, never show item previews, and never
 * open the "New Category" zone.
 */

import { LIBRARY_ENTRY_TRANSFER_TYPE } from "../sidebar/libraryTabsSection";

const BINDINGS_KEY = "__vtLibraryRowDragSource";
const ROW_ID_RE = /-row-(\d+)$/;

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
}

interface LibraryEntryPayload {
  treeViewID: string;
  title: string;
  icon: string | null;
}

function findCollectionRow(target: EventTarget | null): HTMLElement | null {
  const el = target as Element | null;
  if (!el || typeof el.closest !== "function") return null;
  const row = el.closest(
    '.zotero-collections-tree .row, [id^="zotero-collections-tree"] .row',
  ) as HTMLElement | null;
  if (!row || !ROW_ID_RE.test(row.id)) return null;
  return row;
}

function resolveEntry(
  doc: Document,
  rowEl: HTMLElement,
): LibraryEntryPayload | null {
  const win = doc.defaultView as any;
  const view = win?.ZoteroPane?.collectionsView;
  if (!view || typeof view.getRow !== "function") return null;
  const match = ROW_ID_RE.exec(rowEl.id);
  if (!match) return null;
  const index = Number(match[1]);
  let row: any = null;
  try {
    row = view.getRow(index);
  } catch {
    return null;
  }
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
    title =
      typeof row.getName === "function" ? String(row.getName() ?? "") : "";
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

export function initLibraryRowDragSource(doc: Document): void {
  if ((doc as any)[BINDINGS_KEY]) return;

  const onMouseDown = (ev: Event) => {
    const e = ev as MouseEvent;
    if (e.button !== 0) return;
    const rowEl = findCollectionRow(e.target);
    if (!rowEl) return;
    if (rowEl.getAttribute("draggable") === "true") return;
    if (!resolveEntry(doc, rowEl)) return;
    rowEl.setAttribute("draggable", "true");
  };

  const onDragStart = (ev: Event) => {
    const e = ev as DragEvent;
    const rowEl = findCollectionRow(e.target);
    if (!rowEl) return;
    const entry = resolveEntry(doc, rowEl);
    if (!entry) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    try {
      dt.setData(LIBRARY_ENTRY_TRANSFER_TYPE, JSON.stringify(entry));
    } catch {
      return;
    }
    dt.effectAllowed = "copyMove";
  };

  doc.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("dragstart", onDragStart, true);
  (doc as any)[BINDINGS_KEY] = { onMouseDown, onDragStart };
}

export function destroyLibraryRowDragSource(doc: Document): void {
  const bound = (doc as any)[BINDINGS_KEY] as
    | LibraryRowDragBindings
    | undefined;
  if (!bound) return;
  doc.removeEventListener("mousedown", bound.onMouseDown, true);
  doc.removeEventListener("dragstart", bound.onDragStart, true);
  delete (doc as any)[BINDINGS_KEY];
}
