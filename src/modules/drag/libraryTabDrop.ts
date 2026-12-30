/**
 * Drag-and-drop for the upper library-tabs section (Zotero 11+):
 *
 * 1. Dropping collections / saved searches onto the section opens new library
 *    tabs (`Zotero_Tabs.addLibraryTab`) with the same state Zotero's native
 *    tab bar uses, at the previewed insertion slot.
 * 2. Dragging a library tab inside the section behaves exactly like a normal
 *    VT tab drag: an exact proxy stays at the origin DOM slot, a one-row blank
 *    gap + insertion line opens at the origin on frame 1 and follows the cursor,
 *    and on release a stationary blank placeholder is pinned until the card
 *    arrives (target slot on land, original slot on cancel / invalid drop).
 *    Library tabs can ONLY be dropped within the library-tabs area: moving or
 *    releasing outside it clears the preview and flies the tab back to origin.
 *
 * Normal item/category drags never enter this handler, and library-tab drags
 * are excluded from `isInternalVtDrag` and from the "New Category" zone so
 * they cannot produce previews in the lower normal-tab area.
 */

import { getZoteroTabs } from "../track/itemTracker";
import { canDragLibraryTab } from "../utils/libraryTabs";
import { keepWindowForegroundAfterExternalDrop } from "./dropWindowFocus";
import { SIDEBAR_ID } from "../render/styles";
import { hideCard } from "../ui/hoverCardShell";
import { clearRipple, RIPPLE_STAGGER_MS } from "./dragRipple";
import {
  finishFloatDrag,
  removeFloatDragImmediate,
  setLibraryFloatDropTarget,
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
  LIBRARY_CLOSING_CLASS,
  LIBRARY_EMPTY_CLASS,
  LIBRARY_ENTRY_TRANSFER_TYPE,
  LIBRARY_INDICATOR_CLASS,
  LIBRARY_PINNED_CLASS,
  LIBRARY_SOURCE_COLLAPSED_CLASS,
  LIBRARY_TRANSFER_TYPE,
  setLibraryRowExpandSuppressed,
  setLibraryTabsSyncHold,
  type LibraryTabEntry,
} from "../sidebar/libraryTabsSection";
import {
  destroyLibraryRowDragSource,
  initLibraryRowDragSource,
} from "./libraryRowDragSource";

const COLLECTION_TYPE = "zotero/collection";
const SEARCH_TYPE = "zotero/search";
const SHIFT_CLASS = "vt-drop-preview-shift";
/** Fallback flex row margin (rows use margin:0 so Hit Areas touch gaplessly). */
const DEFAULT_ROW_MARGIN_PX = 0;
/** Fallback outer Hit Area height of a library row (44px incl. visual inset). */
const DEFAULT_ROW_HEIGHT_PX = 44;
const INDICATOR_FADE_MS = 160;
const SPACER_FADE_MS = 220;
const SPACER_CLASS = "vt-library-drop-spacer";
const SCROLL_FREE_CLASS = "vt-library-scroll-free";
const DROP_KEY = "__vtLibraryTabDropHandlers";
const PENDING_COLLECTION_DROP_KEY = "__vtLibraryCollectionDropPending";

interface PendingCollectionDrop {
  finish: () => void;
}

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
  /**
   * "spacer": list was not scrollable at rest -> reserve the open gap with a
   * sibling spacer below the list and let the list overflow visibly, so the
   * list never gains a scrollbar / autoscroll range during preview.
   * "padding": list was already scrollable at rest -> keep the legacy in-list
   * bottom padding (scrollbar already exists, no visible change).
   */
  reserveMode: "spacer" | "padding" | null;
  spacer: HTMLElement | null;
  spacerTeardownTimer: number | undefined;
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
      reserveMode: null,
      spacer: null,
      spacerTeardownTimer: undefined,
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

/** Real library rows (never includes the synthetic source proxy). */
function getAllRows(list: HTMLElement): HTMLElement[] {
  return Array.from<HTMLElement>(
    list.querySelectorAll(`:scope > .${LIBRARY_BTN_CLASS}`),
  ).filter(
    (row) =>
      !row.hasAttribute("data-vt-source-proxy") &&
      !row.classList.contains(LIBRARY_CLOSING_CLASS),
  );
}

/** Rows still occupying layout space (source proxy excluded once collapsed). */
function getLayoutRows(list: HTMLElement): HTMLElement[] {
  return getAllRows(list).filter(
    (row) =>
      !row.classList.contains(LIBRARY_SOURCE_COLLAPSED_CLASS) &&
      !row.classList.contains("vt-drag-source-collapsed"),
  );
}

function getRowMargins(
  doc: Document,
  row: HTMLElement | null,
): { mTop: number; mBottom: number } {
  const win = doc.defaultView;
  const cs = row && win ? win.getComputedStyle(row) : null;
  const mt = cs ? parseFloat(cs.marginTop) : NaN;
  const mb = cs ? parseFloat(cs.marginBottom) : NaN;
  return {
    mTop: Number.isFinite(mt) ? mt : DEFAULT_ROW_MARGIN_PX,
    mBottom: Number.isFinite(mb) ? mb : DEFAULT_ROW_MARGIN_PX,
  };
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

/**
 * Compute insertion slot over `rows` (which excludes the collapsed source
 * proxy). Uses PROJECTED steady-state visual positions — layout `offsetTop`
 * plus the preview transform each row is heading to under the current preview
 * slot — instead of raw layout tops (which compress the 0-height proxy hole
 * out of existence and misplace slot midpoints) or live interpolated rects
 * (which oscillate mid-transition).
 */
function computeSlotForRows(
  rows: HTMLElement[],
  clientY: number,
  minSlot = getPinnedPrefixCount(rows),
): number {
  if (rows.length === 0) return Math.max(minSlot, 0);
  const list = rows[0].parentElement as HTMLElement | null;
  const ownerDoc = list?.ownerDocument ?? null;
  if (list && ownerDoc) {
    const { mTop, mBottom } = getRowMargins(ownerDoc, rows[0]);
    const rowHeight =
      rows[0].offsetHeight ||
      rows[0].getBoundingClientRect().height ||
      DEFAULT_ROW_HEIGHT_PX;
    const shiftHeight = rowHeight + mTop + mBottom;
    const curSlot = getPreviewState(ownerDoc).slot;
    const baseTop =
      list.getBoundingClientRect().top + list.clientTop - list.scrollTop;
    const rects = rows.map((row, i) => ({
      top:
        baseTop +
        row.offsetTop +
        (curSlot >= 0 && i >= curSlot ? shiftHeight : 0),
      height: rowHeight,
    }));
    return computeLibrarySlot(rects, clientY, minSlot);
  }
  const rects = rows.map((row) => row.getBoundingClientRect());
  return computeLibrarySlot(rects, clientY, minSlot);
}

/**
 * True only when the pointer is inside the library tabs list area (above the
 * separator and inside the block's horizontal bounds). Computed from fixed
 * natural pitch geometry covering ALL (rows.length + 1) slot positions —
 * including the full bottom placeholder hole — so the bottom drop slot has a
 * generous, stable trigger area and the preview never stretches the zone.
 */
function isLibraryReorderPoint(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  const block = getLibraryBlock(doc);
  const list = getLibraryList(doc);
  if (!block?.isConnected || !list?.isConnected) return false;
  const blockRect = block.getBoundingClientRect();
  const listRect = list.getBoundingClientRect();
  if (blockRect.width <= 0 || blockRect.height <= 0) return false;

  const rows = getLayoutRows(list);
  const sample = rows[0] ?? getAllRows(list)[0] ?? null;
  const { mTop, mBottom } = getRowMargins(doc, sample);
  const rowHeight = sample
    ? sample.offsetHeight || DEFAULT_ROW_HEIGHT_PX
    : DEFAULT_ROW_HEIGHT_PX;
  const pitch = rowHeight + mTop + mBottom;
  const originMarginTop = rows.length
    ? listRect.top + list.clientTop - list.scrollTop + rows[0].offsetTop - mTop
    : listRect.top;
  const bottomLimit = originMarginTop + (rows.length + 1) * pitch + mBottom;
  const topLimit = Math.min(listRect.top, originMarginTop);

  return (
    clientX >= blockRect.left &&
    clientX <= blockRect.right &&
    clientY >= topLimit &&
    clientY < Math.min(blockRect.bottom, bottomLimit)
  );
}

function kindOf(dataTransfer: DataTransfer | null): DropPreviewState["kind"] {
  const types = dataTransfer?.types;
  if (!types) return null;
  const typeList = Array.from(types);
  if (typeList.includes(LIBRARY_TRANSFER_TYPE)) return "library-tab";
  if (
    typeList.includes(LIBRARY_ENTRY_TRANSFER_TYPE) ||
    typeList.includes(COLLECTION_TYPE) ||
    typeList.includes(SEARCH_TYPE)
  ) {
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

function clearSpacerTeardownTimer(
  doc: Document,
  state: DropPreviewState,
): void {
  if (state.spacerTeardownTimer !== undefined) {
    doc.defaultView?.clearTimeout(state.spacerTeardownTimer);
    state.spacerTeardownTimer = undefined;
  }
}

/**
 * Return the persistent sibling gap spacer right after the list.
 *
 * It is mounted once at init with height 0 and kept in the DOM (never removed
 * between drags): a freshly inserted element has no committed "before-change"
 * style in Gecko, so its first height change popped instead of running the CSS
 * height transition. Keeping the node mounted guarantees the bottom placeholder
 * always grows/shrinks smoothly.
 */
function getLibrarySpacer(
  doc: Document,
  list: HTMLElement,
  state: DropPreviewState,
): HTMLElement {
  if (state.spacer?.isConnected) return state.spacer;
  const parent = list.parentElement;
  let spacer = list.nextElementSibling as HTMLElement | null;
  if (!spacer?.classList?.contains(SPACER_CLASS)) {
    spacer =
      (parent?.querySelector(
        `:scope > .${SPACER_CLASS}`,
      ) as HTMLElement | null) ?? null;
  }
  if (!spacer) {
    spacer = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    spacer.className = SPACER_CLASS;
    spacer.style.height = "0px";
    list.insertAdjacentElement("afterend", spacer);
  }
  state.spacer = spacer;
  return spacer;
}

function ensureScrollFreePreview(
  doc: Document,
  list: HTMLElement,
  state: DropPreviewState,
): void {
  state.reserveMode = "spacer";
  // The scroll-free model must never carry list padding either (padding is
  // part of the scrollable overflow and could reintroduce a scrollbar).
  list.style.removeProperty("padding-bottom");
  list.classList.add(SCROLL_FREE_CLASS);
  getLibrarySpacer(doc, list, state);
}

function setSpacerHeight(
  doc: Document,
  list: HTMLElement,
  state: DropPreviewState,
  heightPx: number,
  immediate: boolean,
): void {
  const spacer = getLibrarySpacer(doc, list, state);
  if (immediate) {
    const savedValue = spacer.style.getPropertyValue("transition");
    const savedPriority = spacer.style.getPropertyPriority("transition");
    spacer.style.setProperty("transition", "none", "important");
    spacer.style.height = `${heightPx}px`;
    // Commit the full height before restoring transitions / inspecting layout.
    void spacer.offsetHeight;
    if (savedValue) {
      spacer.style.setProperty("transition", savedValue, savedPriority);
    } else {
      spacer.style.removeProperty("transition");
    }
    return;
  }
  spacer.style.removeProperty("transition");
  spacer.style.height = `${heightPx}px`;
}

/** Collapse the spacer and drop the scroll-free override after a session. */
function teardownSpacerPreview(doc: Document, immediate = false): void {
  const state = getPreviewState(doc);
  clearSpacerTeardownTimer(doc, state);
  const list = getLibraryList(doc);
  list?.classList.remove(SCROLL_FREE_CLASS);
  let spacer: HTMLElement | null = state.spacer?.isConnected
    ? state.spacer
    : null;
  if (!spacer && list) {
    const next = list.nextElementSibling as HTMLElement | null;
    if (next?.classList?.contains(SPACER_CLASS)) spacer = next;
  }
  if (spacer) {
    state.spacer = spacer;
    if (immediate) {
      const savedValue = spacer.style.getPropertyValue("transition");
      const savedPriority = spacer.style.getPropertyPriority("transition");
      spacer.style.setProperty("transition", "none", "important");
      spacer.style.height = "0px";
      void spacer.offsetHeight;
      if (savedValue) {
        spacer.style.setProperty("transition", savedValue, savedPriority);
      } else {
        spacer.style.removeProperty("transition");
      }
    } else {
      spacer.style.removeProperty("transition");
      spacer.style.height = "0px";
    }
  }
  state.reserveMode = null;
}

function scheduleSpacerTeardown(doc: Document, delay: number): void {
  const state = getPreviewState(doc);
  const win = doc.defaultView;
  if (!win) {
    teardownSpacerPreview(doc);
    return;
  }
  clearSpacerTeardownTimer(doc, state);
  state.spacerTeardownTimer = win.setTimeout(() => {
    state.spacerTeardownTimer = undefined;
    // A new drag session may have taken over the spacer before this timeout.
    if (getDraggingId(doc) || state.kind !== null) return;
    teardownSpacerPreview(doc);
  }, delay);
}

/** Reset every reservation-session flag once a drag (or its flight) is done. */
function finishLibraryPreviewSession(doc: Document): void {
  // A new drag may already own the preview by the time the previous flight
  // finishes; never tear down its fresh spacer/session.
  if (getDraggingId(doc)) return;
  const current = getPreviewState(doc);
  if (current.slot !== -1 || current.kind !== null) return;
  teardownSpacerPreview(doc);
  const state = getPreviewState(doc);
  state.reserveMode = null;
  state.spacer = null;
  state.savedPaddingBottom = null;
}

/**
 * Smoothly clear row shifts and bottom reservation using the existing CSS
 * transitions (rows glide, spacer height / padding-bottom eases over 0.2s),
 * hiding the line. Keeps `savedPaddingBottom` for the whole drag until
 * release/teardown.
 */
function clearShiftPreview(doc: Document): void {
  const state = getPreviewState(doc);
  for (const row of state.shifted) {
    row.classList.remove(SHIFT_CLASS);
    row.style.removeProperty("--vt-drop-shift-y");
    row.style.removeProperty("--vt-ripple-delay");
    clearRipple(row);
  }
  state.shifted = [];
  const list = getLibraryList(doc);
  if (list) {
    if (state.reserveMode === "spacer") {
      let spacer: HTMLElement | null = state.spacer?.isConnected
        ? state.spacer
        : null;
      if (!spacer) {
        const next = list.nextElementSibling as HTMLElement | null;
        if (next?.classList?.contains(SPACER_CLASS)) spacer = next;
      }
      if (spacer) {
        state.spacer = spacer;
        spacer.style.removeProperty("transition");
        spacer.style.height = "0px";
      }
    } else if (state.savedPaddingBottom) {
      list.style.paddingBottom = state.savedPaddingBottom;
    } else {
      list.style.removeProperty("padding-bottom");
    }
  }
  state.slot = -1;
  state.kind = null;
  state.draggedId = null;
}

function clearPreview(doc: Document): void {
  clearShiftPreview(doc);
  hideIndicator(doc);
}

/**
 * Remove a collection-drop preview gap (shifted rows + list bottom padding)
 * in one synchronous layout commit. Used once the new library row has been
 * inserted so the row takes the gap's place without any intermediate extra
 * blank or height jump for the elements below the library section.
 */
function clearCollectionPreviewGeometry(
  doc: Document,
  list: HTMLElement,
  shifted: HTMLElement[],
  savedPaddingBottom: string | null,
  reserveMode: DropPreviewState["reserveMode"],
): void {
  const savedListTransition = {
    value: list.style.getPropertyValue("transition"),
    priority: list.style.getPropertyPriority("transition"),
  };
  const savedRowTransitions = shifted.map((row) => ({
    row,
    value: row.style.getPropertyValue("transition"),
    priority: row.style.getPropertyPriority("transition"),
  }));
  const spacer =
    reserveMode === "spacer" &&
    (list.nextElementSibling as HTMLElement | null)?.classList?.contains(
      SPACER_CLASS,
    )
      ? (list.nextElementSibling as HTMLElement)
      : null;

  list.style.setProperty("transition", "none", "important");
  if (spacer) spacer.style.setProperty("transition", "none", "important");
  for (const row of shifted) {
    row.style.setProperty("transition", "none", "important");
    row.classList.remove(SHIFT_CLASS);
    row.style.removeProperty("--vt-drop-shift-y");
    row.style.removeProperty("--vt-ripple-delay");
    clearRipple(row);
  }
  if (spacer) {
    // The new real row now occupies the gap: collapse the external spacer in
    // the same synchronous commit so total height never doubles.
    spacer.style.height = "0px";
  }
  if (savedPaddingBottom) {
    list.style.paddingBottom = savedPaddingBottom;
  } else {
    list.style.removeProperty("padding-bottom");
  }
  void list.offsetHeight;

  if (savedListTransition.value) {
    list.style.setProperty(
      "transition",
      savedListTransition.value,
      savedListTransition.priority,
    );
  } else {
    list.style.removeProperty("transition");
  }
  for (const s of savedRowTransitions) {
    if (s.value) s.row.style.setProperty("transition", s.value, s.priority);
    else s.row.style.removeProperty("transition");
  }
  if (reserveMode === "spacer") {
    // Restore normal scrolling/overflow and drop the now-empty spacer.
    teardownSpacerPreview(doc);
  } else {
    const state = getPreviewState(doc);
    state.reserveMode = null;
    state.spacer = null;
  }
  void doc;
}

/**
 * Keep a collection / library-entry drop gap frozen until the async native tab
 * sync inserts the new library row, then atomically replace the gap with the
 * real row (transitions disabled, single reflow). Without this the preview
 * padding/transforms ease back while the new row is already in the list,
 * briefly producing a second blank placeholder below it and shoving every
 * element below the library section.
 */
function beginCollectionDropSettle(
  doc: Document,
  state: DropPreviewState,
): void {
  const list = getLibraryList(doc);
  const win = doc.defaultView;
  if (!list || !win) {
    clearPreview(doc);
    return;
  }
  const shifted = state.shifted.slice();
  const savedPaddingBottom = state.savedPaddingBottom;
  const reserveMode = state.reserveMode;
  const beforeIds = new Set(
    getAllRows(list).map((row) => row.dataset.tabId ?? ""),
  );

  hideIndicator(doc);
  state.shifted = [];
  state.slot = -1;
  state.kind = null;
  state.draggedId = null;
  state.savedPaddingBottom = null;
  // The reserved preview gap already occupies the new row's exact height:
  // suppress the zero-height row expansion so replacing the gap with the real
  // row keeps the library section height constant.
  setLibraryRowExpandSuppressed(doc, true);

  let settled = false;
  let observer: MutationObserver | null = null;
  const timerRef: { id?: number } = {};

  const finish = () => {
    if (settled) return;
    settled = true;
    observer?.disconnect();
    if (timerRef.id !== undefined) win.clearTimeout(timerRef.id);
    const pending = (doc as any)[PENDING_COLLECTION_DROP_KEY] as
      | PendingCollectionDrop
      | undefined;
    if (pending?.finish === finish) {
      delete (doc as any)[PENDING_COLLECTION_DROP_KEY];
    }
    if (list.isConnected) {
      clearCollectionPreviewGeometry(
        doc,
        list,
        shifted,
        savedPaddingBottom,
        reserveMode,
      );
    }
    setLibraryRowExpandSuppressed(doc, false);
  };

  const pending: PendingCollectionDrop = { finish };
  (doc as any)[PENDING_COLLECTION_DROP_KEY] = pending;

  const obs = new win.MutationObserver(() => {
    for (const row of getAllRows(list)) {
      const id = row.dataset.tabId ?? "";
      if (id && !beforeIds.has(id)) {
        finish();
        return;
      }
    }
  });
  observer = obs;
  obs.observe(list, { childList: true });

  // Safety net if the drop is refused natively and no row is ever added.
  timerRef.id = win.setTimeout(() => finish(), 600);
}

/** Hard teardown only (init / destroy). Never call on a live release flight. */
function cleanupLibraryDragHard(doc: Document): void {
  const pending = (doc as any)[PENDING_COLLECTION_DROP_KEY] as
    | PendingCollectionDrop
    | undefined;
  if (pending) pending.finish();
  removeFloatDragImmediate(doc);
  teardownSpacerPreview(doc, true);
  const list = getLibraryList(doc);
  if (list) {
    for (const row of Array.from<HTMLElement>(
      list.querySelectorAll(`:scope > .${LIBRARY_BTN_CLASS}`),
    )) {
      row.classList.remove(LIBRARY_SOURCE_COLLAPSED_CLASS);
      if (row.hasAttribute("data-vt-source-proxy")) row.remove();
    }
    list.style.removeProperty("padding-bottom");
    list.classList.remove(SCROLL_FREE_CLASS);
    doc.getElementById(SIDEBAR_ID)?.classList.remove("vt-dragging");
  }
  setDraggingId(doc, null);
  const state = getPreviewState(doc);
  cancelIndicatorFade(doc, state);
  state.indicator?.remove();
  state.indicator = null;
  state.shifted = [];
  state.slot = -1;
  state.kind = null;
  state.draggedId = null;
  state.savedPaddingBottom = null;
  state.reserveMode = null;
  state.spacer = null;
  setLibraryRowExpandSuppressed(doc, false);
  setLibraryTabsSyncHold(doc, false);
}

/**
 * Reserve an exact one-row blank gap (height + non-collapsing margins) via
 * sibling transform shifts and list bottom padding. Geometry uses `offsetTop`
 * / `offsetHeight` (never `getBoundingClientRect()`), which are independent of
 * in-flight CSS transforms — so the placeholder height and line position are
 * exact on every frame and never drift mid-transition.
 */
function applyPreview(
  doc: Document,
  block: HTMLElement,
  list: HTMLElement,
  rows: HTMLElement[],
  slot: number,
  kind: NonNullable<DropPreviewState["kind"]>,
  draggedId: string | null,
  immediate = false,
): void {
  const state = getPreviewState(doc);
  if (
    state.kind === kind &&
    state.slot === slot &&
    state.draggedId === draggedId &&
    state.indicator?.isConnected &&
    state.indicator.style.opacity === "1"
  ) {
    return;
  }
  cancelIndicatorFade(doc, state);
  // A new preview invalidates any pending post-drag spacer teardown.
  clearSpacerTeardownTimer(doc, state);

  // Drop a stale spacer session left by an already-completed drag, then pick
  // the reservation model for this drag session: lists that are not scrollable
  // at rest must stay scroll-free during preview (external spacer), because
  // growing the scroll port itself introduces a scrollbar and lets Gecko's
  // drag autoscroll shift the whole library list upward.
  if (
    state.reserveMode === "spacer" &&
    state.kind === null &&
    (!state.spacer || !state.spacer.isConnected)
  ) {
    state.reserveMode = null;
    state.spacer = null;
  }
  if (!state.reserveMode) {
    state.reserveMode =
      list.scrollHeight > list.clientHeight + 1 ? "padding" : "spacer";
  }
  const useSpacer = state.reserveMode === "spacer";

  const firstSample = rows[0] ?? (getAllRows(list)[0] || null);
  const { mTop, mBottom } = getRowMargins(doc, firstSample);
  const rowHeight = firstSample
    ? firstSample.offsetHeight ||
      firstSample.getBoundingClientRect().height ||
      DEFAULT_ROW_HEIGHT_PX
    : DEFAULT_ROW_HEIGHT_PX;
  const shiftHeight = rowHeight + mTop + mBottom;
  const nextShifted: HTMLElement[] = [];
  let indicatorTop: number;

  const reserveBottom = (immediateCommit: boolean): void => {
    if (useSpacer) {
      ensureScrollFreePreview(doc, list, state);
      setSpacerHeight(doc, list, state, shiftHeight, immediateCommit);
    } else {
      list.style.paddingBottom = `${shiftHeight}px`;
    }
  };

  // On dragstart frame 1 the source proxy is already 0px tall, so easing
  // padding-bottom from 0 with the 0.2s CSS transition would drop total
  // list/sidebar height by a full row on the first painted frame. Freeze the
  // `list` transition ONLY for this immediate commit; afterwards the padding
  // stays at `shiftHeight` for every slot and re-entry transitions stay smooth.
  const freezeListPad = immediate && !useSpacer;
  const savedListTransition = freezeListPad
    ? {
        value: list.style.getPropertyValue("transition"),
        priority: list.style.getPropertyPriority("transition"),
      }
    : null;
  if (freezeListPad) {
    list.style.setProperty("transition", "none", "important");
  }

  if (rows.length === 0) {
    if (kind === "library-tab") {
      // Only one library tab and it is being dragged: keep the list exactly
      // one row tall via bottom reservation and put the blank line at origin.
      reserveBottom(immediate);
      indicatorTop = mTop + rowHeight / 2;
    } else {
      const empty = block.querySelector(
        `.${LIBRARY_EMPTY_CLASS}`,
      ) as HTMLElement | null;
      const listRect = list.getBoundingClientRect();
      const emptyRect = empty?.getBoundingClientRect();
      indicatorTop = emptyRect
        ? emptyRect.top - listRect.top + list.scrollTop + emptyRect.height / 2
        : rowHeight / 2;
    }
  } else {
    // Reserve the collapsed source row's full pitch at the list bottom (or
    // outside the list in scroll-free mode) so total height never changes.
    reserveBottom(immediate);

    if (slot < rows.length) {
      // Unshifted layout border-top of the row that will sit right below the
      // blank box == exact border-top of the new row after it lands there.
      indicatorTop = rows[slot].offsetTop + rowHeight / 2;
      for (let i = slot; i < rows.length; i++) nextShifted.push(rows[i]);
    } else {
      const last = rows[rows.length - 1];
      indicatorTop =
        last.offsetTop +
        (last.offsetHeight || rowHeight) +
        mBottom +
        mTop +
        rowHeight / 2;
    }
  }

  // Commit the frozen bottom reservation to layout before restoring `list`
  // transition (sibling transforms below still handle their own freeze).
  if (freezeListPad && savedListTransition) {
    void list.offsetHeight;
    if (savedListTransition.value) {
      list.style.setProperty(
        "transition",
        savedListTransition.value,
        savedListTransition.priority,
      );
    } else {
      list.style.removeProperty("transition");
    }
  }

  // Diff-shift rows so rows that stay shifted do not restart their transition.
  const nextSet = new Set(nextShifted);
  for (const row of state.shifted) {
    if (!nextSet.has(row)) {
      row.classList.remove(SHIFT_CLASS);
      row.style.removeProperty("--vt-drop-shift-y");
      row.style.removeProperty("--vt-ripple-delay");
      clearRipple(row);
    }
  }

  const rowTargets = rows.length ? rows : [];
  const savedRowTransitions = immediate
    ? rowTargets.map((row) => ({
        row,
        value: row.style.getPropertyValue("transition"),
        priority: row.style.getPropertyPriority("transition"),
      }))
    : [];
  if (immediate) {
    for (const row of rowTargets) {
      row.style.setProperty("transition", "none", "important");
    }
  }

  for (let i = 0; i < nextShifted.length; i++) {
    const row = nextShifted[i];
    row.style.setProperty("--vt-drop-shift-y", `${shiftHeight}px`);
    row.style.setProperty(
      "--vt-ripple-delay",
      immediate ? "0ms" : `${i * RIPPLE_STAGGER_MS}ms`,
    );
    row.classList.add(SHIFT_CLASS);
  }

  const indicatorTopPx = `${Math.round(indicatorTop * 100) / 100}px`;
  let indicator = state.indicator;
  if (!indicator || indicator.parentElement !== list) {
    indicator?.remove();
    indicator = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    indicator.className = LIBRARY_INDICATOR_CLASS;
    indicator.style.top = indicatorTopPx;
    indicator.style.setProperty("--vt-indicator-scale", immediate ? "1" : "0");
    list.appendChild(indicator);
    if (!immediate) void indicator.offsetHeight;
  }

  if (immediate) {
    indicator.style.setProperty("transition", "none", "important");
    indicator.style.top = indicatorTopPx;
    indicator.style.setProperty("--vt-indicator-scale", "1");
    indicator.style.opacity = "1";
    // Commit the origin blank gap and line positions BEFORE any paint so no
    // sibling row moves on frame 1 and the placeholder is immediately full-size.
    void list.offsetHeight;
    for (const s of savedRowTransitions) {
      if (s.value) s.row.style.setProperty("transition", s.value, s.priority);
      else s.row.style.removeProperty("transition");
    }
    indicator.style.removeProperty("transition");
  } else {
    indicator.style.top = indicatorTopPx;
    indicator.style.setProperty("--vt-indicator-scale", "1");
    indicator.style.opacity = "1";
  }

  state.indicator = indicator;
  state.shifted = nextShifted;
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
 * Insertion plan for a NEW library tab dropped at `slot`. When the slot lies
 * inside the pinned prefix (e.g. above Zotero's default pinned first library
 * tab), the new tab must be created pinned — otherwise `Zotero_Tabs.add()`
 * clamps unpinned tabs to `firstUnpinnedIndex` and the tab can never land at
 * position 0.
 */
export function computeLibraryInsertPlan(
  entries: LibraryTabEntry[],
  slot: number,
  pinnedCount: number,
): { index: number; pinned: boolean } {
  const clampedSlot = Math.max(0, Math.min(slot, entries.length));
  if (entries.length === 0) return { index: pinnedCount, pinned: false };
  if (clampedSlot < pinnedCount) {
    const anchor = entries[clampedSlot];
    return {
      index: anchor ? anchor.nativeIndex : pinnedCount,
      pinned: true,
    };
  }
  return {
    index: computeNativeInsertIndex(entries, clampedSlot, pinnedCount),
    pinned: false,
  };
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

  // Library-level row dragged from the main-pane collection tree.
  let rawEntry = "";
  try {
    rawEntry = dataTransfer.getData(LIBRARY_ENTRY_TRANSFER_TYPE);
  } catch {
    rawEntry = "";
  }
  if (rawEntry) {
    let entry: any = null;
    try {
      entry = JSON.parse(rawEntry);
    } catch {
      entry = null;
    }
    const list: any[] = Array.isArray(entry) ? entry : entry ? [entry] : [];
    const valid = list.filter(
      (it) => it && typeof it.treeViewID === "string" && it.treeViewID,
    );
    if (!valid.length) return;
    const plan = computeLibraryInsertPlan(
      getLibraryTabEntries(doc),
      slot,
      getFirstUnpinnedIndex(ztabs),
    );
    let index = plan.index;
    let select = true;
    for (const item of valid) {
      const treeViewID = item.treeViewID as string;
      ztabs.addLibraryTab({
        title: typeof item.title === "string" ? item.title : undefined,
        icon:
          typeof item.icon === "string" && item.icon ? item.icon : undefined,
        state: {
          collections: [treeViewID],
          focusedCollection: treeViewID,
        },
        index: index++,
        pinned: plan.pinned,
        select,
      });
      select = false;
    }
    return;
  }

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

  const plan = computeLibraryInsertPlan(
    getLibraryTabEntries(doc),
    slot,
    getFirstUnpinnedIndex(ztabs),
  );
  let index = plan.index;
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
      pinned: plan.pinned,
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
  const clampedSlot = Math.max(0, Math.min(slot, others.length));

  // Pinned tabs are reorderable within the pinned prefix and unpin when
  // dropped below it. An unpinned tab dropped above/inside the pinned prefix
  // (e.g. before Zotero's default pinned first library tab) is pinned first:
  // Zotero's native `move()` clamps unpinned tabs to `firstUnpinnedIndex`, so
  // without pinning it can never occupy slot 0.
  const willUnpin = source.pinned && clampedSlot > otherPinnedCount;
  const willPin = !source.pinned && clampedSlot < otherPinnedCount;

  // If the resulting library-tab order is unchanged, don't touch the native
  // tab bar (Zotero's move() would still shift it relative to normal tabs).
  const expected = others.slice();
  expected.splice(clampedSlot, 0, source);
  if (expected.every((entry, index) => entry.id === entries[index].id)) return;

  try {
    if (willUnpin || willPin) {
      if (typeof ztabs.setPinned !== "function") return;
      ztabs.setPinned(draggedId, willPin);
      entries = getLibraryTabEntries(doc);
    }
    const currentSource = entries.find((entry) => entry.id === draggedId);
    if (!currentSource) return;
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
  cleanupLibraryDragHard(doc);
  // Mount the persistent bottom-reservation spacer now so its height is a
  // long-established 0px before the first preview (CSS transition runs on the
  // very first growth instead of popping in).
  getLibrarySpacer(doc, list, getPreviewState(doc));

  // Per-drag release guard: native `drop` fires before `dragend`. Once drop (or
  // the first dragend) starts a flight, any later dragend only clears flags and
  // never tears down or redirects the active flight.
  let releaseStarted = false;

  /** Clear session flags/preview bookkeeping WITHOUT touching row geometry. */
  const clearSessionBookkeeping = () => {
    sidebar.classList.remove("vt-dragging");
    setDraggingId(doc, null);
    hideIndicator(doc);
    const ps = getPreviewState(doc);
    ps.shifted = [];
    ps.slot = -1;
    ps.kind = null;
    ps.draggedId = null;
    ps.savedPaddingBottom = null;
  };

  const onDragStart = (ev: Event) => {
    const e = ev as DragEvent;
    const target = e.target as Element | null;
    const row = target?.closest(`.${LIBRARY_BTN_CLASS}`) as HTMLElement | null;
    if (!row || !row.draggable || row.hasAttribute("data-vt-source-proxy")) {
      return;
    }
    const id = row.dataset.tabId;
    if (!id) return;
    const ztabs = getZoteroTabs(doc) as any;
    const libCount = getLibraryTabEntries(doc).length;
    const rawTab = Array.isArray(ztabs?._tabs)
      ? ztabs._tabs.find((t: any) => String(t.id) === id)
      : undefined;
    if (
      !canDragLibraryTab(
        ztabs,
        { pinned: !!rawTab?.pinned, movable: rawTab?.movable },
        libCount,
      )
    ) {
      // Single library tab must never be dragged (not even cross-window).
      row.draggable = false;
      try {
        e.preventDefault();
      } catch {
        // Ignore protected-event errors.
      }
      return;
    }

    const pendingDrop = (doc as any)[PENDING_COLLECTION_DROP_KEY] as
      | PendingCollectionDrop
      | undefined;
    if (pendingDrop) pendingDrop.finish();

    // Remove any leftover spacer session before measuring the clean rest
    // geometry of the list.
    teardownSpacerPreview(doc);

    // Clean any leftover preview from an interrupted prior drag.
    for (const old of Array.from<HTMLElement>(
      list.querySelectorAll(":scope > .vt-drop-preview-shift"),
    )) {
      old.classList.remove(SHIFT_CLASS);
      (old as HTMLElement).style.removeProperty("--vt-drop-shift-y");
      (old as HTMLElement).style.removeProperty("--vt-ripple-delay");
    }
    const prev = getPreviewState(doc);
    prev.shifted = [];
    prev.savedPaddingBottom = null;
    list.style.removeProperty("padding-bottom");
    releaseStarted = false;

    // Decide the reservation model BEFORE the source row collapses, while the
    // list still has its natural rest geometry.
    prev.reserveMode =
      list.scrollHeight > list.clientHeight + 1 ? "padding" : "spacer";

    const savedPaddingBottom = list.style.paddingBottom;
    prev.savedPaddingBottom = savedPaddingBottom;

    setDraggingId(doc, id);
    // Creates the 0-height source proxy at the exact source DOM slot and turns
    // the original row into the floating card (same as normal item drags).
    startFloatDrag(doc, row, e, "library");
    setLibraryTabsSyncHold(doc, true);
    sidebar.classList.add("vt-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.setData(LIBRARY_TRANSFER_TYPE, id);
      e.dataTransfer.effectAllowed = "move";
    }
    hideCard(doc, null, 0);

    // Synchronously open the origin blank placeholder + insertion line on
    // frame 1 (no 0ms timer collapse, no first-frame height pop), keeping all
    // other rows at their exact pre-drag screen positions.
    const proxy = list.querySelector<HTMLElement>(
      `:scope > [data-vt-source-proxy]`,
    );
    const rows = getLayoutRows(list);
    let originSlot = rows.length;
    if (proxy) {
      let sib = proxy.nextElementSibling as HTMLElement | null;
      while (sib) {
        if (rows.includes(sib)) {
          originSlot = rows.indexOf(sib);
          break;
        }
        sib = sib.nextElementSibling as HTMLElement | null;
      }
    }
    const minSlot = 0;
    originSlot = Math.max(minSlot, Math.min(originSlot, rows.length));
    applyPreview(doc, block, list, rows, originSlot, "library-tab", id, true);
  };

  const onDragEnd = () => {
    if ((doc as any)[PENDING_COLLECTION_DROP_KEY]) {
      // External collection / library-entry drop already handled; its preview
      // geometry is settled when the new library row is inserted.
      return;
    }
    if (releaseStarted) {
      // Flight is already running (started by `drop` or an earlier handler).
      sidebar.classList.remove("vt-dragging");
      setDraggingId(doc, null);
      return;
    }
    if (!getDraggingId(doc)) {
      // Non-library drag (external collection/search/item) ended without a
      // valid drop — clear any leftover preview and leave float state alone.
      clearPreview(doc);
      if (getPreviewState(doc).reserveMode === "spacer") {
        scheduleSpacerTeardown(doc, SPACER_FADE_MS);
      } else {
        finishLibraryPreviewSession(doc);
      }
      return;
    }
    releaseStarted = true;
    const savedPb = getPreviewState(doc).savedPaddingBottom ?? "";
    setLibraryFloatDropTarget(doc, undefined, savedPb);
    clearSessionBookkeeping();
    finishFloatDrag(doc, "cancel", () => {
      setLibraryTabsSyncHold(doc, false);
      finishLibraryPreviewSession(doc);
    });
  };

  // Library-tab reorder previews exist ONLY inside the library-tabs area.
  // Moving the pointer anywhere else (normal tabs, categories, outside the
  // sidebar) smoothly closes the gap preview and hides the insertion line.
  const onDragOver = (ev: Event) => {
    const e = ev as DragEvent;
    if ((doc as any)[PENDING_COLLECTION_DROP_KEY]) return;
    const activeDragId = getDraggingId(doc);
    const kind = activeDragId ? "library-tab" : kindOf(e.dataTransfer);
    if (!kind) return;

    if (kind === "library-tab") {
      if (!isLibraryReorderPoint(doc, e.clientX, e.clientY)) {
        clearShiftPreview(doc);
        hideIndicator(doc);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rows = getLayoutRows(list);
      // Any library tab may be dropped at slot 0 (before the pinned first
      // tab); reorderLibraryTab handles pinning the dragged tab when needed.
      const minSlot = 0;
      const slot = computeSlotForRows(rows, e.clientY, minSlot);
      applyPreview(doc, block, list, rows, slot, "library-tab", activeDragId);
      return;
    }

    // External collection / saved-search drop preview (unchanged scope).
    if (!isLibrarySectionPointer(doc, e.clientY)) {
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
    const rows = getAllRows(list);
    const minSlot = 0;
    const slot = computeSlotForRows(rows, e.clientY, minSlot);
    applyPreview(doc, block, list, rows, slot, kind, null);
  };

  const onDragLeave = (ev: Event) => {
    const e = ev as DragEvent;
    if ((doc as any)[PENDING_COLLECTION_DROP_KEY]) return;
    if (sidebar.contains(e.relatedTarget as Node | null)) return;
    if (getDraggingId(doc)) {
      clearShiftPreview(doc);
      hideIndicator(doc);
      return;
    }
    clearPreview(doc);
    // Cross-window drags never fire `dragend` in this document when they leave
    // back to window A — release the bottom reservation / spacer session here.
    if (getPreviewState(doc).reserveMode === "spacer") {
      scheduleSpacerTeardown(doc, SPACER_FADE_MS);
    } else {
      finishLibraryPreviewSession(doc);
    }
  };

  const onDrop = (ev: Event) => {
    const e = ev as DragEvent;
    if ((doc as any)[PENDING_COLLECTION_DROP_KEY]) return;
    const activeDragId = getDraggingId(doc);
    const kind = activeDragId ? "library-tab" : kindOf(e.dataTransfer);
    if (!kind) return;
    if (kind === "collection" && !isLibrarySectionPointer(doc, e.clientY)) {
      clearPreview(doc);
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    if (kind === "collection") {
      // Main-pane library-level row / collection drop into window B: keep B on
      // top instead of letting Windows OLE hand focus back to source window A.
      keepWindowForegroundAfterExternalDrop(doc);
      const rows = getAllRows(list);
      const slot = computeSlotForRows(rows, e.clientY, 0);
      beginCollectionDropSettle(doc, getPreviewState(doc));
      void openDroppedObjects(doc, e.dataTransfer!, slot);
      return;
    }

    if (releaseStarted || !activeDragId) return;
    const validDrop = isLibraryReorderPoint(doc, e.clientX, e.clientY);
    const draggedId =
      e.dataTransfer?.getData(LIBRARY_TRANSFER_TYPE) || activeDragId;

    if (!validDrop || !draggedId) {
      // Invalid drop inside sidebar: treat exactly like normal-tab invalid
      // release — pin origin placeholder immediately and fly back to it.
      releaseStarted = true;
      const savedPb = getPreviewState(doc).savedPaddingBottom ?? "";
      setLibraryFloatDropTarget(doc, undefined, savedPb);
      clearSessionBookkeeping();
      finishFloatDrag(doc, "cancel", () => {
        setLibraryTabsSyncHold(doc, false);
        finishLibraryPreviewSession(doc);
      });
      return;
    }

    const rows = getLayoutRows(list);
    const minSlot = 0;
    const slot = Math.max(
      minSlot,
      Math.min(computeSlotForRows(rows, e.clientY, minSlot), rows.length),
    );
    const anchorTabId =
      slot < rows.length ? rows[slot].dataset.tabId || null : null;
    const savedPb = getPreviewState(doc).savedPaddingBottom ?? "";

    releaseStarted = true;
    reorderLibraryTab(doc, draggedId, slot);
    setLibraryFloatDropTarget(doc, anchorTabId, savedPb);
    clearSessionBookkeeping();
    finishFloatDrag(doc, "land", () => {
      setLibraryTabsSyncHold(doc, false);
      finishLibraryPreviewSession(doc);
    });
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
  initLibraryRowDragSource(doc);
}

export function destroyLibraryTabDrop(doc: Document): void {
  destroyLibraryRowDragSource(doc);
  removeBoundListeners(doc);
  cleanupLibraryDragHard(doc);
}

const CROSS_LIBRARY_PLACEHOLDER_ID = "__bvt_cross_window_library__";

/** True when (clientX, clientY) is inside this window's library-tab reorder area. */
export function isCrossWindowLibraryPoint(
  doc: Document,
  clientX: number,
  clientY: number,
): boolean {
  return isLibraryReorderPoint(doc, clientX, clientY);
}

/**
 * Cross-window library-tab preview on target window B. Reuses the exact local
 * spacer/padding reservation, row shifts and insertion line (`applyPreview`)
 * without touching B's local `draggingId` (so B's own handlers stay inert and
 * `beginCollectionDropSettle` can freeze the gap on drop). Returns the slot
 * among ALL library rows (0-based, including pinned prefix) or -1 when outside
 * the library reorder area.
 */
export function applyCrossWindowLibraryPreview(
  doc: Document,
  clientX: number,
  clientY: number,
): number {
  const block = getLibraryBlock(doc);
  const list = getLibraryList(doc);
  if (!block?.isConnected || !list?.isConnected) return -1;
  if (!isLibraryReorderPoint(doc, clientX, clientY)) {
    clearCrossWindowLibraryPreview(doc);
    return -1;
  }
  const rows = getLayoutRows(list);
  const slot = Math.max(
    0,
    Math.min(computeSlotForRows(rows, clientY, 0), rows.length),
  );
  applyPreview(
    doc,
    block,
    list,
    rows,
    slot,
    "library-tab",
    CROSS_LIBRARY_PLACEHOLDER_ID,
    false,
  );
  return slot;
}

/** Ease-out close of the cross-window library preview gap (on leave / cancel). */
export function clearCrossWindowLibraryPreview(doc: Document): void {
  clearPreview(doc);
  const state = getPreviewState(doc);
  state.slot = -1;
  state.kind = null;
  state.draggedId = null;
  if (state.reserveMode === "spacer") {
    scheduleSpacerTeardown(doc, SPACER_FADE_MS);
  }
}

/**
 * Freeze the previewed library gap until the transferred/new library row
 * appears in the list, then atomically swap the reservation for the row.
 */
export function settleCrossWindowLibraryDrop(doc: Document): void {
  const ps = getPreviewState(doc);
  if (ps.slot === -1 && !ps.indicator) {
    clearPreview(doc);
    return;
  }
  beginCollectionDropSettle(doc, ps);
}

/** Hard cleanup of source window A's library drag visuals after a cross-window drop. */
export function hardResetLibraryDragForCrossWindow(doc: Document): void {
  cleanupLibraryDragHard(doc);
}
