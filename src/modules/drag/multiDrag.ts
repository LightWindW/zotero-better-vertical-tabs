/**
 * Multi-tab drag: source-side collapse/restore and drop helpers.
 *
 * When the user starts dragging a SELECTED tab (selection size > 1), every
 * selected row collapses instantly out of layout (no in-place fade animation)
 * while the floating card stack represents the whole selection at the cursor.
 * The ordered tabIds are stashed on the document for the drop handlers and
 * the cascade release; the drag previews derive their heights from the real
 * rows (drag/dragRowMetrics.ts) — the topmost dragged row stands for the
 * one-row insertion gap.
 *
 * On cancel (dragend without a drop) the source rows only restore their blank
 * placeholder height while hidden, and the floating cards fly back to reveal
 * their labels on arrival; on a successful drop the re-render replaces the DOM
 * and the release marks (multiTabRelease.ts) take over.
 */

import { getOpenedPDFs } from "../track/itemTracker";
import { dispatchVtEvent } from "../core/events";
import type { ItemTabEntry } from "../track/dataStore";
import { clearTabSelection } from "./multiSelect";
import { markMultiTabRelease } from "../render/multiTabRelease";
import { measureRowGeometry, type RowGeometry } from "../render/boxMeasure";
import { HIDDEN_ROW_ATTR } from "./floatDragCard";
import { setMultiCancelTargets } from "./itemDragState";

const DRAG_IDS_KEY = "__vtMultiDragTabIds";
export const MULTI_SOURCE_CLASS = "vt-multi-source-collapse";
/** Kept slightly longer than the 280ms return flight so rows stay hidden. */
const RESTORE_CLEANUP_MS = 340;
const CLEANUP_TIMERS_KEY = "__vtMultiDragCleanupTimers";
const CANCEL_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function getCleanupTimers(doc: Document): Set<ReturnType<typeof setTimeout>> {
  let timers = (doc as any)[CLEANUP_TIMERS_KEY] as
    | Set<ReturnType<typeof setTimeout>>
    | undefined;
  if (!timers) {
    timers = new Set();
    (doc as any)[CLEANUP_TIMERS_KEY] = timers;
  }
  return timers;
}

/** setTimeout tracked per document so destroyMultiDrag can cancel it. */
function scheduleCleanup(doc: Document, fn: () => void, delayMs: number): void {
  const timers = getCleanupTimers(doc);
  const timer = setTimeout(() => {
    timers.delete(timer);
    fn();
  }, delayMs);
  timers.add(timer);
}

function findRow(doc: Document, tabId: string): HTMLElement | null {
  const rows = doc.querySelectorAll<HTMLElement>(
    `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
  );
  for (const row of rows) {
    if (row.classList.contains("vt-drag-float-card")) continue;
    if (row.hasAttribute("data-vt-source-proxy")) continue;
    return row;
  }
  return null;
}

/** Stash the ordered (visual) tabIds of the multi drag. */
export function startMultiDrag(doc: Document, orderedTabIds: string[]): void {
  (doc as any)[DRAG_IDS_KEY] = orderedTabIds;
}

/**
 * Collapse all selected rows (call inside rAF, after image capture).
 *
 * The collapse is INSTANT (no fade/collapse transition in place): every
 * selected row is simultaneously represented by a floating card at the
 * cursor, so playing the old 0.25s disappearing animation at the origin would
 * leave ghost rows behind while the cards have already moved away.
 */
export function collapseMultiDragSource(doc: Document): void {
  const ids = (doc as any)[DRAG_IDS_KEY] as string[] | undefined;
  if (!ids) return;
  const rows = ids
    .map((id) => findRow(doc, id))
    .filter((r): r is HTMLElement => !!r);
  if (!rows.length) return;
  // Measure natural geometry (content-box heights!) and pin all rows.
  const geometries = rows.map((row) => measureRowGeometry(doc, row));
  rows.forEach((row, i) => {
    row.classList.add(MULTI_SOURCE_CLASS);
    // Freeze the class transition so the origin rows disappear on this frame,
    // not via the legacy 0.25s fade/shrink animation.
    row.style.setProperty("transition", "none", "important");
    row.style.height = `${geometries[i].content}px`;
    row.style.opacity = "1";
  });
  // Commit the natural state with ONE reflow, then zero everything —
  // min-height would otherwise block the collapse at 36px, and residual
  // padding would leave an 8px sliver per row.
  void rows[0].offsetHeight;
  for (const row of rows) {
    row.style.minHeight = "0px";
    row.style.height = "0px";
    row.style.paddingTop = "0px";
    row.style.paddingBottom = "0px";
    row.style.marginTop = "0px";
    row.style.marginBottom = "0px";
    row.style.opacity = "0";
  }
}

/** The ordered tabIds of the active multi drag, or null for single/no drag. */
export function getMultiDragTabIds(doc: Document): string[] | null {
  const ids = (doc as any)[DRAG_IDS_KEY] as string[] | undefined;
  return ids && ids.length ? ids : null;
}

/** IntersectionObserver-free helper: natural row margins (CSS px). */
function readRowMargins(
  doc: Document,
  el: HTMLElement,
): { top: number; bottom: number; left: number; right: number } {
  const cs = doc.defaultView?.getComputedStyle(el);
  const px = (v: string | undefined) => {
    const n = parseFloat(v || "");
    return Number.isFinite(n) ? n : 4;
  };
  return {
    top: px(cs?.marginTop),
    bottom: px(cs?.marginBottom),
    left: px(cs?.marginLeft),
    right: px(cs?.marginRight),
  };
}

/**
 * dragend: on cancel every selected row's original slot eases open as a
 * BLANK placeholder (height transition at the release instant; labels stay
 * hidden), and every floating card flies back to its own slot where it is
 * revealed on arrival. Returns the final target rects to finishFloatDrag via
 * setMultiCancelTargets so the flight pins immutable landing coordinates.
 */
export function endMultiDrag(doc: Document, dropped: boolean): void {
  const ids = (doc as any)[DRAG_IDS_KEY] as string[] | undefined;
  delete (doc as any)[DRAG_IDS_KEY];
  if (!ids || dropped) return;

  // Resolve real rows for every selected tab; the grabbed tab's row became the
  // top floating card (skipped by findRow), represented in the list by its
  // source proxy.
  const rowsById = new Map<string, HTMLElement>();
  let proxy: HTMLElement | null = null;
  let proxyId = "";
  for (const tabId of ids) {
    const row = findRow(doc, tabId);
    if (row) {
      rowsById.set(tabId, row);
      continue;
    }
    const candidate = doc.querySelector<HTMLElement>(
      `[data-vt-source-proxy][data-tab-id="${CSS.escape(tabId)}"]`,
    );
    if (candidate) {
      proxy = candidate;
      proxyId = tabId;
    }
  }
  const rows = Array.from(rowsById.values());
  if (!rows.length && !proxy) return;

  // ── Phase 1: measure natural geometry + FINAL layout rects (frozen) ──
  // All rows share a 0 height/0 margin collapsed state, so their live rects
  // are identical and useless as flight targets. Temporarily restore every
  // selected row (and the grabbed row's proxy at its final placeholder size)
  // in the same task, measure, then collapse again before the paint.
  const geometries = new Map<string, RowGeometry>();
  const savedRowTransform = new Map<
    HTMLElement,
    { value: string; priority: string }
  >();
  for (const [id, row] of rowsById) {
    row.style.setProperty("transition", "none", "important");
    savedRowTransform.set(row, {
      value: row.style.getPropertyValue("transform"),
      priority: row.style.getPropertyPriority("transform"),
    });
    row.style.setProperty("transform", "none", "important");
    row.style.removeProperty("height");
    row.style.removeProperty("min-height");
    row.style.removeProperty("padding-top");
    row.style.removeProperty("padding-bottom");
    row.style.removeProperty("margin-top");
    row.style.removeProperty("margin-bottom");
    geometries.set(id, measureRowGeometry(doc, row));
  }

  let savedProxyCss = "";
  if (proxy) {
    savedProxyCss = proxy.style.cssText;
    const sampleRow = rows[0] || null;
    const margins = sampleRow
      ? readRowMargins(doc, sampleRow)
      : { top: 4, bottom: 4, left: 4, right: 4 };
    const srcH = parseFloat(proxy.dataset.vtSourceHeight || "");
    let targetH = Number.isFinite(srcH) && srcH > 0 ? srcH : 0;
    if (!targetH) {
      // Rows are restored to their natural layout in Phase 1, so the rect
      // height is the exact border-box placeholder size the proxy needs.
      for (const row of rowsById.values()) {
        targetH = row.getBoundingClientRect().height;
        break;
      }
    }
    if (!targetH) targetH = 36;
    proxy.style.setProperty("transition", "none", "important");
    proxy.style.setProperty("transform", "none", "important");
    proxy.style.setProperty("box-sizing", "border-box", "important");
    proxy.style.setProperty("min-height", "0px", "important");
    proxy.style.setProperty("padding-top", "0px", "important");
    proxy.style.setProperty("padding-bottom", "0px", "important");
    proxy.style.setProperty("margin-top", `${margins.top}px`, "important");
    proxy.style.setProperty(
      "margin-bottom",
      `${margins.bottom}px`,
      "important",
    );
    proxy.style.setProperty("margin-left", `${margins.left}px`, "important");
    proxy.style.setProperty("margin-right", `${margins.right}px`, "important");
    proxy.style.setProperty("height", `${targetH}px`, "important");
  }

  const reflowEl = rows[0] || proxy;
  if (reflowEl) void reflowEl.offsetHeight;

  const targets: Record<string, { left: number; top: number }> = {};
  for (const [id, row] of rowsById) {
    const r = row.getBoundingClientRect();
    targets[id] = { left: r.left, top: r.top };
  }
  if (proxy && proxyId) {
    const r = proxy.getBoundingClientRect();
    targets[proxyId] = { left: r.left, top: r.top };
  }
  setMultiCancelTargets(doc, targets);

  // Restore the proxy to its collapsed pre-release state (pinStaticReturnSlot
  // will start its own 0 -> full height transition in the same task).
  if (proxy) {
    proxy.style.cssText = savedProxyCss;
  }

  // ── Phase 2: collapse every row back to 0 (frozen) ──
  for (const row of rowsById.values()) {
    const saved = savedRowTransform.get(row);
    if (saved?.value) {
      row.style.setProperty("transform", saved.value, saved.priority);
    } else {
      row.style.removeProperty("transform");
    }
    row.style.setProperty("transition", "none", "important");
    row.style.minHeight = "0px";
    row.style.height = "0px";
    row.style.paddingTop = "0px";
    row.style.paddingBottom = "0px";
    row.style.marginTop = "0px";
    row.style.marginBottom = "0px";
    row.style.opacity = "0";
    row.style.visibility = "hidden";
    row.setAttribute(HIDDEN_ROW_ATTR, "1");
  }
  if (rows[0]) void rows[0].offsetHeight;

  // ── Phase 3: release frame — height placeholders ease open (blank) ──
  for (const [id, row] of rowsById) {
    const geometry = geometries.get(id)!;
    // Explicit inline transition: preview-shift classes have their own later
    // transition rule which would otherwise override the class height ease.
    row.style.setProperty(
      "transition",
      `height 0.25s ${CANCEL_EASE}, padding-top 0.25s ${CANCEL_EASE}, padding-bottom 0.25s ${CANCEL_EASE}, margin-top 0.25s ${CANCEL_EASE}, margin-bottom 0.25s ${CANCEL_EASE}, transform 0.25s ease-out`,
      "",
    );
    row.style.height = `${geometry.content}px`;
    row.style.paddingTop = `${geometry.padTop}px`;
    row.style.paddingBottom = `${geometry.padBottom}px`;
    row.style.marginTop = `${geometry.marginTop}px`;
    row.style.marginBottom = `${geometry.marginBottom}px`;
    row.style.opacity = "1";
    scheduleCleanup(
      doc,
      () => {
        if (!row.isConnected) return;
        row.classList.remove(MULTI_SOURCE_CLASS);
        row.style.removeProperty("transition");
        row.style.height = "";
        row.style.minHeight = "";
        row.style.paddingTop = "";
        row.style.paddingBottom = "";
        row.style.marginTop = "";
        row.style.marginBottom = "";
        row.style.opacity = "";
      },
      RESTORE_CLEANUP_MS,
    );
  }
}

/** Build ItemTabEntry[] (visual order) for the data-layer insertion. */
export function buildMultiEntries(
  orderedTabIds: string[],
  doc?: Document,
): ItemTabEntry[] {
  const pdfs = getOpenedPDFs(doc);
  const entries: ItemTabEntry[] = [];
  for (const tabId of orderedTabIds) {
    const pdf = pdfs.find((p) => p.tabId === tabId);
    if (pdf) entries.push({ itemId: pdf.itemId, tabId });
  }
  return entries;
}

/**
 * Unified multi-drop commit: clear the selection (per the confirmed
 * behavior), mark the cascade release for the next re-render, and dispatch
 * the contiguous-block move.
 */
export function dispatchMultiDrop(
  doc: Document,
  target: {
    categoryId: string; // real id or "__uncategorized__"
    insertBeforeTabId?: string; // undefined = append to end
    releaseTabIds: string[]; // visual order, for the cascade animation
  },
): void {
  const entries = buildMultiEntries(target.releaseTabIds, doc);
  clearTabSelection(doc);
  markMultiTabRelease(doc, target.releaseTabIds);
  dispatchVtEvent(doc, "vertical-tabs:move-items", {
    categoryId: target.categoryId,
    entries,
    insertBeforeTabId: target.insertBeforeTabId,
  });
}

export function destroyMultiDrag(doc: Document): void {
  delete (doc as any)[DRAG_IDS_KEY];
  const timers = (doc as any)[CLEANUP_TIMERS_KEY] as
    | Set<ReturnType<typeof setTimeout>>
    | undefined;
  if (timers) {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }
  delete (doc as any)[CLEANUP_TIMERS_KEY];
}
