/**
 * Drag-time row metrics: the single place that measures the REAL layout
 * heights used by the drag previews.
 *
 * Measured facts about the real CSS (`.vertical-tabs-items` / vertical-tabs-item):
 * - Rows are border-box, so `getBoundingClientRect().height` is the full row.
 * - Rows carry `margin: 0` and their items container `padding: 0` so outer
 *   Hit Areas touch neighbours gaplessly (visual breathing room is drawn by
 *   the inset `.vt-row-surface` child, inside the row box). Live-computed
 *   margins still drive all sums below, so measured `gap` and `edgeMargins`
 *   are 0 with the current CSS (non-zero mocked margins still compute too).
 *
 * Measurement is cached per container for one drag session —
 * `invalidateRowHeightCache()` runs on dragstart AND dragend (a canceled drag
 * leaves its source rows collapsed without a re-render, so a following
 * external drag must not reuse the short cached sums).
 */

import { getDraggedRowHeight, getDragSourceCategoryId } from "./itemDragState";
import { MULTI_SOURCE_CLASS } from "./multiDrag";

const ITEMS_SELECTOR = ":scope > .vertical-tabs-items";
const ROW_SELECTOR = ":scope > .vertical-tabs-item";
const ITEM_MIN_HEIGHT_VAR = "--vt-item-min-height";
/** Rows collapsed as drag sources (single / multi) take no layout space. */
const COLLAPSED_SOURCE_CLASSES = [
  "vt-drag-source-collapsed",
  MULTI_SOURCE_CLASS,
];
/** `.vertical-tabs-item` margin: 0 (fallback when container has no rows). */
const ITEM_MARGIN = 0;
/** A row's rect height never drops below the tab-height baseline. */
const FALLBACK_ITEM_HEIGHT = 55;

interface RowsMetrics {
  /** Number of rows that currently occupy layout. */
  count: number;
  /** Height of the first layout row (rect); 0 when the container is empty. */
  firstRowHeight: number;
  /** Collapsed distance between two neighbouring rows. */
  gap: number;
  /** Margins above the first and below the last row (only used when empty). */
  edgeMargins: number;
  /** Content-box height of the rows: Σ rects + collapsed margins. */
  contentHeight: number;
}

const EMPTY_METRICS: RowsMetrics = {
  count: 0,
  firstRowHeight: 0,
  gap: ITEM_MARGIN,
  edgeMargins: 2 * ITEM_MARGIN,
  contentHeight: 0,
};

let _rowsMetricsCache = new WeakMap<Element, RowsMetrics>();

/** Drop every cached measurement (one drag session's worth). */
export function invalidateRowHeightCache(): void {
  _rowsMetricsCache = new WeakMap();
}

/**
 * The element whose children are the rows: a category nests them under
 * `.vertical-tabs-items`, while the uncategorized drop-zone holds them
 * directly.
 */
function resolveRowsContainer(container: Element): Element {
  if (!container.classList.contains("vertical-tabs-category")) return container;
  return container.querySelector(ITEMS_SELECTOR) ?? container;
}

/** Rows that currently occupy layout (collapsed drag sources excluded). */
export function getLayoutRows(container: Element): HTMLElement[] {
  const rowsContainer = resolveRowsContainer(container);
  const rows = Array.from(
    rowsContainer.querySelectorAll(ROW_SELECTOR),
  ) as HTMLElement[];
  return rows.filter(
    (row) =>
      !COLLAPSED_SOURCE_CLASSES.some((cls) => row.classList.contains(cls)),
  );
}

/**
 * Rendered height of one row. `transform` (the drag shift) does not change the
 * box height, so this stays valid while the preview animates.
 */
export function getRowHeight(row: HTMLElement): number {
  return Math.max(0, row.getBoundingClientRect().height);
}

function pxValue(raw: string | undefined): number {
  if (!raw) return 0;
  const parsed = parseFloat(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getRowMargins(
  doc: Document,
  row: HTMLElement,
): { marginTop: number; marginBottom: number } {
  const computed = doc.defaultView?.getComputedStyle(row);
  return {
    marginTop: pxValue(computed?.marginTop),
    marginBottom: pxValue(computed?.marginBottom),
  };
}

/** Collapsed vertical margins of the rows container (cached per drag). */
export function getRowsMetrics(doc: Document, container: Element): RowsMetrics {
  const cached = _rowsMetricsCache.get(container);
  if (cached) return cached;

  const rows = getLayoutRows(container);
  if (!rows.length) {
    _rowsMetricsCache.set(container, EMPTY_METRICS);
    return EMPTY_METRICS;
  }

  const { marginTop, marginBottom } = getRowMargins(doc, rows[0]);
  const gap = Math.max(marginTop, marginBottom);
  const rowsHeight = rows.reduce((sum, row) => sum + getRowHeight(row), 0);
  const metrics: RowsMetrics = {
    count: rows.length,
    firstRowHeight: getRowHeight(rows[0]),
    gap,
    edgeMargins: marginTop + marginBottom,
    contentHeight:
      rowsHeight + marginTop + marginBottom + gap * (rows.length - 1),
  };
  _rowsMetricsCache.set(container, metrics);
  return metrics;
}

/** Σ of the rows' rendered heights plus the collapsed margins between them. */
export function getRowsContentHeight(
  doc: Document,
  container: Element,
): number {
  return getRowsMetrics(doc, container).contentHeight;
}

/** Fallback row height: the configured tab-height baseline. */
export function getDefaultRowHeight(doc: Document, container: Element): number {
  const rowsContainer = resolveRowsContainer(container);
  const win = doc.defaultView || (globalThis as any);
  const computed = win.getComputedStyle?.(rowsContainer as HTMLElement);
  const raw = computed?.getPropertyValue?.(ITEM_MIN_HEIGHT_VAR) || "";
  const parsed = parseInt(raw, 10);
  return Number.isNaN(parsed) ? FALLBACK_ITEM_HEIGHT : parsed;
}

const UNCATEGORIZED = "__uncategorized__";

/** Category id of a preview container (wrapper, its items list, or drop-zone). */
function getContainerCategoryId(container: Element): string {
  const host = container.classList.contains("vertical-tabs-category")
    ? container
    : (container.closest?.(".vertical-tabs-category") ?? container);
  const id = (host as HTMLElement).dataset?.categoryId;
  if (id) return id;
  if (
    container.classList.contains("vertical-tabs-drop-zone") ||
    container.closest?.(".vertical-tabs-drop-zone")
  ) {
    return UNCATEGORIZED;
  }
  return "";
}

/** True when the previewed container is the category the drag started in. */
export function isSameDragContainer(
  doc: Document,
  container: Element,
): boolean {
  const source = getDragSourceCategoryId(doc);
  if (!source) return false;
  return source === getContainerCategoryId(container);
}

/**
 * True when the source row of THIS container has already collapsed. Used only
 * for the container-height delta: the collapse removes the row from layout, so
 * the placeholder has to be added back on top of the (now smaller) height.
 * When the first dragover arrives before the collapse rAF, the height still
 * contains the row and nothing has to be added.
 */
function isDragSourceCollapsed(container: Element): boolean {
  return !!(
    container.querySelector(`.${COLLAPSED_SOURCE_CLASSES[0]}`) ||
    container.querySelector(`.${COLLAPSED_SOURCE_CLASSES[1]}`)
  );
}

/**
 * Height of the ONE-ROW insertion placeholder (row shift + green bar):
 * 1. the actually dragged row (rect, registered at dragstart before it
 *    collapses) + one collapsed inter-row gap for ANY non-empty container,
 * 2. the target container's first layout row (external drags),
 * 3. the configured baseline (empty container: both margins are added).
 *
 * Why same-container uses the live `metrics.gap`: with `margin: 0` rows
 * `metrics.gap` is 0, so removing the source row from layout moves rows below
 * up by exactly `rowHeight` and the placeholder restores exactly `rowHeight`.
 * If margins ever differ from 0, live-computed `gap` keeps the formula right.
 */
export function getPlaceholderHeight(
  doc: Document,
  container: Element,
): number {
  const metrics = getRowsMetrics(doc, container);
  const dragged = getDraggedRowHeight(doc);
  const rowHeight = dragged ?? (metrics.count > 0 ? metrics.firstRowHeight : 0);
  const effective =
    rowHeight > 0 ? rowHeight : getDefaultRowHeight(doc, container);
  if (metrics.count === 0) {
    // The dropped row becomes the only row: both of its margins are new.
    return effective + metrics.edgeMargins;
  }
  return effective + metrics.gap;
}

/**
 * How much taller the previewed container must become:
 * - another container: the full placeholder slot (row + inter-row gap);
 * - the drag's own container: the placeholder only once the source row has
 *   actually collapsed (before that the measured height still includes it), so
 *   the target height stays exactly the category's original height either way.
 */
export function getContainerPreviewDelta(
  doc: Document,
  container: Element,
): number {
  if (!isSameDragContainer(doc, container)) {
    return getPlaceholderHeight(doc, container);
  }
  return isDragSourceCollapsed(container)
    ? getPlaceholderHeight(doc, container)
    : 0;
}
