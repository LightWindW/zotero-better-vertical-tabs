/**
 * Item row rendering subsystem (extracted from uiRenderer.ts in wave 5).
 *
 * Owns a single row's DOM (selection overlay, reader-loaded indicator, type
 * icon, title/subtitle, close button) and every row-level event binding
 * (middle-click close, drag reorder, context menu, drag start/end, click to
 * switch). It also hosts the small doc-scoped render-state helpers that both
 * rows and category wrappers need (drop-render pending flag, smooth-collapse
 * mark, deferred-render cancellation) so categoryView/uiRenderer can share them
 * without importing uiRenderer (which would create a cycle).
 *
 * Rendering orchestration and event subscriptions stay in uiRenderer.ts; the
 * row/category drag-preview and drop-finish implementation itself is shared
 * with categoryView/uiRenderer/externalDropPreview via drag/itemPreview.ts.
 */

import { getString } from "../../utils/locale";
import { appendSubtitle } from "./subtitleRenderer";
import type { SubtitleFieldId } from "./subtitleFields";
import {
  createEmptyItemInfo,
  getItemInfo,
  getItemTypeImageSrc,
} from "./itemInfoCache";
import type { OpenedPDF } from "../track/itemTracker";
import { getSelectedTabId, getZoteroTabs } from "../track/itemTracker";
import {
  clearTabSelection,
  getOrderedSelectedTabIds,
  getSelectedTabCount,
  getSelectedTabIds,
  isTabSelected,
  selectTabRange,
  toggleTabSelection,
} from "../drag/multiSelect";
import {
  collapseMultiDragSource,
  endMultiDrag,
  getMultiDragTabIds,
  startMultiDrag,
} from "../drag/multiDrag";
import {
  getDraggedTabId,
  setDraggedRowHeight,
  setDraggedTabId,
  setDragSourceCategoryId,
} from "../drag/itemDragState";
import { isInternalVtDrag, VT_DRAG_MIME_TYPE } from "../drag/dropTarget";
import { finishFloatDrag, startFloatDrag } from "../drag/floatDragCard";
import { decideCategoryDropAction } from "../drag/categoryDropAction";
import { isNewCategoryZonePointer } from "../drag/newCategoryDrop";
import { getContainerVisibleItems } from "../drag/dropContainerUtils";
import { applyItemRowPreview, handleItemDrop } from "../drag/itemPreview";
import { clearDropPreview } from "../drag/dropPreview";
import { getRowHeight, invalidateRowHeightCache } from "../drag/dragRowMetrics";
import {
  clearDropOutlineFade,
  dropOutlineFadeTargetForElement,
} from "../drag/dropOutlineFade";
import {
  clearAllItemDropIndicators,
  clearItemDropIndicator,
} from "../drag/dropZoneIndicator";
import { closeTabsAnimated, showItemContextMenu } from "./contextMenu";
import { hideCard } from "../ui/hoverCardShell";
import { dispatchVtEvent } from "../core/events";
import { markRenderDeferred, takeDeferredRender } from "./dragRenderGate";
import { createEl } from "./dom";
import { isDarkMode } from "./colorUtils";
import { getCategoriesContainer, SIDEBAR_ID } from "../sidebar/sidebar";

// ── Doc-scoped render/drop state shared with categoryView + uiRenderer ──

const DROP_RENDER_PENDING_KEY = "__vtDropRenderPending";
const DROP_RENDER_TIMEOUT_KEY = "__vtDropRenderPendingTimeout";
const DROP_RENDER_FALLBACK_MS = 500;
const SMOOTH_COLLAPSE_KEY = "__vtSmoothCollapseCategoryId";
/** Render-coalescing expando keys (also read by uiRenderer's render loop). */
export const RENDER_SCHEDULED_KEY = "__vtRenderScheduled";
export const RENDER_FRAME_KEY = "__vtRenderFrame";

/**
 * A render coalesced into a rAF must not fire while a drag is in progress: it
 * would rebuild the rows from data, dropping the collapsed drag-source class
 * (the dragged row pops back at its original position). Cancel it and park it
 * for the drag's dragend instead.
 */
export function deferScheduledRenderWhileDragging(doc: Document): void {
  const win = doc.defaultView;
  const frame = (doc as any)[RENDER_FRAME_KEY] as number | undefined;
  if (frame !== undefined && win) {
    win.cancelAnimationFrame(frame);
    delete (doc as any)[RENDER_FRAME_KEY];
  }
  if ((doc as any)[RENDER_SCHEDULED_KEY]) {
    delete (doc as any)[RENDER_SCHEDULED_KEY];
    markRenderDeferred(doc);
  }
}

/** Replay the render parked while the drag was active (once). */
export function flushDeferredRender(doc: Document): void {
  if (!takeDeferredRender(doc)) return;
  const scheduleRender = (doc as any).__verticalTabsRenderHandler as
    | (() => void)
    | undefined;
  scheduleRender?.();
}

export function setDropRenderPending(doc: Document, pending: boolean): void {
  const win = doc.defaultView;
  const existing = (doc as any)[DROP_RENDER_TIMEOUT_KEY] as number | undefined;
  if (existing && win) {
    win.clearTimeout(existing);
  }
  delete (doc as any)[DROP_RENDER_TIMEOUT_KEY];
  (doc as any)[DROP_RENDER_PENDING_KEY] = pending;
  if (pending && win) {
    const timeout = win.setTimeout(() => {
      delete (doc as any)[DROP_RENDER_TIMEOUT_KEY];
      if ((doc as any)[DROP_RENDER_PENDING_KEY]) {
        clearDropPreview(doc);
        (doc as any)[DROP_RENDER_PENDING_KEY] = false;
        delete (doc as any)[SMOOTH_COLLAPSE_KEY];
        clearDropOutlineFade(doc);
      }
    }, DROP_RENDER_FALLBACK_MS);
    (doc as any)[DROP_RENDER_TIMEOUT_KEY] = timeout;
  }
}

export function isDropRenderPending(doc: Document): boolean {
  return !!(doc as any)[DROP_RENDER_PENDING_KEY];
}

/**
 * Remember that a drop landed in a collapsed (but preview-expanded) category.
 * The next drop-triggered re-render consumes the id, keeps the fresh category
 * open while the dropped tab's floating card flies into it, and only plays the
 * standard collapse animation once that flight has landed (instead of
 * snapping shut on release).
 */
export function markSmoothCollapseAfterDrop(
  doc: Document,
  wrapper: Element | null,
): void {
  if (!wrapper || !wrapper.classList.contains("collapsed")) return;
  const id = (wrapper as HTMLElement).dataset.categoryId;
  if (id) (doc as any)[SMOOTH_COLLAPSE_KEY] = id;
}

export function consumeSmoothCollapseAfterDrop(doc: Document): string | null {
  const id = (doc as any)[SMOOTH_COLLAPSE_KEY] as string | undefined;
  delete (doc as any)[SMOOTH_COLLAPSE_KEY];
  return id || null;
}

/**
 * Tab ids excluded from the shift preview: the gap stays ONE row tall even for
 * multi drags (per the confirmed behavior), so the dragged rows themselves are
 * never shifted. Single drags have no selection set to exclude.
 */
export function getDragExcludeIds(
  doc: Document,
): ReadonlySet<string> | undefined {
  return getMultiDragTabIds(doc) ? getSelectedTabIds(doc) : undefined;
}

/** Visual-order tabIds of every row in the VT (for shift-range selection). */
function getOrderedVisibleTabIds(doc: Document): string[] {
  const container = getCategoriesContainer(doc);
  if (!container) return [];
  return Array.from(container.querySelectorAll(".vertical-tabs-item"))
    .map((el) => (el as HTMLElement).dataset.tabId || "")
    .filter(Boolean);
}

// ── Time labels ──

function formatRelativeTime(timestamp: number): string {
  const diffMs = Date.now() - timestamp;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return getString("vertical-tabs-just-now");
  if (diffHours < 1) {
    return getString("vertical-tabs-minutes-ago", {
      args: { count: diffMins },
    });
  }
  if (diffDays < 1) {
    return getString("vertical-tabs-hours-ago", { args: { count: diffHours } });
  }
  return getString("vertical-tabs-days-ago", { args: { count: diffDays } });
}

/**
 * Row time label: while a tab is the ACTIVE one (being read) its clock does
 * not age — always "刚刚". Aging starts the moment the user switches away
 * (itemTracker stamps the tab on leave, so the stored time is fresh when
 * aging begins; the minute tick then ages the label in place).
 */
export function formatRowTime(pdf: OpenedPDF, doc?: Document): string {
  if (pdf.tabId && pdf.tabId === getSelectedTabId(doc)) {
    return getString("vertical-tabs-just-now");
  }
  return formatRelativeTime(pdf.openedAt);
}

// ── Row DOM ──

function renderIconWithFallback(
  doc: Document,
  row: HTMLElement,
  iconItemId: number,
  isNote: boolean,
): void {
  const iconEl = createEl(doc, "img") as HTMLImageElement;
  iconEl.className = "vertical-tabs-item-icon";
  try {
    const iconItem = Zotero.Items.get(iconItemId);
    if (iconItem) {
      const src = getItemTypeImageSrc((iconItem as Zotero.Item).itemType);
      if (src) {
        iconEl.src = src;
        iconEl.addEventListener(
          "error",
          () => {
            iconEl.style.display = "none";
            const fb = createEl(doc, "div");
            fb.className = "vertical-tabs-item-icon-fallback";
            fb.textContent = isNote ? "N" : "P";
            fb.style.cssText =
              "width:16px;height:16px;border-radius:3px;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#fff;background:" +
              (isNote ? "#f39c12" : "#e74c3c");
            iconEl.parentNode?.insertBefore(fb, iconEl);
          },
          { once: true },
        );
      }
    }
  } catch {
    // ignore
  }
  row.appendChild(iconEl);
}

/**
 * Values that used to be re-read per row (Zotero.Prefs lookups, per-row
 * Zotero.Reader registry scans) and are now read once per render and passed
 * down the row-creation chain.
 */
export interface RowRenderOptions {
  showExtra: boolean;
  showReaderIndicator: boolean;
  /** Snapshot of loaded-reader tabIds for this render (empty when hidden). */
  loadedReaderTabIds: ReadonlySet<string>;
  /** Snapshot of the subtitle field combination (pref read once per render). */
  subtitleFields: SubtitleFieldId[];
}

export function createItemElement(
  doc: Document,
  pdf: OpenedPDF,
  categoryId: string | null,
  categoryColors: { light: string; dark: string } | undefined,
  opts: RowRenderOptions,
): HTMLElement {
  // Use parent item for metadata (attachments don't have journal etc.)
  const metadataItemId = pdf.parentItemId ?? pdf.itemId;
  const item = Zotero.Items.get(metadataItemId);
  const info = item
    ? getItemInfo(item)
    : createEmptyItemInfo(`Item ${pdf.itemId}`);

  const row = createEl(doc, "div");
  row.className =
    "vertical-tabs-item" +
    (pdf.tabId && pdf.tabId === getSelectedTabId(doc) ? " active" : "");
  row.draggable = true;
  row.dataset.itemId = String(pdf.itemId);
  row.dataset.tabId = pdf.tabId;
  row.dataset.tabType = pdf.type;
  if (categoryId) row.dataset.categoryId = categoryId;

  // Visual card layer: carries background/border-radius/shadow inset from the
  // outer Hit Area box (non-interactive, never intercepts events).
  const surface = createEl(doc, "div");
  surface.className = "vt-row-surface";
  row.appendChild(surface);

  // Multi-select overlay + restored selection state (freshly created rows
  // commit the visible overlay without playing the fade).
  const selectionOverlay = createEl(doc, "div");
  selectionOverlay.className = "vertical-tabs-item-selection-overlay";
  row.appendChild(selectionOverlay);
  if (pdf.tabId && isTabSelected(doc, pdf.tabId)) {
    row.classList.add("vt-selected");
  }

  // ── Reader-loaded indicator (leftmost 4px bar) ──
  const isReader = pdf.type?.startsWith("reader");
  const showIndicator =
    isReader &&
    opts.showReaderIndicator &&
    opts.loadedReaderTabIds.has(pdf.tabId);
  if (showIndicator) {
    row.classList.add("reader-loaded");
  }
  const indicator = createEl(doc, "div");
  indicator.className = "vertical-tabs-item-reader-loaded-indicator";
  row.insertBefore(indicator, row.firstChild);

  // ── Left: Zotero item type icon ──
  const isNote = pdf.type === "note" || pdf.type?.startsWith("note");
  const iconItemId = isNote ? pdf.itemId : (pdf.parentItemId ?? pdf.itemId);

  if (!isNote && !pdf.parentItemId) {
    // Standalone PDF attachment without a parent item → red "P" fallback
    const fb = createEl(doc, "div");
    fb.className = "vertical-tabs-item-icon-fallback";
    fb.textContent = "P";
    fb.style.cssText =
      "width:16px;height:16px;border-radius:3px;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#fff;background:#e74c3c";
    row.appendChild(fb);
  } else {
    renderIconWithFallback(doc, row, iconItemId, isNote);
  }

  // ── Right: content block ──
  const contentEl = createEl(doc, "div");
  contentEl.className = "vertical-tabs-item-content";

  // Title (top line)
  const displayTitle = pdf.title || info.title;
  const titleEl = createEl(doc, "div");
  titleEl.className = "vertical-tabs-item-title";
  titleEl.textContent = displayTitle;
  contentEl.appendChild(titleEl);

  // PDF reader tabs: show extra ("其他") when pref enabled AND extra non-empty.
  // The separator under extra is only rendered when a subtitle line follows it —
  // otherwise (0 subtitle fields) it would be a dangling line at the row bottom.
  let extraEl: HTMLElement | null = null;
  if (isReader && opts.showExtra && info.extra) {
    extraEl = createEl(doc, "div");
    extraEl.className = "vertical-tabs-item-extra";
    extraEl.textContent = info.extra;
    contentEl.appendChild(extraEl);
  }

  // Meta (bottom line): user-configurable subtitle fields. The lastRead span
  // keeps .vertical-tabs-item-time so the in-place time refresh still works.
  const metaEl = appendSubtitle(doc, contentEl, {
    info,
    fields: opts.subtitleFields,
    lastReadText: formatRowTime(pdf, doc),
    isNote,
  });

  if (extraEl && metaEl) {
    const extraSep = createEl(doc, "div");
    extraSep.className = "vertical-tabs-extra-separator";
    contentEl.insertBefore(extraSep, metaEl);
  }

  row.appendChild(contentEl);

  // ── Close button (right edge, gradient background) ──
  const closeBtn = createEl(doc, "div");
  closeBtn.className = "vertical-tabs-item-close";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", (e: MouseEvent) => {
    e.stopPropagation();
    // Closing a tab via its × clears the selection (the button swallows the
    // click, so the document-level clear listener never sees it).
    if (getSelectedTabCount(doc) > 0) clearTabSelection(doc);
    // Play the fade+collapse exit first; the actual close commits when the
    // row is already zero-sized and transparent.
    if (pdf.tabId) {
      closeTabsAnimated(doc, [pdf.tabId]);
    }
  });
  row.appendChild(closeBtn);

  // If this item belongs to a colored category, make the close button
  // gradient use the category color (with dark-mode variant).
  if (categoryColors) {
    closeBtn.dataset.vtColorLight = categoryColors.light;
    closeBtn.dataset.vtColorDark = categoryColors.dark;
    closeBtn.style.setProperty(
      "--vt-close-bg",
      isDarkMode(doc) ? categoryColors.dark : categoryColors.light,
    );
  }

  // Middle-click to close tab
  row.addEventListener("mousedown", (e: MouseEvent) => {
    if (e.button !== 1 || !pdf.tabId) return;
    e.preventDefault();
    e.stopPropagation();
    // Closing a tab clears the selection (same as the × button).
    if (getSelectedTabCount(doc) > 0) clearTabSelection(doc);
    const tabId = pdf.tabId;
    closeTabsAnimated(doc, [tabId]);
  });

  // ── Drag reorder (within category or uncategorized) ──
  const reorderCatId = categoryId || "__uncategorized__";
  {
    row.addEventListener("dragover", (e: DragEvent) => {
      if (!isInternalVtDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      // The top strip is claimed by the quick-create-category drop zone.
      if (isNewCategoryZonePointer(doc, e.clientY)) return;

      const draggedTabId = getDraggedTabId(doc);
      if (!draggedTabId) return;
      applyItemRowPreview(doc, row, e, {
        draggedTabId,
        excludeTabIds: getDragExcludeIds(doc),
      });
    });

    row.addEventListener("dragleave", (e: DragEvent) => {
      // Moving INTO a child element (title, icon, close button…) fires
      // dragleave on the row even though the drag never left it. Clearing
      // the indicator there made the green bar fade out on every micro-move
      // inside the row — and with the preview anchor still set, it stayed
      // gone until the cursor crossed a row boundary.
      if (row.contains(e.relatedTarget as Node | null)) return;
      const sidebar = doc.getElementById(SIDEBAR_ID);
      if (!sidebar?.contains(e.relatedTarget as Node)) {
        if (!isDropRenderPending(doc)) {
          clearAllItemDropIndicators(doc);
          clearDropPreview(doc, true);
        }
      }
    });

    row.addEventListener("drop", (e: DragEvent) => {
      if (!isInternalVtDrag(e.dataTransfer)) return;
      e.preventDefault();
      const dragData = e.dataTransfer?.getData("text/plain");
      // Category drags bubble up to the wrapper's category-reorder listener;
      // treating "cat:x" as a tabId here would corrupt the category data.
      if (dragData?.startsWith("cat:")) return;
      e.stopPropagation();
      clearItemDropIndicator(row);
      clearAllItemDropIndicators(doc);
      if (!dragData) return;
      const rect = row.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const insertBefore = e.clientY < midY;

      // Multi-tab drop: contiguous block before/after the target row.
      let multiInsertBeforeTabId: string | undefined;
      if (getMultiDragTabIds(doc)?.length) {
        const rowContainer = (row.closest(".vertical-tabs-items") ||
          row.closest(".vertical-tabs-drop-zone")) as HTMLElement | null;
        const visibleItems = rowContainer
          ? getContainerVisibleItems(rowContainer)
          : [];
        const rowIndex = visibleItems.indexOf(row);
        const action = decideCategoryDropAction(
          insertBefore ? rowIndex : rowIndex + 1,
          visibleItems.map((el) => el.dataset.tabId || ""),
        );
        multiInsertBeforeTabId =
          action.type === "insert-before" ? action.targetTabId : undefined;
      }

      handleItemDrop(doc, {
        eventTarget: row,
        categoryId: reorderCatId,
        dragData,
        multiInsertBeforeTabId,
        single: {
          kind: "reorder",
          targetTabId: pdf.tabId,
          before: insertBefore,
        },
        smoothCollapseWrapper: row.closest(".vertical-tabs-category"),
        outlineTarget: dropOutlineFadeTargetForElement(
          row.closest(".vertical-tabs-category") ??
            row.closest(".vertical-tabs-drop-zone"),
        ),
        hooks: { markSmoothCollapseAfterDrop, setDropRenderPending },
      });
    });
  }

  // ── Right-click context menu ──
  row.addEventListener("contextmenu", (e: MouseEvent) => {
    e.preventDefault();
    showItemContextMenu(doc, pdf, e.clientX, e.clientY, row);
  });

  row.addEventListener("dragstart", (event: DragEvent) => {
    setDropRenderPending(doc, false);
    row.classList.add("dragging");
    doc.getElementById(SIDEBAR_ID)?.classList.add("vt-dragging");
    const draggedId = pdf.tabId || String(pdf.itemId);
    setDraggedTabId(doc, draggedId);
    // Source category for the previews: they must know whether a hovered
    // container is the one the row started in, without relying on the
    // collapsed class (the first dragover can arrive before the collapse rAF).
    setDragSourceCategoryId(doc, categoryId || "__uncategorized__");
    // No re-render may land mid-drag: it would recreate the row and make it
    // pop back at its original position. A render already coalesced into a rAF
    // (e.g. the startup one on the first drag) is cancelled and replayed later.
    deferScheduledRenderWhileDragging(doc);

    // Multi mode: dragging a SELECTED tab while the selection has 2+ entries.
    const multiIds =
      pdf.tabId && isTabSelected(doc, pdf.tabId) && getSelectedTabCount(doc) > 1
        ? getOrderedSelectedTabIds(doc)
        : null;
    if (multiIds) {
      startMultiDrag(doc, multiIds);
    } else if (getSelectedTabCount(doc) > 0) {
      // Edge case: dragging an UNSELECTED tab clears the selection (0.2s
      // fade) and proceeds with the normal single-tab drag.
      clearTabSelection(doc);
    }

    // The drag previews reserve the REAL height of the dragged row (a row with
    // "show extra" enabled is one line taller than the tab-height baseline), so
    // it must be measured before the source row collapses. For a multi drag
    // that row is the TOPMOST selected one: the drop cascade shows it at full
    // height first and unfolds the rest afterwards, so the one-row gap stands
    // for exactly that height.
    invalidateRowHeightCache();
    const gapRow = multiIds
      ? (doc.querySelector(
          `.vertical-tabs-item[data-tab-id="${CSS.escape(multiIds[0])}"]`,
        ) as HTMLElement | null)
      : null;
    setDraggedRowHeight(doc, getRowHeight(gapRow ?? row));

    // Spawn the opaque rounded floating card (for multi-select, the grabbed
    // row on top with the other selected rows stacked beneath it) and replace
    // the native ghost drag image with a transparent 1x1 surface. Then close
    // up the original slot on the next task (a main-thread timer still runs
    // even if Gecko's modal drag loop throttles requestAnimationFrame).
    const stackRows = multiIds
      ? multiIds
          .filter((id) => id !== draggedId)
          .map(
            (id) =>
              doc.querySelector(
                `.vertical-tabs-item[data-tab-id="${CSS.escape(id)}"]`,
              ) as HTMLElement | null,
          )
          .filter((r): r is HTMLElement => !!r)
      : [];
    startFloatDrag(doc, row, event, "item", stackRows);
    let collapsedSource = false;
    const collapseSource = () => {
      if (collapsedSource) return;
      collapsedSource = true;
      if (multiIds) {
        collapseMultiDragSource(doc);
      } else if (!row.classList.contains("vt-drag-float-card")) {
        // When the original row itself became the floating card, floatDragCard
        // already placed an exact collapsed proxy at its source slot.
        row.classList.add("vt-drag-source-collapsed");
      }
    };
    if (multiIds) {
      // Multi drag: all selected rows leave the layout IMMEDIATELY while the
      // clones sit exactly at their source slots and gather to the cursor.
      // Doing this in the dragstart task (instead of setTimeout 0) guarantees
      // no origin rows linger / fade behind the moving cards.
      collapseMultiDragSource(doc);
      collapsedSource = true;
    } else if (doc.defaultView?.setTimeout) {
      doc.defaultView.setTimeout(collapseSource, 0);
    } else {
      collapseSource();
    }
    // Fade the hover card out when dragging (shared transition-aware shell
    // helper restores `transition` if disabled and removes display:none only
    // after the 0.12s opacity fade has finished).
    hideCard(doc, null, 0);
    const dataTransfer = event.dataTransfer;
    if (dataTransfer) {
      dataTransfer.setData("text/plain", draggedId);
      dataTransfer.setData(VT_DRAG_MIME_TYPE, "1");
      dataTransfer.effectAllowed = "move";
    }
    dispatchVtEvent(row, "vertical-tabs:item-dragstart", {
      itemId: pdf.itemId,
      tabId: pdf.tabId,
      categoryId,
    });
  });

  row.addEventListener("dragend", () => {
    row.classList.remove("dragging");
    doc.getElementById(SIDEBAR_ID)?.classList.remove("vt-dragging");
    setDraggedTabId(doc, null);
    setDragSourceCategoryId(doc, null);
    setDraggedRowHeight(doc, null);
    // Drop the per-drag row-height cache. A CANCELED drag leaves the collapsed
    // source rows out of the cached sums, and nothing re-renders them back to
    // their natural height — a following EXTERNAL library drag must re-measure
    // or it would reserve a preview short by the dragged rows.
    invalidateRowHeightCache();
    // Multi mode: clear the drag keys; on cancel the selected rows
    // fade/expand back. No-op for single drags.
    endMultiDrag(doc, isDropRenderPending(doc));
    if (!isDropRenderPending(doc)) {
      row.classList.remove("vt-drag-source-collapsed");
      clearAllItemDropIndicators(doc);
      clearDropPreview(doc);
    }
    // Land the floating card into the previewed slot on a drop, or spring it
    // back to the restored source row on cancel / Escape / drop outside.
    const dropPending = isDropRenderPending(doc);
    // On cancel keep the expanding return placeholder alive for the whole
    // flight: replay deferred renders only AFTER handoff completes (a render
    // mid-flight would rebuild fresh full-height rows and pop the slot open).
    finishFloatDrag(doc, dropPending ? "land" : "cancel", () =>
      flushDeferredRender(doc),
    );
    // Do NOT flushDeferredRender immediately on drop: item LAND holds renders
    // across the flight and already rendered committed data synchronously
    // inside finishFloatDrag; replaying renders mid-flight rebuilt the DOM at
    // its old order and caused the "land → snap back to origin → jump to target"
    // flicker.
  });

  // Click to switch to this tab — unless a selection modifier is held:
  // Ctrl toggles the selection (no navigation), Shift selects the range from
  // the anchor. A plain click always clears the selection (0.2s fade) and,
  // on a selected row, still navigates to the tab.
  row.addEventListener("click", (e: MouseEvent) => {
    if (!pdf.tabId) return; // dormant item, no active tab
    // Don't switch if user was dragging
    if ((e.target as HTMLElement).closest(".vertical-tabs-resize-handle"))
      return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      toggleTabSelection(doc, pdf.tabId);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      selectTabRange(doc, pdf.tabId, getOrderedVisibleTabIds(doc));
      return;
    }
    // Plain click: the selection clears (0.2s fade, replayed after the
    // navigation-triggered re-render) along with the range anchor, and
    // navigation proceeds.
    if (getSelectedTabCount(doc) > 0) {
      clearTabSelection(doc, { forRender: true });
    }
    // Hide hover card before switching tabs
    const hc = doc.getElementById(
      "vertical-tabs-hover-card",
    ) as HTMLElement | null;
    if (hc) {
      hc.style.opacity = "0";
      hc.style.display = "none";
    }
    const tabs = getZoteroTabs(doc);
    if (tabs) {
      try {
        tabs.select(pdf.tabId);
      } catch {
        // select may fail if tab no longer exists
      }
    }
  });

  return row;
}
