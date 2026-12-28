/**
 * Shared drag-and-drop classification and visual-feedback clearing.
 *
 * isInternalVtDrag distinguishes drags that originate inside the VT (they
 * carry a private MIME type) from external drags (e.g. library items from the
 * Zotero item pane), so the sidebar listeners can route them to the internal
 * per-element handlers or the external preview in externalDropPreview.ts.
 */

import {
  LIBRARY_ENTRY_TRANSFER_TYPE,
  LIBRARY_TRANSFER_TYPE,
} from "../sidebar/libraryTabsSection";

export const VT_DRAG_MIME_TYPE = "application/x-better-vertical-tabs";
/** Document key holding the tab id of an in-progress VT library-tab drag. */
export const LIBRARY_DRAGGING_ID_KEY = "__vtLibraryTabDraggingId";

/**
 * Non-null while a library tab is being dragged from the VT upper section.
 * Memory-backed fallback that does not depend on dataTransfer.types.
 */
export function getActiveLibraryDragTabId(doc: Document): string | null {
  return ((doc as any)[LIBRARY_DRAGGING_ID_KEY] as string | null) ?? null;
}
/** Native Zotero 11 tab-bar drag MIME types (library or item tabs). */
const NATIVE_TAB_TRANSFER_TYPES = ["zotero/tab", "zotero/pinned-tab"];

/** True for a library-level row dragged from the main-pane collection tree. */
export function isLibraryEntryDrag(dataTransfer: DataTransfer | null): boolean {
  return dataTransfer?.types?.includes(LIBRARY_ENTRY_TRANSFER_TYPE) ?? false;
}

/** True for a VT library-tab drag or a native Zotero tab-bar drag. */
export function isLibraryTabDrag(dataTransfer: DataTransfer | null): boolean {
  const types = dataTransfer?.types;
  if (!types) return false;
  const list = Array.from(types);
  return (
    list.includes(LIBRARY_TRANSFER_TYPE) ||
    list.includes(LIBRARY_ENTRY_TRANSFER_TYPE) ||
    list.some((type) => NATIVE_TAB_TRANSFER_TYPES.includes(type))
  );
}

/**
 * True ONLY for VT item / category drags (VT_DRAG_MIME_TYPE). Library-tab
 * drags carry LIBRARY_TRANSFER_TYPE and are handled exclusively by
 * libraryTabDrop — they must never trigger item/category reorder previews or
 * suppress native area behaviour as if they were item tabs.
 */
export function isInternalVtDrag(dataTransfer: DataTransfer | null): boolean {
  return dataTransfer?.types?.includes(VT_DRAG_MIME_TYPE) ?? false;
}

/**
 * Remove all drag visual feedback classes from the document.
 */
export function clearAllDropVisuals(doc: Document): void {
  doc
    .querySelectorAll(
      ".vertical-tabs-category.drag-over, .vertical-tabs-drop-zone.drag-over",
    )
    .forEach((el: Element) => el.classList.remove("drag-over"));
  doc
    .querySelectorAll(
      ".vertical-tabs-item.drop-before, .vertical-tabs-item.drop-after",
    )
    .forEach((el: Element) => el.classList.remove("drop-before", "drop-after"));
}
