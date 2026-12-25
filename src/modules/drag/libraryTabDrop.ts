/**
 * Drag-and-drop for the upper library-tabs section (Zotero 11+):
 *
 * 1. Dropping collections / saved searches onto the section opens new library
 *    tabs (`Zotero_Tabs.addLibraryTab`) with the same state Zotero's native
 *    tab bar uses, at the previewed insertion slot.
 * 2. Dragging an unpinned library tab inside the section behaves like a normal
 *    VT tab drag: after the drag image is captured the source row collapses out
 *    of layout, a one-row blank gap opens at the cursor's slot (marked by a
 *    centered green bar), and dropping reorders via `Zotero_Tabs.move()`.
 *    When the pointer moves down into the normal-tab area (or elsewhere in the
 *    sidebar below the library block), the slot and green bar stay clamped to
 *    the bottom of the library section — never inside normal tabs.
 *
 * Normal item/category drags never enter this handler, and library-tab drags
 * are excluded from `isInternalVtDrag` and from the "New Category" zone so
 * they cannot produce previews in the lower normal-tab area.
 */

import { getZoteroTabs } from "../track/itemTracker";
import { SIDEBAR_ID } from "../render/styles";
import { clearRipple, RIPPLE_STAGGER_MS } from "./dragRipple";
import {
  finishFloatDrag,
  removeFloatDragImmediate,
  startFloatDrag,
} from "./floatDragCard";
import {
  getActiveLibraryDragTabId,
  LIBRARY_DRAGGING_ID_KEY,
} from "./dropTarget";
import {
  getLibraryBlock,
  getLibraryList,
  getLibraryTabEntries,
  isLibrarySectionPointer,
  LIBRARY_BTN_CLASS,
  LIBRARY_EMPTY_CLASS,
  LIBRARY_INDICATOR_CLASS,
  LIBRARY_PINNED_CLASS,
  LIBRARY_SOURCE_COLLAPSED_CLASS,
  LIBRARY_TRANSFER_TYPE,
  type LibraryTabEntry,
} from "../sidebar/libraryTabsSection";

const COLLECTION_TYPE = "zotero/collection";
const SEARCH_TYPE = "zotero/search";
const SHIFT_CLASS = "vt-drop-preview-shift";
/** Flex items do NOT collapse margins: each row has 4px top + 4px bottom. */
const ROW_MARGIN_TOTAL_PX = 8;
const DEFAULT_ROW_HEIGHT_PX = 36;
const INDICATOR_FADE_MS = 160;
const DROP_KEY = "__vtLibraryTabDropHandlers";

interface LibraryDropHandlers {
  sidebar: HTMLElement;
  list: HTMLElement;
  onDragStart: (e: Event) => void;
  onDragEnd: (e: Event) => void;
  onDragOver: (e: Event) => void;
  onDragLeave: (e: Event) => void;
  onDrop: (e: Event) => void;
}

/**
 * Remove listeners bound by a previous init (hot reload / disable).
 * Do NOT use `addEventListener(..., { signal })` with a sandbox
 * AbortController: its signal belongs to a different realm than the chrome
 * window's DOM and fails Gecko's WebIDL brand check, aborting init so no
 * drag listeners get attached.
 */
function removeBoundListeners(doc: Document): void {
  const bound = (doc as any)[DROP_KEY] as LibraryDropHandlers | undefined;
  if (!bound) return;
  bound.list.removeEventListener("dragstart", bound.onDragStart);
  doc.removeEventListener("dragend", bound.onDragEnd);
  bound.sidebar.removeEventListener("dragover", bound.onDragOver);
  bound.sidebar.removeEventListener("dragleave", bound.onDragLeave);
  bound.sidebar.removeEventListener("drop", bound.onDrop);
  delete (doc as any)[DROP_KEY];
}

interface DropPreviewState {
  indicator: HTMLElement | null;
  indicatorFadeTimer: number | undefined;
  shifted: HTMLElement[];
  slot: number;
  kind: "library-tab" | "collection" | null;
  draggedId: string | null;
  savedPaddingBottom: string | null;
}

function getPreviewState(doc: Document): DropPreviewState {
  const key = "__vtLibraryTabDropPreview";
  let state = (doc as any)[key] as DropPreviewState | undefined;
  if (!state) {
    state = {
      indicator: null,
      indicatorFadeTimer: undefined,
      shifted: [],
      slot: -1,
      kind: null,
      draggedId: null,
      savedPaddingBottom: null,
    };
    (doc as any)[key] = state;
  }
  return state;
}

function setDraggingId(doc: Document, id: string | null): void {
  (doc as any)[LIBRARY_DRAGGING_ID_KEY] = id;
}

function getDraggingId(doc: Document): string | null {
  return getActiveLibraryDragTabId(doc);
}

function getAllRows(list: HTMLElement): HTMLElement[] {
  return Array.from<HTMLElement>(
    list.querySelectorAll(`:scope > .${LIBRARY_BTN_CLASS}`),
  );
}

/** Rows still occupying layout space (source row excluded once collapsed). */
function getLayoutRows(list: HTMLElement): HTMLElement[] {
  return getAllRows(list).filter(
    (row) =>
      !row.classList.contains(LIBRARY_SOURCE_COLLAPSED_CLASS) &&
      !row.classList.contains("vt-drag-source-collapsed"),
  );
}

/** Pinned library tabs form a fixed prefix an unpinned tab cannot cross. */
function getPinnedPrefixCount(rows: HTMLElement[]): number {
  let count = 0;
  for (const row of rows) {
    if (!row.classList.contains(LIBRARY_PINNED_CLASS)) break;
    count++;
  }
  return count;
}

/**
 * Insertion slot among `rowRects` (which already exclude a collapsed source
 * row), clamped to `[minSlot, rowRects.length]` so it never lands on pinned
 * rows or outside the library section.
 */
export function computeLibrarySlot(
  rowRects: Array<{ top: number; height: number }>,
  clientY: number,
  minSlot = 0,
): number {
  let slot = rowRects.length;
  for (let i = 0; i < rowRects.length; i++) {
    const rect = rowRects[i];
    if (clientY < rect.top + rect.height / 2) {
      slot = i;
      break;
    }
  }
  return Math.max(minSlot, Math.min(slot, rowRects.length));
}

function computeSlotForRows(
  rows: HTMLElement[],
  clientY: number,
  minSlot = getPinnedPrefixCount(rows),
): number {
  const rects = rows.map((row) => row.getBoundingClientRect());
  return computeLibrarySlot(rects, clientY, minSlot);
}

/** Whether the currently dragged library tab is pinned (may cross boundary). */
function isDraggedTabPinned(doc: Document): boolean {
  const draggedId = getDraggingId(doc);
  if (!draggedId) return false;
  return (
    getLibraryTabEntries(doc).find((entry) => entry.id === draggedId)?.pinned ??
    false
  );
}

function kindOf(dataTransfer: DataTransfer | null): DropPreviewState["kind"] {
  const types = dataTransfer?.types;
  if (!types) return null;
  const typeList = Array.from(types);
  if (typeList.includes(LIBRARY_TRANSFER_TYPE)) return "library-tab";
  if (typeList.includes(COLLECTION_TYPE) || typeList.includes(SEARCH_TYPE)) {
    return "collection";
  }
  return null;
}

function getFirstUnpinnedIndex(ztabs: any): number {
  const tabs = ztabs?._tabs as any[] | undefined;
  if (!tabs) return 0;
  const index = tabs.findIndex((tab) => !tab.pinned);
  return index === -1 ? tabs.length : index;
}

function cancelIndicatorFade(doc: Document, state: DropPreviewState): void {
  if (state.indicatorFadeTimer !== undefined) {
    doc.defaultView?.clearTimeout(state.indicatorFadeTimer);
    state.indicatorFadeTimer = undefined;
  }
}

/** Fade out the insertion line, keeping it briefly so it can glide if the
 *  drag returns to the list before the fade completes. */
function hideIndicator(doc: Document): void {
  const state = getPreviewState(doc);
  const indicator = state.indicator;
  if (!indicator) return;
  cancelIndicatorFade(doc, state);
  indicator.style.opacity = "0";
  indicator.style.setProperty("--vt-indicator-scale", "0");
  state.indicatorFadeTimer = doc.defaultView?.setTimeout(() => {
    state.indicatorFadeTimer = undefined;
    if (state.indicator === indicator) {
      indicator.remove();
      state.indicator = null;
    }
  }, INDICATOR_FADE_MS);
}

function clearShiftPreview(doc: Document): void {
  const state = getPreviewState(doc);
  for (const row of state.shifted) {
    row.classList.remove(SHIFT_CLASS);
    row.style.removeProperty("--vt-drop-shift-y");
    clearRipple(row);
  }
  state.shifted = [];
  if (state.savedPaddingBottom !== null) {
    const list = getLibraryList(doc);
    if (list) list.style.paddingBottom = state.savedPaddingBottom;
    state.savedPaddingBottom = null;
  }
  state.slot = -1;
  state.kind = null;
  state.draggedId = null;
}

function clearPreview(doc: Document): void {
  clearShiftPreview(doc);
  hideIndicator(doc);
}

/** Full drag teardown: finish the floating card (or remove it immediately). */
function cleanupLibraryDrag(
  doc: Document,
  finishMode?: "land" | "cancel",
): void {
  if (finishMode) finishFloatDrag(doc, finishMode);
  else removeFloatDragImmediate(doc);
  const list = getLibraryList(doc);
  if (list) {
    for (const row of getAllRows(list)) {
      row.classList.remove(LIBRARY_SOURCE_COLLAPSED_CLASS);
    }
    doc.getElementById(SIDEBAR_ID)?.classList.remove("vt-dragging");
  }
  setDraggingId(doc, null);
  clearPreview(doc);
  const state = getPreviewState(doc);
  cancelIndicatorFade(doc, state);
  state.indicator?.remove();
  state.indicator = null;
}

function applyPreview(
  doc: Document,
  block: HTMLElement,
  list: HTMLElement,
  rows: HTMLElement[],
  slot: number,
  kind: NonNullable<DropPreviewState["kind"]>,
  draggedId: string | null,
): void {
  const state = getPreviewState(doc);
  if (
    state.kind === kind &&
    state.slot === slot &&
    state.draggedId === draggedId &&
    state.indicator?.isConnected
  ) {
    return;
  }

  // Clear old shifts BEFORE measuring so rects are in natural (unshifted)
  // positions and the new indicator never inherits stale offsets.
  clearShiftPreview(doc);
  cancelIndicatorFade(doc, state);

  const listRect = list.getBoundingClientRect();
  const rowHeight = rows.length
    ? rows[0].getBoundingClientRect().height || DEFAULT_ROW_HEIGHT_PX
    : DEFAULT_ROW_HEIGHT_PX;
  // Reserving a row's place adds its height plus its two non-collapsing 4px
  // margins; rows below slide down by exactly that much.
  const shiftHeight = rowHeight + ROW_MARGIN_TOTAL_PX;
  const shifted: HTMLElement[] = [];
  let indicatorTop: number;

  if (rows.length === 0) {
    // No visible library tab: center the line in the dashed empty box
    // (which itself already reserves one row's worth of space).
    const empty = block.querySelector(
      `.${LIBRARY_EMPTY_CLASS}`,
    ) as HTMLElement | null;
    const emptyRect = empty?.getBoundingClientRect();
    indicatorTop = emptyRect
      ? emptyRect.top - listRect.top + list.scrollTop + emptyRect.height / 2
      : rowHeight / 2;
  } else {
    // The row shift is a CSS transform, which does not affect layout height.
    // Collapsing the dragged source row removed shiftHeight from the list, so
    // reserve it back for EVERY slot (not only when appending): with N=2 tabs
    // dragging one of them leaves 1 real row + 1 placeholder = 2 rows tall,
    // and the separator stays below both.
    state.savedPaddingBottom = list.style.paddingBottom;
    list.style.paddingBottom = `${shiftHeight}px`;

    // Measure in natural coordinates BEFORE applying transforms so rects are
    // in unshifted positions (exact baseline indicatorTop formula).
    if (slot < rows.length) {
      // Blank one-row gap opens above rows[slot]; the new row's box occupies
      // [target.top, target.top + rowHeight] in natural coordinates.
      const rect = rows[slot].getBoundingClientRect();
      indicatorTop = rect.top - listRect.top + list.scrollTop + rowHeight / 2;
      for (let i = slot; i < rows.length; i++) {
        rows[i].style.setProperty("--vt-drop-shift-y", `${shiftHeight}px`);
        rows[i].style.setProperty(
          "--vt-ripple-delay",
          `${(i - slot) * RIPPLE_STAGGER_MS}ms`,
        );
        rows[i].classList.add(SHIFT_CLASS);
        shifted.push(rows[i]);
      }
    } else {
      // Append below the last row: its top border sits 8px (two 4px margins)
      // below the last row's bottom border. No row is shifted on append.
      const rect = rows[rows.length - 1].getBoundingClientRect();
      indicatorTop =
        rect.bottom -
        listRect.top +
        list.scrollTop +
        ROW_MARGIN_TOTAL_PX +
        rowHeight / 2;
    }
  }

  // Reuse the indicator element; position (`top`) updates immediately via CSS.
  let indicator = state.indicator;
  if (!indicator || indicator.parentElement !== list) {
    indicator?.remove();
    indicator = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    indicator.className = LIBRARY_INDICATOR_CLASS;
    indicator.style.top = `${indicatorTop}px`;
    indicator.style.setProperty("--vt-indicator-scale", "0");
    list.appendChild(indicator);
    void indicator.offsetHeight;
  }
  indicator.style.top = `${indicatorTop}px`;
  indicator.style.setProperty("--vt-indicator-scale", "1");
  indicator.style.opacity = "1";

  state.indicator = indicator;
  state.shifted = shifted;
  state.slot = slot;
  state.kind = kind;
  state.draggedId = draggedId;
}

/** Native tab index at which the new library tab(s) should be inserted. */
export function computeNativeInsertIndex(
  entries: LibraryTabEntry[],
  slot: number,
  pinnedCount: number,
): number {
  if (entries.length === 0) return pinnedCount;
  const anchor = entries[slot];
  const nativeIndex = anchor
    ? anchor.nativeIndex
    : entries[entries.length - 1].nativeIndex + 1;
  return Math.max(pinnedCount, nativeIndex);
}

/**
 * Native index to pass to `Zotero_Tabs.move()` when reordering a library tab
 * to `slot`, where `slot` is the insertion position AFTER removing the
 * dragged tab (matching a preview computed over the remaining visible rows).
 */
export function computeReorderTargetIndex(
  entries: LibraryTabEntry[],
  draggedId: string,
  slot: number,
  pinnedCount: number,
): number {
  const source = entries.find((entry) => entry.id === draggedId);
  if (!source) return -1;
  const others = entries.filter((entry) => entry.id !== draggedId);
  const clampedSlot = Math.max(0, Math.min(slot, others.length));
  const anchor = others[clampedSlot];
  const targetIndex = anchor
    ? anchor.nativeIndex
    : others.length
      ? others[others.length - 1].nativeIndex + 1
      : pinnedCount;
  return Math.max(pinnedCount, targetIndex);
}

async function openDroppedObjects(
  doc: Document,
  dataTransfer: DataTransfer,
  slot: number,
): Promise<void> {
  const ztabs = getZoteroTabs(doc) as any;
  if (!ztabs?.addLibraryTab) return;
  let parsed: { dataType: string; data: any[] };
  try {
    parsed = (Zotero as any).DragDrop.getDataFromDataTransfer(dataTransfer);
  } catch {
    return;
  }
  if (!parsed) return;
  let objects: Array<{ name: string; treeViewID: string }>;
  if (parsed.dataType === COLLECTION_TYPE) {
    objects = Zotero.Collections.get(parsed.data) as any;
  } else if (parsed.dataType === SEARCH_TYPE) {
    objects = Zotero.Searches.get(parsed.data) as any;
  } else {
    return;
  }
  if (!objects?.length) return;

  let index = computeNativeInsertIndex(
    getLibraryTabEntries(doc),
    slot,
    getFirstUnpinnedIndex(ztabs),
  );
  let select = true;
  for (const object of objects) {
    ztabs.addLibraryTab({
      title: object.name,
      icon: parsed.dataType === COLLECTION_TYPE ? "collection" : "search",
      state: {
        collections: [object.treeViewID],
        focusedCollection: object.treeViewID,
      },
      index: index++,
      select,
    });
    select = false;
  }
}

function reorderLibraryTab(
  doc: Document,
  draggedId: string,
  slot: number,
): void {
  const ztabs = getZoteroTabs(doc) as any;
  if (!ztabs?.move) return;
  let entries = getLibraryTabEntries(doc);
  const source = entries.find((entry) => entry.id === draggedId);
  if (!source) return;

  const others = entries.filter((entry) => entry.id !== draggedId);
  const otherPinnedCount = others.filter((entry) => entry.pinned).length;
  // Unpinned tabs stay below the pinned prefix; a pinned tab being dragged
  // (typically Zotero's pinned first library tab) may drop anywhere and gets
  // unpinned when placed among unpinned tabs.
  const minSlot = source.pinned ? 0 : otherPinnedCount;
  const clampedSlot = Math.max(0, Math.min(slot, others.length));
  if (clampedSlot < minSlot) return;

  // If the resulting library-tab order is unchanged, don't touch the native
  // tab bar (Zotero's move() would still shift it relative to normal tabs).
  const expected = others.slice();
  expected.splice(clampedSlot, 0, source);
  if (expected.every((entry, index) => entry.id === entries[index].id)) return;

  try {
    let currentSource = source;
    if (source.pinned && clampedSlot > otherPinnedCount) {
      if (typeof ztabs.setPinned !== "function") return;
      ztabs.setPinned(draggedId, false);
      entries = getLibraryTabEntries(doc);
      currentSource = entries.find((entry) => entry.id === draggedId) ?? source;
    }
    const freshOthers = entries.filter((entry) => entry.id !== draggedId);
    if (clampedSlot > freshOthers.length) return;

    const minIndex = currentSource.pinned
      ? 0
      : Math.max(
          getFirstUnpinnedIndex(ztabs),
          freshOthers.filter((entry) => entry.pinned).length,
        );
    const targetIndex = computeReorderTargetIndex(
      entries,
      draggedId,
      clampedSlot,
      minIndex,
    );
    if (targetIndex < 0) return;
    ztabs.move(draggedId, targetIndex);
  } catch (error) {
    Zotero.logError(
      new Error(`[BVT] Failed to reorder library tab: ${String(error)}`),
    );
  }
}

/**
 * Bind drag handlers for library tabs. Plain named function references (no
 * cross-realm AbortController `{ signal }` — a plugin-sandbox AbortSignal
 * fails Gecko's WebIDL brand check on chrome-window DOM and throws
 * TypeError before binding anything) so they can be unbound by reference
 * on hot reload / plugin disable.
 */
export function initLibraryTabDrop(doc: Document): void {
  const sidebar = doc.getElementById(SIDEBAR_ID) as HTMLElement | null;
  const block = getLibraryBlock(doc);
  const list = getLibraryList(doc);
  if (!sidebar || !block || !list) return;
  removeBoundListeners(doc);
  cleanupLibraryDrag(doc);

  const onDragStart = (ev: Event) => {
    const e = ev as DragEvent;
    const target = e.target as Element | null;
    const row = target?.closest(`.${LIBRARY_BTN_CLASS}`) as HTMLElement | null;
    if (!row || !row.draggable) return;
    const id = row.dataset.tabId;
    if (!id) return;
    setDraggingId(doc, id);
    // Opaque rounded floating card replaces the native ghost drag image.
    startFloatDrag(doc, row, e, "library");
    sidebar.classList.add("vt-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.setData(LIBRARY_TRANSFER_TYPE, id);
      e.dataTransfer.effectAllowed = "move";
    }

    // Close up the original slot on the next task (main-thread timers run
    // even if Gecko's modal drag loop throttles rAF).
    let collapsed = false;
    const collapse = () => {
      if (collapsed) return;
      collapsed = true;
      if (
        getDraggingId(doc) === id &&
        row.isConnected &&
        list.contains(row) &&
        !row.classList.contains("vt-drag-float-card")
      ) {
        row.classList.add(LIBRARY_SOURCE_COLLAPSED_CLASS);
      }
    };
    if (typeof doc.defaultView?.setTimeout === "function") {
      doc.defaultView.setTimeout(collapse, 0);
    } else {
      collapse();
    }
  };

  const onDragEnd = () => cleanupLibraryDrag(doc, "cancel");

  // Listen at the sidebar level so moving the pointer below the library
  // section (over normal tabs / categories / new-category strip) keeps the
  // slot clamped to the bottom of the library section instead of clearing it.
  const onDragOver = (ev: Event) => {
    const e = ev as DragEvent;
    const activeDragId = getDraggingId(doc);
    const kind = activeDragId ? "library-tab" : kindOf(e.dataTransfer);
    if (!kind) return;
    const isLibraryDrag = kind === "library-tab";
    // Collection/search drops stay strictly inside the library block; a
    // library-tab drag clamps anywhere over the sidebar to the block.
    if (!isLibraryDrag && !isLibrarySectionPointer(doc, e.clientY)) {
      clearPreview(doc);
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect =
        kind === "collection" && e.dataTransfer.effectAllowed !== "move"
          ? "copy"
          : "move";
    }
    if (isLibraryDrag && activeDragId) {
      // Belt-and-suspenders source collapse even if the rAF callback was
      // paused by Gecko's modal drag loop.
      const sourceRow = getAllRows(list).find(
        (row) => row.dataset.tabId === activeDragId,
      );
      sourceRow?.classList.add(LIBRARY_SOURCE_COLLAPSED_CLASS);
    }
    const rows = isLibraryDrag ? getLayoutRows(list) : getAllRows(list);
    const minSlot = isLibraryDrag
      ? isDraggedTabPinned(doc)
        ? 0
        : getPinnedPrefixCount(rows)
      : getPinnedPrefixCount(rows);
    const slot = computeSlotForRows(rows, e.clientY, minSlot);
    applyPreview(
      doc,
      block,
      list,
      rows,
      slot,
      kind,
      isLibraryDrag ? getDraggingId(doc) : null,
    );
  };

  const onDragLeave = (ev: Event) => {
    const e = ev as DragEvent;
    if (sidebar.contains(e.relatedTarget as Node | null)) return;
    // Pointer left the sidebar: hide the green bar, but keep the source row
    // collapsed until dragend (it may come back in).
    clearPreview(doc);
  };

  const onDrop = (ev: Event) => {
    const e = ev as DragEvent;
    const activeDragId = getDraggingId(doc);
    const kind = activeDragId ? "library-tab" : kindOf(e.dataTransfer);
    if (!kind) return;
    // Collection drops are only valid on the library block itself.
    if (kind === "collection" && !isLibrarySectionPointer(doc, e.clientY)) {
      clearPreview(doc);
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    if (kind === "collection") {
      const slot = computeSlotForRows(
        getAllRows(list),
        e.clientY,
        getPinnedPrefixCount(getAllRows(list)),
      );
      clearPreview(doc);
      void openDroppedObjects(doc, e.dataTransfer!, slot);
      return;
    }

    const draggedId =
      e.dataTransfer?.getData(LIBRARY_TRANSFER_TYPE) || getDraggingId(doc);
    const rows = getLayoutRows(list);
    const minSlot = isDraggedTabPinned(doc) ? 0 : getPinnedPrefixCount(rows);
    const slot = computeSlotForRows(rows, e.clientY, minSlot);
    if (draggedId) reorderLibraryTab(doc, draggedId, slot);
    cleanupLibraryDrag(doc, "land");
  };

  const handlers: LibraryDropHandlers = {
    sidebar,
    list,
    onDragStart,
    onDragEnd,
    onDragOver,
    onDragLeave,
    onDrop,
  };
  list.addEventListener("dragstart", onDragStart);
  doc.addEventListener("dragend", onDragEnd);
  sidebar.addEventListener("dragover", onDragOver);
  sidebar.addEventListener("dragleave", onDragLeave);
  sidebar.addEventListener("drop", onDrop);
  (doc as any)[DROP_KEY] = handlers;
}

export function destroyLibraryTabDrop(doc: Document): void {
  removeBoundListeners(doc);
  cleanupLibraryDrag(doc);
}
