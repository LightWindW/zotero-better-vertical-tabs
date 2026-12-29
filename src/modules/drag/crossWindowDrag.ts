/**
 * Cross-window drag-and-drop between Zotero 11 main windows.
 *
 * HTML5 drag events (`dragover` / `drop`) only fire inside the window under the
 * OS cursor, while the plugin's floating card lives in the SOURCE window's DOM
 * and is clipped by the OS window bounds. This module adds a shared session
 * (`_active`) across all main windows:
 *
 * - Source window A: captures a pristine card template + drag payload on
 *   `dragstart` (capture, before local handlers turn the row into the float
 *   card) and finalizes the session on bubble `dragstart`. A's own native drag
 *   machinery runs untouched. On `dragend` (capture on `docA`), a drop that was
 *   consumed by window B is intercepted so A's local cancel-flight does NOT run;
 *   a non-consumed drag (dropped back on A, on A's background, or cancelled)
 *   leaves A's native cancel/land flow completely intact.
 * - Target window B: capture-phase `dragover`/`drop`/`dragleave` listeners
 *   intercept events belonging to another window's session before any local
 *   bubble-phase VT handler runs. While previewing in B, B renders its own card
 *   clone (`docB.importNode(template, true)`) and reuses the plugin's EXISTING
 *   preview primitives:
 *     - normal item / multi-select: `applyItemRowPreview` / `applyItemGapPreview`
 *       / `applyItemCategoryPreview`
 *     - whole category: `applyCategoryGapPreview`
 *     - library tab: `applyCrossWindowLibraryPreview` (spacer/padding + line)
 *   B's full re-render is frozen during preview via `setCategoryHandoffRenderHold`
 *   and `draggedTabId` is NEVER set to A's tab id (windows may share tabIds /
 *   itemIds); preview exclusion always uses a placeholder id and no exclude set.
 *
 * Drop semantics:
 * - Normal item / multi-select: MOVED to B as UNLOADED tabs (`reader-unloaded` /
 *   `note-unloaded` via Zotero's `transfer` + `restoreState` hooks with
 *   `selected: false`) placed at B's previewed category/uncategorized slot, then
 *   closed in A with `skipFocus: true, skipWindowClose: true`. NEVER uses Zotero's
 *   native `moveToWindow`, which hardcodes `selected: true` / `select(id)` and
 *   forces the PDF reader to open and load in B (and focuses B mid-drag).
 * - Whole category: category itself (name/color/collapsed) is recreated at B's
 *   previewed gap position and its item tabs move into it as unloaded tabs; the
 *   source category is removed from A (tabs are NOT closed in bulk first).
 * - Library tab: created in B at the previewed library slot as `library-unloaded`
 *   with `select: false` (so B keeps its current tab selected and never opens a
 *   PDF/library view for it), then A's original library tab is closed when A
 *   still has another library tab.
 */

import {
  cancelPendingCollapse,
  expandFloatingSidebar,
  getCategoriesContainer,
  getSidebar,
  isPinned,
} from "../sidebar/sidebar";
import { isFloatingExpanded } from "../sidebar/state";
import {
  getLibraryList,
  getLibraryTabEntries,
  isLibrarySectionPointer,
  LIBRARY_BTN_CLASS,
  setLibraryTabsSyncHold,
  syncLibraryTabsSection,
} from "../sidebar/libraryTabsSection";
import {
  applyItemCategoryPreview,
  applyItemGapPreview,
  applyItemRowPreview,
} from "./itemPreview";
import { applyCategoryPreview, clearCategoryPreview } from "./categoryPreview";
import {
  computeDropZoneInsertIndex,
  getContainerVisibleItems,
  setWrapperDragOver,
} from "./dropContainerUtils";
import { clearDropPreview, clearItemShiftPreview } from "./dropPreview";
import { clearAllItemDropIndicators } from "./dropZoneIndicator";
import {
  setDragSourceCategoryId,
  setDraggedRowHeight,
  setDraggedTabId,
} from "./itemDragState";
import {
  applyCategoryGapPreview,
  applyEmptyCategoryGapPreview,
  clearCategoryGapPreview,
  getCategoryGapInsertBefore,
  getCategoryGapLandingRect,
} from "./categoryGapPreview";
import { endCategoryDragSourceStateOnly } from "./categoryDragSource";
import { clearCategoryRelease } from "./categoryRelease";
import { invalidateRowHeightCache } from "./dragRowMetrics";
import {
  computeFloatCardPose,
  computeFloatLandingRect,
  computeStackedCardPose,
  createCrossWindowCardTemplate,
  findInsertionLineCenterY,
  flyCrossWindowCardToTarget,
  isFloatDragActive,
  MAX_STACK_CARDS,
  removeFloatDragImmediate,
  setFloatDragCardHidden,
  startCrossWindowCategoryHandoff,
} from "./floatDragCard";
import {
  applyCrossWindowLibraryPreview,
  clearCrossWindowLibraryPreview,
  computeLibraryInsertPlan,
  hardResetLibraryDragForCrossWindow,
  isCrossWindowLibraryPoint,
  settleCrossWindowLibraryDrop,
} from "./libraryTabDrop";
import { endMultiDrag } from "./multiDrag";
import {
  clearTabSelection,
  getOrderedSelectedTabIds,
  getSelectedTabCount,
  isTabSelected,
} from "./multiSelect";
import {
  isNewCategoryZonePointer,
  isNewCategoryZoneVisible,
  setNewCategoryZoneVisibleForCrossWindow,
} from "./newCategoryDrop";
import { markNewCategoryEntrance } from "../render/categoryEntrance";
import { COLLAPSE_ANIMATION_MS } from "../render/categoryCollapse";
import { renderCategoriesSynchronously } from "../render/uiRenderer";
import { promptCategoryName } from "../ui/categoryNameDialog";
import { getString } from "../../utils/locale";
import {
  setCategoryHandoffRenderHold,
  takeDeferredRender,
} from "../render/dragRenderGate";
import {
  flushDeferredRender,
  RENDER_FRAME_KEY,
  RENDER_SCHEDULED_KEY,
  setDropRenderPending,
} from "../render/itemRow";
import { commitWindowData, getData } from "../track/categoryManager";
import {
  addCategoryAtTop,
  cleanStaleTabIds,
  deleteCategory,
  insertItemsIntoCategoryAt,
  insertUncategorizedItemsAt,
  reorderCategories,
  type Category,
  type ItemTabEntry,
  type VerticalTabsData,
} from "../track/dataStore";
import {
  getLiveOpenTabIds,
  getOpenedPDFs,
  getZoteroTabs,
  removeTabsFromTrackingSilently,
  scanOpenedTabs,
} from "../track/itemTracker";
import { canCloseLibraryTab, canDragLibraryTab } from "../utils/libraryTabs";
import { dispatchVtEvent } from "../core/events";

type CrossDragKind = "item" | "category" | "library";

interface ItemOriginEntry {
  oldTabId: string;
  itemId: number;
}

interface LibrarySourceInfo {
  id: string;
  title: string;
  icon?: string;
  state?: any;
  pinned: boolean;
  unpinned?: boolean;
}

/**
 * Fallback icon when a library tab has never had a loaded view (Zotero fills
 * `tab.data.icon` only for live library views via `collectionsView.getIconName`).
 */
function inferLibraryIconFromState(state: any): string {
  const first = String(state?.collections?.[0] || "");
  if (first.startsWith("C")) return "collection";
  if (first.startsWith("S")) return "search";
  const m = /^([A-Z])(\d+)$/.exec(first);
  if (m) {
    try {
      const lib = (Zotero as any).Libraries.get(Number(m[2]));
      if (lib?.libraryType === "group") return "library-group";
      if (lib?.libraryType === "feed") return "feed-library";
    } catch {
      // Ignore missing library row.
    }
  }
  return "library";
}

interface ItemDropTarget {
  /** `null` means uncategorized (drop-zone). */
  categoryId: string | null;
  /** `undefined` means append at the end of that container. */
  insertBeforeTabId?: string;
}

interface PendingSourceSnapshot {
  kind: CrossDragKind;
  sourceRow: HTMLElement;
  sourceTabId: string;
  sourceCategoryId: string | null;
  itemEntries: ItemOriginEntry[];
  categoryInfo: { name: string; color?: string; collapsed?: boolean } | null;
  librarySource: LibrarySourceInfo | null;
  template: HTMLElement;
  /** Index in `itemEntries` represented by the top (grabbed) card. */
  cardItemIndex: number;
  /** Templates for non-grabbed selected rows (layers 1..N-1), stack order. */
  extraCardTemplates: Array<{ template: HTMLElement; itemIndex: number }>;
  width: number;
  height: number;
  rowHeight: number;
  grabX: number;
  grabY: number;
}

interface TargetExtraCard {
  el: HTMLElement;
  itemIndex: number;
  layer: number;
  posX: number;
  posY: number;
}

interface CrossDragSession {
  token: number;
  kind: CrossDragKind;
  sourceDoc: Document;
  sourceWin: Window;
  itemEntries: ItemOriginEntry[];
  sourceCategoryId: string | null;
  categoryInfo: { name: string; color?: string; collapsed?: boolean } | null;
  librarySource: LibrarySourceInfo | null;
  template: HTMLElement;
  cardItemIndex: number;
  extraCardTemplates: Array<{ template: HTMLElement; itemIndex: number }>;
  width: number;
  height: number;
  rowHeight: number;
  grabX: number;
  grabY: number;

  // Target-window (B) state:
  targetDoc: Document | null;
  cardEl: HTMLElement | null;
  extraCards: TargetExtraCard[];
  cardX: number;
  cardY: number;
  previewDoc: Document | null;
  previewActive: boolean;
  previewValid: boolean;
  newCategoryMode: boolean;
  itemDropTarget: ItemDropTarget | null;
  libSlot: number;
  categoryInsertBefore: string | null | undefined;
  lastTargetOverAt: number;
  /** Window currently raised to foreground by this drag (null = desktop gap). */
  raisedWindowDoc: Document | null;
  /** Timestamp of the last foreground window switch (cooldown against ping-pong). */
  lastRaiseSwitchAt: number;
  /** True while A's own floating cards are hidden by cross-window preview. */
  sourceCardHidden: boolean;
  /** Last point where B's item/category/library preview was computed. */
  lastPreviewX: number;
  lastPreviewY: number;
  lastPreviewAt: number;
  landingFlightCancel: (() => void) | null;
  landingFlightActive: boolean;
  landedItemTabIds: string[];
  landedCategoryId: string | null;
  landedLibraryTabId: string | null;
  landedCommitDone: boolean;

  consumedByTarget: boolean;
  dropHandled: boolean;
  sourceCleaned: boolean;
}

interface CrossWindowHandlers {
  onCaptureDragStart: (ev: Event) => void;
  onBubbleDragStart: (ev: Event) => void;
  onSourceWindowDragOver: (ev: Event) => void;
  onSourceDragBubbleEffect: (ev: Event) => void;
  onSourceDragEnd: (ev: Event) => void;
  onTargetDragEnter: (ev: Event) => void;
  onTargetDragOver: (ev: Event) => void;
  onTargetDragLeave: (ev: Event) => void;
  onTargetDrop: (ev: Event) => void;
}

/** Placeholder id used for B's preview so A's real tabId never excludes a B row. */
const PREVIEW_PLACEHOLDER_TAB_ID = "__bvt_cross_window_drag__";
const BOUND_KEY = "__vtCrossWindowDragHandlers";
const PENDING_SOURCE_KEY = "__vtCrossWindowPendingSource";
const HOLD_FAILSAFE_MS = 2500;
/** Horizontal slack for sidebar hit testing (rows shift visually during preview). */
const SIDEBAR_HIT_SLACK_PX = 10;

let _active: CrossDragSession | null = null;
let _tokenCounter = 1;
/** Post-drop focus timers (cancelled on next dragstart so they never fire late). */
const _dropFocusTimers: Array<{ win: Window; id: number }> = [];

function clearDropFocusTimers(): void {
  while (_dropFocusTimers.length) {
    const entry = _dropFocusTimers.pop()!;
    try {
      entry.win.clearTimeout(entry.id);
    } catch {
      // Ignore timer cleanup errors on closing windows.
    }
  }
}

function vtLogError(err: unknown, fallbackMsg: string): void {
  try {
    Zotero.logError(
      err instanceof Error
        ? err
        : new Error(`[BVT] ${fallbackMsg}: ${String(err)}`),
    );
  } catch {
    // Logging must never throw during drag teardown.
  }
}

function isWindowAlive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  const win = doc.defaultView as (Window & { closed?: boolean }) | null;
  if (!win) return false;
  try {
    return !win.closed && !!doc.documentElement?.isConnected;
  } catch {
    return false;
  }
}

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/** Convert a DragEvent to target-window client coordinates via screenX/Y. */
function getClientPoint(doc: Document, e: DragEvent): { x: number; y: number } {
  const win = doc.defaultView as any;
  const mozX = win?.mozInnerScreenX;
  const mozY = win?.mozInnerScreenY;
  if (
    typeof mozX === "number" &&
    typeof e.screenX === "number" &&
    typeof e.screenY === "number" &&
    (e.screenX !== 0 || e.screenY !== 0)
  ) {
    const x = e.screenX - mozX;
    const y =
      e.screenY - (typeof mozY === "number" ? mozY : e.screenY - e.clientY);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  return { x: e.clientX, y: e.clientY };
}

function isPointInSidebar(doc: Document, x: number, y: number): boolean {
  const sidebar = getSidebar(doc);
  if (!sidebar?.isConnected) return false;
  const rect = sidebar.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    x >= rect.left - SIDEBAR_HIT_SLACK_PX &&
    x <= rect.right + SIDEBAR_HIT_SLACK_PX &&
    y >= rect.top &&
    y <= rect.bottom
  );
}

function findSourceTab(ztabs: any, tabId: string): any | undefined {
  const tabs = ztabs?._tabs as any[] | undefined;
  return tabs?.find((t) => String(t?.id ?? "") === tabId);
}

function buildItemEntries(doc: Document, tabIds: string[]): ItemOriginEntry[] {
  const pdfs = getOpenedPDFs(doc);
  const liveIds = new Set(getLiveOpenTabIds(doc));
  const result: ItemOriginEntry[] = [];
  const seen = new Set<string>();
  for (const tabId of tabIds) {
    if (!tabId || seen.has(tabId)) continue;
    if (liveIds.size > 0 && !liveIds.has(tabId)) continue;
    const pdf = pdfs.find((p) => p.tabId === tabId);
    let itemId = pdf?.itemId ?? 0;
    if (!itemId) {
      const row = doc.querySelector<HTMLElement>(
        `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
      );
      itemId = Number(row?.dataset.itemId) || 0;
    }
    if (!itemId) continue;
    seen.add(tabId);
    result.push({ oldTabId: tabId, itemId });
  }
  return result;
}

/**
 * Source capture-phase `dragstart`: measure pristine geometry, build card
 * template and payload BEFORE local row/header `dragstart` turns the node into
 * the floating card. Local handlers are NOT prevented from running.
 */
function captureSourceSnapshot(
  doc: Document,
  e: DragEvent,
): PendingSourceSnapshot | null {
  const target = e.target as Element | null;
  if (!target || typeof target.closest !== "function") return null;
  const dt = e.dataTransfer;
  if (!dt) return null;

  const catHeader = target.closest(
    ".vertical-tabs-category-header",
  ) as HTMLElement | null;
  if (catHeader?.draggable) {
    const wrapper = catHeader.closest(
      ".vertical-tabs-category",
    ) as HTMLElement | null;
    const categoryId = wrapper?.dataset.categoryId || null;
    if (!wrapper || !categoryId) return null;
    const data = getData(doc);
    const cat = data.categories.find((c) => c.id === categoryId);
    if (!cat) return null;
    const liveIds = new Set(getLiveOpenTabIds(doc));
    const itemEntries: ItemOriginEntry[] = [];
    cat.tabIds.forEach((tabId, i) => {
      if (liveIds.has(tabId) && cat.itemIds[i]) {
        itemEntries.push({ oldTabId: tabId, itemId: cat.itemIds[i] });
      }
    });
    const built = createCrossWindowCardTemplate(doc, catHeader, "category");
    const clientX = e.clientX || built.grabRectLeft + built.width / 2;
    const clientY = e.clientY || built.grabRectTop + built.height / 2;
    return {
      kind: "category",
      sourceRow: catHeader,
      sourceTabId: "",
      sourceCategoryId: categoryId,
      itemEntries,
      categoryInfo: {
        name: cat.name,
        color: cat.color,
        collapsed: cat.collapsed,
      },
      librarySource: null,
      template: built.template,
      cardItemIndex: 0,
      extraCardTemplates: [],
      width: built.width,
      height: built.height,
      rowHeight: built.height,
      grabX: clampNum(clientX - built.grabRectLeft, 0, built.width),
      grabY: clampNum(clientY - built.grabRectTop, 0, built.height),
    };
  }

  const libRow = target.closest(`.${LIBRARY_BTN_CLASS}`) as HTMLElement | null;
  if (
    libRow &&
    libRow.draggable &&
    !libRow.hasAttribute("data-vt-source-proxy")
  ) {
    const id = libRow.dataset.tabId || "";
    if (!id) return null;
    const ztabs = getZoteroTabs(doc) as any;
    const raw = findSourceTab(ztabs, id);
    const isLib =
      typeof ztabs?.isLibraryTab === "function"
        ? !!ztabs.isLibraryTab(id)
        : true;
    if (!isLib) return null;
    const libCount = getLibraryTabEntries(doc).length;
    if (
      !canDragLibraryTab(
        ztabs,
        { pinned: !!raw?.pinned, movable: raw?.movable },
        libCount,
      )
    ) {
      if (libCount < 2) libRow.draggable = false;
      return null;
    }
    // Zotero stores library tab icon/state inside `tab.data`, NOT on `tab`
    // itself. Prefer the native `transfer.library` hook (it also calls
    // `_captureLibraryTabState` to snapshot the live view before we leave A),
    // then fall back to `tab.data` for unloaded views.
    let transferData: any = null;
    let transferTitle = "";
    try {
      ztabs?._captureLibraryTabState?.(raw);
      const hook = ztabs?.tabHooks?.transfer?.library;
      if (typeof hook === "function") {
        const entry = hook.call(ztabs, raw);
        transferTitle = typeof entry?.title === "string" ? entry.title : "";
        transferData = entry?.data ?? null;
      }
    } catch {
      transferData = null;
    }
    let stateCopy: any;
    try {
      const rawState =
        transferData?.state ??
        raw?.data?.state ??
        ztabs?._getLibraryTabCollectionsState?.(raw);
      stateCopy = rawState ? JSON.parse(JSON.stringify(rawState)) : undefined;
    } catch {
      stateCopy = undefined;
    }
    const iconCandidate =
      transferData?.icon ??
      raw?.data?.icon ??
      inferLibraryIconFromState(stateCopy);
    const built = createCrossWindowCardTemplate(doc, libRow, "library");
    const clientX = e.clientX || built.grabRectLeft + built.width / 2;
    const clientY = e.clientY || built.grabRectTop + built.height / 2;
    return {
      kind: "library",
      sourceRow: libRow,
      sourceTabId: id,
      sourceCategoryId: null,
      itemEntries: [],
      categoryInfo: null,
      librarySource: {
        id,
        title:
          transferTitle ||
          String(raw?.title ?? libRow.textContent ?? "").trim(),
        icon:
          typeof iconCandidate === "string" && iconCandidate
            ? iconCandidate
            : "library",
        state: stateCopy,
        pinned: !!raw?.pinned,
        unpinned: !!transferData?.unpinned || !!raw?.data?.unpinned,
      },
      template: built.template,
      cardItemIndex: 0,
      extraCardTemplates: [],
      width: built.width,
      height: built.height,
      rowHeight: built.height,
      grabX: clampNum(clientX - built.grabRectLeft, 0, built.width),
      grabY: clampNum(clientY - built.grabRectTop, 0, built.height),
    };
  }

  const itemRow = target.closest(".vertical-tabs-item") as HTMLElement | null;
  if (
    itemRow &&
    itemRow.draggable &&
    !itemRow.hasAttribute("data-vt-source-proxy")
  ) {
    const tabId = itemRow.dataset.tabId || "";
    if (!tabId) return null;
    const multiIds =
      isTabSelected(doc, tabId) && getSelectedTabCount(doc) > 1
        ? getOrderedSelectedTabIds(doc)
        : null;
    const tabIds = multiIds?.length ? multiIds : [tabId];
    const itemEntries = buildItemEntries(doc, tabIds);
    if (!itemEntries.length) return null;
    const built = createCrossWindowCardTemplate(doc, itemRow, "item", 0);
    const cardItemIndex = Math.max(
      0,
      itemEntries.findIndex((entry) => entry.oldTabId === tabId),
    );
    // Mirror local startFloatDrag stack order: grabbed card on top (layer 0),
    // then remaining selected rows in visual order (layers 1..N-1).
    const stackIndices = [
      cardItemIndex,
      ...itemEntries.map((_, i) => i).filter((i) => i !== cardItemIndex),
    ];
    const extraCardTemplates: Array<{
      template: HTMLElement;
      itemIndex: number;
    }> = [];
    for (let layer = 1; layer < stackIndices.length; layer++) {
      const itemIndex = stackIndices[layer];
      const oldId = itemEntries[itemIndex]?.oldTabId;
      if (!oldId) continue;
      const rows = Array.from<HTMLElement>(
        doc.querySelectorAll<HTMLElement>(
          `.vertical-tabs-item[data-tab-id="${CSS.escape(oldId)}"]`,
        ),
      );
      const row = rows.find(
        (r) =>
          !r.classList.contains("vt-drag-float-card") &&
          !r.hasAttribute("data-vt-source-proxy"),
      );
      if (!row) continue;
      const r = row.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const builtLayer = createCrossWindowCardTemplate(doc, row, "item", layer);
      extraCardTemplates.push({
        template: builtLayer.template,
        itemIndex,
      });
    }
    const clientX = e.clientX || built.grabRectLeft + built.width / 2;
    const clientY = e.clientY || built.grabRectTop + built.height / 2;
    return {
      kind: "item",
      sourceRow: itemRow,
      sourceTabId: tabId,
      sourceCategoryId: itemRow.dataset.categoryId || null,
      itemEntries,
      categoryInfo: null,
      librarySource: null,
      template: built.template,
      cardItemIndex,
      extraCardTemplates,
      width: built.width,
      height: built.height,
      rowHeight: built.height || itemRow.offsetHeight || 40,
      grabX: clampNum(clientX - built.grabRectLeft, 0, built.width),
      grabY: clampNum(clientY - built.grabRectTop, 0, built.height),
    };
  }

  return null;
}

/**
 * Source bubble-phase `dragstart` (runs AFTER row/header/list handlers): confirm
 * the local VT drag actually started and publish the shared cross-window session.
 */
function publishSourceSession(doc: Document, e: DragEvent): void {
  clearDropFocusTimers();
  const pending = (doc as any)[PENDING_SOURCE_KEY] as
    | PendingSourceSnapshot
    | undefined;
  delete (doc as any)[PENDING_SOURCE_KEY];
  if (!pending) return;

  // Confirm the local VT drag handler claimed this row (float card active).
  // Fallback: a library drag whose float card was already torn down still has
  // the dataTransfer payload; require isFloatDragActive for safety.
  if (!isFloatDragActive(doc)) return;

  // If a previous cross-window session is somehow still active without cleanup,
  // drop its target visuals quietly.
  if (_active) {
    teardownSessionTarget(_active, false);
  }

  const win = doc.defaultView as Window | null;
  if (!win) return;
  _active = {
    token: _tokenCounter++,
    kind: pending.kind,
    sourceDoc: doc,
    sourceWin: win,
    itemEntries: pending.itemEntries,
    sourceCategoryId: pending.sourceCategoryId,
    categoryInfo: pending.categoryInfo,
    librarySource: pending.librarySource,
    template: pending.template,
    cardItemIndex: pending.cardItemIndex,
    extraCardTemplates: pending.extraCardTemplates,
    width: pending.width,
    height: pending.height,
    rowHeight: pending.rowHeight,
    grabX: pending.grabX,
    grabY: pending.grabY,
    targetDoc: null,
    cardEl: null,
    extraCards: [],
    cardX: 0,
    cardY: 0,
    previewDoc: null,
    previewActive: false,
    previewValid: false,
    newCategoryMode: false,
    itemDropTarget: null,
    libSlot: -1,
    categoryInsertBefore: undefined,
    lastTargetOverAt: 0,
    raisedWindowDoc: doc,
    lastRaiseSwitchAt: 0,
    sourceCardHidden: false,
    lastPreviewX: 0,
    lastPreviewY: 0,
    lastPreviewAt: 0,
    landingFlightCancel: null,
    landingFlightActive: false,
    landedItemTabIds: [],
    landedCategoryId: null,
    landedLibraryTabId: null,
    landedCommitDone: false,
    consumedByTarget: false,
    dropHandled: false,
    sourceCleaned: false,
  };
}

/* -------------------------------------------------------------------------- */
/* Target-window card & preview management (all runs inside docB's own DOM)     */
/* -------------------------------------------------------------------------- */

function positionTargetCard(
  docB: Document,
  session: CrossDragSession,
  point: { x: number; y: number },
): void {
  const card = session.cardEl;
  const basePose = computeFloatCardPose(
    point.x,
    point.y,
    session.grabX,
    session.grabY,
  );
  session.cardX = basePose.x;
  session.cardY = basePose.y;
  if (card?.isConnected) {
    card.style.visibility = "visible";
    card.style.transform = basePose.transform;
  }
  // Deeper selected-tab cards stack with the exact local (3, 5)px offsets;
  // layers >= MAX_STACK_CARDS stay parked behind the visible stack and are
  // revealed only by the release flight (same as local floatDragCard).
  for (const ec of session.extraCards) {
    if (!ec.el.isConnected) continue;
    const poseLayer = Math.min(ec.layer, MAX_STACK_CARDS - 1);
    const pose = computeStackedCardPose(basePose, poseLayer);
    ec.posX = pose.x;
    ec.posY = pose.y;
    ec.el.style.transform = pose.transform;
    ec.el.style.visibility = ec.layer < MAX_STACK_CARDS ? "visible" : "hidden";
  }
}

function ensureTargetCard(
  docB: Document,
  session: CrossDragSession,
  point: { x: number; y: number },
): void {
  // If another target window previously held the clone, clean that window.
  if (session.targetDoc && session.targetDoc !== docB) {
    teardownSessionTarget(session, true);
  }
  if (
    !session.cardEl ||
    session.targetDoc !== docB ||
    !session.cardEl.isConnected
  ) {
    session.cardEl?.remove();
    for (const ec of session.extraCards) ec.el.remove();
    session.extraCards = [];
    const root = docB.documentElement || docB.body;
    const imported = docB.importNode(session.template, true) as HTMLElement;
    // Strip any leftover sidebar hover/drag classes after import.
    imported.classList.remove(
      "vt-drop-preview-shift",
      "drop-before",
      "drop-after",
    );
    imported.style.pointerEvents = "none";
    root?.appendChild(imported);
    session.cardEl = imported;
    session.targetDoc = docB;

    session.extraCardTemplates.forEach((tpl, idx) => {
      const layer = idx + 1;
      const el = docB.importNode(tpl.template, true) as HTMLElement;
      el.classList.remove("vt-drop-preview-shift", "drop-before", "drop-after");
      el.style.pointerEvents = "none";
      if (layer >= MAX_STACK_CARDS) el.style.visibility = "hidden";
      root?.appendChild(el);
      session.extraCards.push({
        el,
        itemIndex: tpl.itemIndex,
        layer,
        posX: 0,
        posY: 0,
      });
    });
  }
  positionTargetCard(docB, session, point);
}

function removeTargetCard(session: CrossDragSession): void {
  session.cardEl?.remove();
  session.cardEl = null;
  for (const ec of session.extraCards) ec.el.remove();
  session.extraCards = [];
}

/** Hide/show A's native float cards while the pointer is in another window. */
function setSourceCardHidden(session: CrossDragSession, hidden: boolean): void {
  const docA = session.sourceDoc;
  if (!isWindowAlive(docA)) return;
  if (isFloatDragActive(docA)) {
    if (session.sourceCardHidden === hidden) return;
    session.sourceCardHidden = hidden;
    setFloatDragCardHidden(docA, hidden);
  }
}

/** True when OS screen point lies inside this window's outer bounds. */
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

/** True when `doc`'s main window is currently the OS-active Zotero window. */
function isWindowInForeground(doc: Document | null | undefined): boolean {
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

/**
 * Bring the main window under the cursor to the OS foreground ONCE. Never calls
 * `win.focus()` when the window is already active — repeated focus() calls during
 * an HTML5 drag cause native z-order thrashing, title-bar flicker and hitching.
 */
function raiseWindowForDrag(doc: Document): void {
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
    // Ignore windowState access errors in mock windows.
  }
  try {
    if (typeof win.focus === "function") win.focus();
  } catch {
    // Ignore focus denial.
  }
}

/** Minimum interval between foreground switches during one drag. */
const WINDOW_RAISE_COOLDOWN_MS = 250;

function noteWindowRaisedForSession(
  session: CrossDragSession,
  doc: Document | null,
): void {
  if (session.raisedWindowDoc === doc) {
    // Already tracking this window; only re-raise if it somehow lost foreground.
    if (doc) raiseWindowForDrag(doc);
    return;
  }
  const now = Date.now();
  if (now - session.lastRaiseSwitchAt < WINDOW_RAISE_COOLDOWN_MS) return;
  session.lastRaiseSwitchAt = now;
  session.raisedWindowDoc = doc;
  if (!doc) return;
  // No delayed retry timers here: deferred focus() calls used to fire after the
  // cursor had already moved on and yank focus back to a "previous" window.
  raiseWindowForDrag(doc);
}

/**
 * After a drop is consumed by B, Windows OLE drag-and-drop returns foreground to
 * the drag SOURCE window A when DoDragDrop exits. Briefly ensure foreground stays
 * on B, but ONLY when the foreground window is still source A (never steal focus
 * back if the user already clicked another window or app).
 */
function keepTargetForegroundAfterDrop(
  docB: Document,
  session: CrossDragSession,
): void {
  const winB = docB.defaultView;
  if (!winB) return;
  clearDropFocusTimers();
  // Bring B forward immediately on a consumed drop as well as after OLE returns.
  raiseWindowForDrag(docB);
  const token = session.token;
  for (const delay of [0, 120, 300]) {
    const id = winB.setTimeout(() => {
      const idx = _dropFocusTimers.findIndex((t) => t.id === id);
      if (idx >= 0) _dropFocusTimers.splice(idx, 1);
      if (!isWindowAlive(docB)) return;
      // If a NEW drag started meanwhile, never touch focus.
      if (_active && _active.token !== token) return;
      if (isWindowInForeground(docB)) return;
      if (isWindowInForeground(session.sourceDoc)) {
        raiseWindowForDrag(docB);
      }
    }, delay);
    _dropFocusTimers.push({ win: winB, id });
  }
}

/** Clear preview classes/indicators on `doc` WITHOUT touching render hold. */
function clearPreviewVisualsOnly(
  doc: Document,
  kind: CrossDragKind,
  animate: boolean,
): void {
  if (kind === "item") {
    setNewCategoryZoneVisibleForCrossWindow(doc, false);
    clearDropPreview(doc, animate);
    clearCategoryPreview(doc, animate);
    clearItemShiftPreview(doc);
    clearAllItemDropIndicators(doc);
    doc
      .querySelectorAll(
        ".vertical-tabs-category.drag-over, .vertical-tabs-drop-zone.drag-over",
      )
      .forEach((el: Element) => el.classList.remove("drag-over"));
    setDraggedRowHeight(doc, null);
  } else if (kind === "category") {
    clearCategoryGapPreview(doc, animate);
    clearCategoryPreview(doc, animate);
    doc
      .querySelectorAll(
        ".vertical-tabs-category.drag-over, .vertical-tabs-drop-zone.drag-over",
      )
      .forEach((el: Element) => el.classList.remove("drag-over"));
  } else {
    clearCrossWindowLibraryPreview(doc);
  }
}

function clearTargetPreview(
  docB: Document,
  session: CrossDragSession,
  animate: boolean,
): void {
  if (isWindowAlive(docB)) {
    if (session.kind === "item") {
      setNewCategoryZoneVisibleForCrossWindow(docB, false);
    }
    clearPreviewVisualsOnly(docB, session.kind, animate);
    setCategoryHandoffRenderHold(docB, false);
    flushDeferredRender(docB);
  }
  session.previewActive = false;
  session.previewDoc = null;
  session.previewValid = false;
  session.newCategoryMode = false;
  session.itemDropTarget = null;
  session.libSlot = -1;
  session.categoryInsertBefore = undefined;
}

function teardownSessionTarget(
  session: CrossDragSession,
  animate: boolean,
): void {
  removeTargetCard(session);
  session.newCategoryMode = false;
  const prevDocB = session.previewDoc || session.targetDoc;
  if (prevDocB && session.kind === "item" && isWindowAlive(prevDocB)) {
    setNewCategoryZoneVisibleForCrossWindow(prevDocB, false);
  }
  const docB = session.previewDoc || session.targetDoc;
  if (docB) {
    if (isWindowAlive(docB)) {
      clearTargetPreview(docB, session, animate);
    } else {
      session.previewActive = false;
      session.previewDoc = null;
      session.itemDropTarget = null;
      session.libSlot = -1;
      session.categoryInsertBefore = undefined;
    }
  } else {
    session.previewActive = false;
  }
}

/* ------------------------- Item preview on target B ------------------------ */

function getItemCategoryIdForWrapper(
  wrapper: HTMLElement | null,
): string | null {
  if (!wrapper || wrapper.classList.contains("vertical-tabs-drop-zone"))
    return null;
  return wrapper.dataset.categoryId || null;
}

function firstVisibleTabId(container: HTMLElement): string | undefined {
  const items = getContainerVisibleItems(container);
  return items.length ? items[0].dataset.tabId || undefined : undefined;
}

/**
 * Apply item cross-window preview on B at `(x, y)` and return the exact drop
 * resolution (categoryId + insertBeforeTabId) or `null` when the position is
 * not a valid item drop point.
 */
function updateItemPreview(
  docB: Document,
  session: CrossDragSession,
  x: number,
  y: number,
): ItemDropTarget | null {
  if (!isPointInSidebar(docB, x, y)) return null;
  if (isLibrarySectionPointer(docB, y)) return null;
  if (isNewCategoryZonePointer(docB, y)) return null;

  const sidebar = getSidebar(docB);
  const hit = docB.elementFromPoint(x, y) as Element | null;
  // Use target under the cursor when it is inside the sidebar, otherwise fall
  // back to geometric row lookup (shifted rows move under a stationary cursor).
  const target: Element | null = hit && sidebar?.contains(hit) ? hit : null;

  const previewEvent = { clientY: y } as DragEvent;
  const opts = {
    draggedTabId: PREVIEW_PLACEHOLDER_TAB_ID,
    excludeTabIds: new Set<string>(),
  };
  setDraggedRowHeight(docB, session.rowHeight);

  // 1. Prefer the item row containing the pointer (geometric fallback when the
  // cursor is over a shifted area and elementFromPoint hits a sibling/margin).
  let row: HTMLElement | null = target
    ? (target.closest(".vertical-tabs-item") as HTMLElement | null)
    : null;
  if (!row && sidebar) {
    row = findRowAtPoint(sidebar, x, y);
  }

  if (row && sidebar && sidebar.contains(row)) {
    applyItemRowPreview(docB, row, previewEvent, opts);
    const container = (row.closest(".vertical-tabs-items") ||
      row.closest(".vertical-tabs-drop-zone")) as HTMLElement | null;
    if (!container) return null;
    const wrapper = (row.closest(".vertical-tabs-category") ||
      row.closest(".vertical-tabs-drop-zone")) as HTMLElement | null;
    const rect = row.getBoundingClientRect();
    const before = y < rect.top + rect.height / 2;
    const visible = getContainerVisibleItems(container);
    const idx = visible.indexOf(row);
    let insertBeforeTabId: string | undefined;
    if (before) {
      insertBeforeTabId = row.dataset.tabId || undefined;
    } else {
      const next = idx >= 0 ? visible[idx + 1] : undefined;
      insertBeforeTabId = next ? next.dataset.tabId || undefined : undefined;
    }
    return {
      categoryId: getItemCategoryIdForWrapper(wrapper),
      insertBeforeTabId,
    };
  }

  // 2. Uncategorised drop-zone (header / empty space / gaps not on a row).
  const dropZone = (target?.closest(".vertical-tabs-drop-zone") ||
    findDropZoneAtPoint(docB, y)) as HTMLElement | null;
  if (dropZone && sidebar?.contains(dropZone)) {
    docB
      .querySelectorAll(".vertical-tabs-category.drag-over")
      .forEach((el: Element) => el.classList.remove("drag-over"));
    dropZone.classList.add("drag-over");
    applyCategoryPreview(docB, dropZone);
    applyItemGapPreview(docB, dropZone, previewEvent, {
      ...opts,
      emptyIndicator: "drop-zone",
    });
    const insertIndex = computeDropZoneInsertIndex(dropZone, y);
    const visible = getContainerVisibleItems(dropZone);
    const anchor = visible[insertIndex];
    return {
      categoryId: null,
      insertBeforeTabId: anchor ? anchor.dataset.tabId || undefined : undefined,
    };
  }

  // 3. Category wrapper: items container gap vs header/other wrapper area.
  const wrapper = (target?.closest(".vertical-tabs-category") ||
    findCategoryAtPoint(docB, y)) as HTMLElement | null;
  if (wrapper && sidebar?.contains(wrapper)) {
    const itemsContainer = wrapper.querySelector(
      ":scope > .vertical-tabs-items",
    ) as HTMLElement | null;
    if (
      itemsContainer &&
      ((target && itemsContainer.contains(target)) ||
        (itemsContainer.getBoundingClientRect().height > 0 &&
          y >= itemsContainer.getBoundingClientRect().top &&
          y <= itemsContainer.getBoundingClientRect().bottom))
    ) {
      applyCategoryPreview(docB, wrapper);
      setWrapperDragOver(wrapper, docB);
      applyItemGapPreview(docB, itemsContainer, previewEvent, {
        ...opts,
        emptyIndicator: "top-gap",
      });
      const insertIndex = computeDropZoneInsertIndex(itemsContainer, y);
      const visible = getContainerVisibleItems(itemsContainer);
      const anchor = visible[insertIndex];
      return {
        categoryId: wrapper.dataset.categoryId || null,
        insertBeforeTabId: anchor
          ? anchor.dataset.tabId || undefined
          : undefined,
      };
    }

    // Header / non-items area -> insert at FIRST position of this category.
    applyItemCategoryPreview(docB, wrapper, previewEvent, opts);
    return {
      categoryId: wrapper.dataset.categoryId || null,
      insertBeforeTabId: firstVisibleTabId(itemsContainer || wrapper),
    };
  }

  return null;
}

function findRowAtPoint(
  scope: HTMLElement,
  x: number,
  y: number,
): HTMLElement | null {
  const rows = Array.from<HTMLElement>(
    scope.querySelectorAll<HTMLElement>(":scope .vertical-tabs-item"),
  );
  for (const r of rows) {
    if (r.classList.contains("vt-drag-source-collapsed")) continue;
    const rect = r.getBoundingClientRect();
    if (
      x >= rect.left - SIDEBAR_HIT_SLACK_PX &&
      x <= rect.right + SIDEBAR_HIT_SLACK_PX &&
      y >= rect.top &&
      y <= rect.bottom
    ) {
      return r;
    }
  }
  return null;
}

function findCategoryAtPoint(doc: Document, y: number): HTMLElement | null {
  const container = getCategoriesContainer(doc);
  if (!container) return null;
  const wrappers = Array.from<HTMLElement>(
    container.querySelectorAll<HTMLElement>(":scope > .vertical-tabs-category"),
  );
  for (const w of wrappers) {
    const rect = w.getBoundingClientRect();
    if (y >= rect.top && y <= rect.bottom) return w;
  }
  return null;
}

function findDropZoneAtPoint(doc: Document, y: number): HTMLElement | null {
  const dropZone = doc.querySelector<HTMLElement>(".vertical-tabs-drop-zone");
  if (!dropZone) return null;
  const rect = dropZone.getBoundingClientRect();
  return y >= rect.top && y <= rect.bottom ? dropZone : null;
}

/* ----------------------- Category preview on target B ---------------------- */

function computeCategoryBoundaryY(wrapper: HTMLElement): number {
  const wrapperRect = wrapper.getBoundingClientRect();
  const header = wrapper.querySelector(
    ":scope > .vertical-tabs-category-header",
  ) as HTMLElement | null;
  if (!header) return wrapperRect.top + wrapperRect.height / 2;
  const headerRect = header.getBoundingClientRect();
  return headerRect.bottom + (wrapperRect.bottom - headerRect.bottom) / 2;
}

function updateCategoryPreview(
  docB: Document,
  session: CrossDragSession,
  x: number,
  y: number,
): boolean {
  if (!isPointInSidebar(docB, x, y)) return false;
  if (isLibrarySectionPointer(docB, y)) return false;
  const container = getCategoriesContainer(docB);
  const wrappers = container
    ? Array.from<HTMLElement>(
        container.querySelectorAll<HTMLElement>(
          ":scope > .vertical-tabs-category",
        ),
      )
    : [];

  if (wrappers.length === 0) {
    // Target window has no categories yet: show a blank category-header slot
    // + divider line above the uncategorized items (top of drop-zone) so the
    // placement is visible before dropping creates the first category there.
    // Do NOT clear the gap state per dragover: applyEmptyCategoryGapPreview
    // updates it in place without flicker.
    docB
      .querySelectorAll(
        ".vertical-tabs-category.drag-over, .vertical-tabs-drop-zone.drag-over",
      )
      .forEach((el: Element) => el.classList.remove("drag-over"));
    if (!container) return false;
    applyEmptyCategoryGapPreview(
      docB,
      container,
      Math.max(28, session.rowHeight) + 2,
    );
    session.categoryInsertBefore = null;
    return true;
  }

  const first = wrappers[0];
  const last = wrappers[wrappers.length - 1];
  if (y < first.getBoundingClientRect().top) {
    applyCategoryGapPreview(docB, first, "before");
  } else if (y > last.getBoundingClientRect().bottom) {
    applyCategoryGapPreview(docB, last, "after");
  } else {
    // Find wrapper under pointer, or the first wrapper whose bottom is >= y
    // (covers inter-category gap strips left by transforms).
    let targetWrapper = findCategoryAtPoint(docB, y);
    if (!targetWrapper) {
      targetWrapper =
        wrappers.find((w) => y <= w.getBoundingClientRect().bottom) || last;
    }
    const boundaryY = computeCategoryBoundaryY(targetWrapper);
    applyCategoryGapPreview(
      docB,
      targetWrapper,
      y < boundaryY ? "before" : "after",
    );
  }
  session.categoryInsertBefore = getCategoryGapInsertBefore(docB);
  return session.categoryInsertBefore !== undefined;
}

/* ------------------------ Top-level target dragover ------------------------ */

function handleTargetOver(
  docB: Document,
  session: CrossDragSession,
  e: DragEvent,
): void {
  const { x, y } = getClientPoint(docB, e);
  session.lastTargetOverAt = Date.now();

  // While cursor is in window B, window A must NOT show a stranded copy of
  // the floating card (even if A is partially visible behind B).
  setSourceCardHidden(session, true);

  // Bring window B itself to the foreground so the user can see where they
  // are dropping (only on window switch, never spammed on every dragover).
  noteWindowRaisedForSession(session, docB);

  // B keeps a following clone card EVERYWHERE inside B (including illegal
  // areas outside the sidebar) so the dragged element never vanishes under
  // the mouse. Only its drop preview / acceptance depends on validity.
  ensureTargetCard(docB, session, { x, y });
  session.targetDoc = docB;

  const inSidebar = isPointInSidebar(docB, x, y);
  if (!inSidebar) {
    if (
      session.previewActive ||
      session.previewDoc ||
      session.newCategoryMode
    ) {
      clearTargetPreview(docB, session, true);
    } else if (session.kind === "item" && isNewCategoryZoneVisible(docB)) {
      setNewCategoryZoneVisibleForCrossWindow(docB, false);
    }
    session.newCategoryMode = false;
    session.previewValid = false;
    try {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    } catch {
      // Protected-mode DataTransfer: ignore.
    }
    return;
  }

  // Pointer is inside this window's sidebar: keep collapsed floating sidebar open.
  cancelPendingCollapse(docB);
  if (!isPinned(docB) && !isFloatingExpanded(docB)) {
    expandFloatingSidebar(docB);
  }

  // Preview layout throttle: micro-jitter (< 2.5px within 50ms) only moves the
  // floating card (already positioned above via transform, zero reflow) and
  // reuses the existing preview state instead of re-measuring/re-shifting rows.
  if (
    session.previewDoc === docB &&
    session.previewActive &&
    Math.hypot(x - session.lastPreviewX, y - session.lastPreviewY) < 2.5 &&
    Date.now() - session.lastPreviewAt < 50
  ) {
    try {
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = session.previewValid ? "move" : "none";
      }
    } catch {
      // Protected-mode DataTransfer: ignore.
    }
    return;
  }
  session.lastPreviewX = x;
  session.lastPreviewY = y;
  session.lastPreviewAt = Date.now();

  let valid = false;
  if (session.kind === "library") {
    if (isCrossWindowLibraryPoint(docB, x, y)) {
      const slot = applyCrossWindowLibraryPreview(docB, x, y);
      session.libSlot = slot;
      valid = slot >= 0;
    } else {
      if (session.previewActive) clearCrossWindowLibraryPreview(docB);
      session.libSlot = -1;
      valid = false;
    }
    if (valid) {
      setCategoryHandoffRenderHold(docB, true);
      session.previewActive = true;
      session.previewDoc = docB;
    } else if (session.previewDoc === docB) {
      // Preview cleared above; release our render hold while still in sidebar.
      setCategoryHandoffRenderHold(docB, false);
      session.previewActive = false;
      session.previewDoc = null;
    }
  } else if (session.kind === "item") {
    const inNewCatZone =
      isNewCategoryZonePointer(docB, y) && !isLibrarySectionPointer(docB, y);
    if (inNewCatZone) {
      // Top "New category" region: reuse the local dashed zone expansion and
      // release item row/line previews so only the zone shows.
      if (session.previewActive && !session.newCategoryMode) {
        clearPreviewVisualsOnly(docB, "item", true);
      }
      setNewCategoryZoneVisibleForCrossWindow(docB, true);
      setCategoryHandoffRenderHold(docB, true);
      session.newCategoryMode = true;
      session.itemDropTarget = null;
      session.previewActive = true;
      session.previewDoc = docB;
      valid = true;
    } else {
      if (session.newCategoryMode || isNewCategoryZoneVisible(docB)) {
        setNewCategoryZoneVisibleForCrossWindow(docB, false);
        session.newCategoryMode = false;
      }
      const resolved = updateItemPreview(docB, session, x, y);
      if (resolved) {
        session.itemDropTarget = resolved;
        valid = true;
        setCategoryHandoffRenderHold(docB, true);
        session.previewActive = true;
        session.previewDoc = docB;
      } else {
        if (session.previewActive) clearTargetPreview(docB, session, true);
        valid = false;
      }
    }
  } else {
    const ok = updateCategoryPreview(docB, session, x, y);
    if (ok) {
      valid = true;
      setCategoryHandoffRenderHold(docB, true);
      session.previewActive = true;
      session.previewDoc = docB;
    } else {
      if (session.previewActive) clearTargetPreview(docB, session, true);
      valid = false;
    }
  }

  session.previewValid = valid;
  // Explicitly set BOTH outcomes AFTER `preventDefault()` (which ran in the
  // capture wrapper above) so invalid regions show the OS not-allowed cursor
  // rather than defaulting to `move`.
  try {
    if (e.dataTransfer) e.dataTransfer.dropEffect = valid ? "move" : "none";
  } catch {
    // Protected-mode DataTransfer: ignore.
  }
}

/* ------------------------------- Drop commit ------------------------------- */

function firstRowLeftIn(scope: Element): number | null {
  const row = scope.querySelector<HTMLElement>(
    ".vertical-tabs-item:not(.vt-drag-source-collapsed)",
  );
  return row ? row.getBoundingClientRect().left : null;
}

/** Landing card border-box top-left computed from B's live item preview. */
function computeItemLandingRect(
  docB: Document,
  session: CrossDragSession,
): { left: number; top: number; width: number } {
  const anchor = docB.querySelector<HTMLElement>(
    ".vertical-tabs-item.drop-before, .vertical-tabs-item.drop-after",
  );
  const targetCategoryId = session.itemDropTarget?.categoryId ?? null;
  const scope = targetCategoryId
    ? docB.querySelector<HTMLElement>(
        `.vertical-tabs-category[data-category-id="${CSS.escape(targetCategoryId)}"]`,
      )
    : docB.querySelector<HTMLElement>(".vertical-tabs-drop-zone");
  const left =
    anchor?.getBoundingClientRect().left ??
    (scope ? firstRowLeftIn(scope) : null) ??
    (scope ? scope.getBoundingClientRect().left + 6 : null) ??
    (getSidebar(docB)?.getBoundingClientRect().left ?? 0) + 6;

  // Target width = B's own row width (sampled from an existing row, or B's
  // container width minus the 6px side margins used by item rows).
  const sampleItem =
    anchor ??
    scope?.querySelector<HTMLElement>(".vertical-tabs-item") ??
    docB.querySelector<HTMLElement>(".vertical-tabs-item");
  const scopeW = scope?.getBoundingClientRect().width ?? 0;
  const targetWidth =
    (sampleItem && sampleItem.getBoundingClientRect().width) ||
    (scopeW > 12 ? scopeW - 12 : 0) ||
    (getSidebar(docB)?.getBoundingClientRect().width ?? 0) - 12 ||
    session.width;

  const lineCenterY = findInsertionLineCenterY(docB, "item");
  if (lineCenterY !== null) {
    return computeFloatLandingRect(
      lineCenterY,
      left,
      targetWidth,
      session.rowHeight,
    );
  }
  const beforeId = session.itemDropTarget?.insertBeforeTabId;
  if (beforeId) {
    const beforeRow = docB.querySelector<HTMLElement>(
      `.vertical-tabs-item[data-tab-id="${CSS.escape(beforeId)}"]`,
    );
    if (beforeRow) {
      const r = beforeRow.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width || targetWidth };
    }
  }
  const anchorRect = anchor?.getBoundingClientRect();
  if (anchorRect) {
    return {
      left: anchorRect.left,
      top: anchorRect.bottom - session.rowHeight / 2,
      width: anchorRect.width || targetWidth,
    };
  }
  return { left, top: session.cardY, width: targetWidth };
}

function computeCategoryLandingRect(
  docB: Document,
  session: CrossDragSession,
): { left: number; top: number; width: number } {
  const container = getCategoriesContainer(docB);
  const firstHeader = docB.querySelector<HTMLElement>(
    ".vertical-tabs-category-header",
  );
  const emptyPh = docB.querySelector<HTMLElement>(
    ".vt-category-empty-placeholder",
  );
  const left =
    emptyPh?.getBoundingClientRect().left ??
    firstHeader?.getBoundingClientRect().left ??
    (container?.getBoundingClientRect().left ?? session.cardX) + 4;
  const containerW = container?.getBoundingClientRect().width ?? 0;
  const targetWidth =
    emptyPh?.getBoundingClientRect().width ||
    firstHeader?.getBoundingClientRect().width ||
    (containerW > 8 ? containerW - 8 : 0) ||
    session.width;
  const landing = getCategoryGapLandingRect(docB, left);
  if (landing) {
    return {
      left: landing.left,
      top: landing.top,
      width: targetWidth,
    };
  }
  const ind = docB.querySelector<HTMLElement>(
    ".vertical-tabs-category-gap-indicator",
  );
  if (ind?.isConnected) {
    const r = ind.getBoundingClientRect();
    return computeFloatLandingRect(
      r.top + r.height / 2,
      left,
      targetWidth,
      session.rowHeight,
    );
  }
  const containerRect = container?.getBoundingClientRect();
  return {
    left,
    top: containerRect ? containerRect.top : session.cardY,
    width: targetWidth,
  };
}

function computeLibraryLandingRect(
  docB: Document,
  session: CrossDragSession,
): { left: number; top: number; width: number } {
  const list = getLibraryList(docB);
  const sampleRow = list?.querySelector<HTMLElement>(
    `:scope > .${LIBRARY_BTN_CLASS}:not([data-vt-source-proxy])`,
  );
  const listRect = list?.getBoundingClientRect();
  const left =
    sampleRow?.getBoundingClientRect().left ??
    (listRect?.left ?? session.cardX) + 4;
  const targetWidth =
    sampleRow?.getBoundingClientRect().width ||
    (listRect && listRect.width > 8 ? listRect.width - 8 : 0) ||
    session.width;
  const lineCenterY = findInsertionLineCenterY(docB, "library");
  if (lineCenterY !== null) {
    return computeFloatLandingRect(
      lineCenterY,
      left,
      targetWidth,
      session.rowHeight,
    );
  }
  return {
    left,
    top: listRect ? listRect.bottom : session.cardY,
    width: targetWidth,
  };
}

function resolveItemTargetRow(
  docB: Document,
  session: CrossDragSession,
  itemIndex = session.cardItemIndex,
): HTMLElement | null {
  const id = session.landedItemTabIds[itemIndex];
  if (!id || !isWindowAlive(docB)) return null;
  return docB.querySelector<HTMLElement>(
    `.vertical-tabs-item[data-tab-id="${CSS.escape(id)}"]`,
  );
}

/**
 * Synchronously rebuild `doc`'s sidebar from committed `data` RIGHT NOW, and
 * cancel/consume any queued rAF or deferred renders so an async render pass
 * cannot overwrite a handoff or cut off its expand animation one frame later.
 */
function renderWindowImmediately(doc: Document, data: VerticalTabsData): void {
  if (!isWindowAlive(doc)) return;
  const win = doc.defaultView;
  takeDeferredRender(doc);
  const frameId = (doc as any)[RENDER_FRAME_KEY] as number | undefined;
  if (frameId !== undefined && win) win.cancelAnimationFrame(frameId);
  delete (doc as any)[RENDER_FRAME_KEY];
  delete (doc as any)[RENDER_SCHEDULED_KEY];
  renderCategoriesSynchronously(doc, data, getOpenedPDFs(doc));
}

function resolveLibraryTargetRow(
  docB: Document,
  session: CrossDragSession,
): HTMLElement | null {
  const id = session.landedLibraryTabId;
  if (!id || !isWindowAlive(docB)) return null;
  return docB.querySelector<HTMLElement>(
    `.vertical-tabs-home-btn[data-tab-id="${CSS.escape(id)}"]`,
  );
}

/**
 * Hand B's clone card over to the exact local landing flight immediately on
 * drop (from its current cursor-tracked position). `session.cardEl` is cleared
 * so subsequent preview teardown never removes the flying card mid-air.
 */
interface CommitDeferred {
  promise: Promise<void>;
  resolve: () => void;
}

function createCommitDeferred(): CommitDeferred {
  let settled = false;
  let resolveFn: (() => void) | null = null;
  const promise = new Promise<void>((r) => {
    resolveFn = r;
  });
  return {
    promise,
    resolve: () => {
      if (settled) return;
      settled = true;
      resolveFn?.();
    },
  };
}

function startLandingFlight(
  docB: Document,
  session: CrossDragSession,
  point: { x: number; y: number },
  fallbackRect: { left: number; top: number; width?: number },
  resolveTargetRow: () => HTMLElement | null,
  commitReady?: Promise<void>,
  onFinish?: () => void,
): void {
  const card = session.cardEl;
  session.landingFlightCancel?.();
  session.landingFlightCancel = null;
  if (!card?.isConnected) {
    session.landingFlightActive = false;
    onFinish?.();
    return;
  }
  positionTargetCard(docB, session, point);
  // Extra stack layers (multi-select) fly to their OWN newly moved tab rows
  // (including layers >= MAX_STACK_CARDS which were parked hidden during drag).
  const additionalLayers =
    session.kind === "item"
      ? session.extraCards.map((ec) => ({
          card: ec.el,
          startX: ec.posX,
          startY: ec.posY,
          fallbackRect: {
            left: fallbackRect.left + ec.layer * 3,
            top: fallbackRect.top + ec.layer * 5,
            width: fallbackRect.width,
          },
          resolveTargetRow: () =>
            resolveItemTargetRow(docB, session, ec.itemIndex),
        }))
      : [];
  session.landingFlightActive = true;
  const cancel = flyCrossWindowCardToTarget(docB, card, {
    startX: session.cardX,
    startY: session.cardY,
    fallbackRect,
    kind: session.kind,
    resolveTargetRow,
    additionalLayers,
    commitReady,
    onFinish: () => {
      session.landingFlightActive = false;
      session.landingFlightCancel = null;
      onFinish?.();
    },
  });
  session.cardEl = null;
  session.extraCards = [];
  session.landingFlightCancel = cancel;
}

function computeNativeIndexForAnchor(
  targetZtabs: any,
  insertBeforeTabId: string | undefined,
): number {
  const tabs = (targetZtabs?._tabs as any[] | undefined) || [];
  if (insertBeforeTabId) {
    const idx = tabs.findIndex(
      (t) => String(t?.id ?? "") === insertBeforeTabId,
    );
    if (idx >= 0) return idx;
  }
  return tabs.length;
}

/**
 * Create a NON-selected, UNLOADED tab in target B from a source tab snapshot.
 * Uses Zotero's own `transfer` hook (captures itemID + reader view state) and
 * `restoreState` hook with `selected: false` — which builds `reader-unloaded` /
 * `note-unloaded` tabs and never initializes the PDF editor/reader view.
 */
async function addUnloadedTabInTarget(
  sourceZtabs: any,
  targetZtabs: any,
  srcTab: any,
  fallbackItemId: number,
  nativeIndex: number,
): Promise<string | null> {
  if (!targetZtabs) return null;
  const rawType = String(srcTab?.type || "reader");
  const contentType = rawType.split("-")[0] || "reader";
  let entry: any = null;
  try {
    const transferHook = sourceZtabs?.tabHooks?.transfer?.[contentType];
    if (typeof transferHook === "function" && srcTab) {
      entry = transferHook.call(sourceZtabs, srcTab);
    }
  } catch (err) {
    vtLogError(err, "tab transfer snapshot failed");
  }
  if (!entry || typeof entry !== "object") {
    entry = {
      type: contentType,
      title: String(srcTab?.title || ""),
      data: srcTab?.data
        ? { ...srcTab.data }
        : fallbackItemId
          ? { itemID: fallbackItemId }
          : {},
    };
  }
  if (!entry.data || typeof entry.data !== "object") {
    entry.data = fallbackItemId ? { itemID: fallbackItemId } : {};
  }

  const restoreHook = targetZtabs?.tabHooks?.restoreState?.[contentType];
  if (typeof restoreHook === "function") {
    try {
      const result = await restoreHook.call(
        targetZtabs,
        {
          ...entry,
          type: contentType,
          title: String(entry.title ?? srcTab?.title ?? ""),
          selected: false,
        },
        nativeIndex,
        {},
      );
      if (result?.id) return String(result.id);
      // Hook ran but declined to restore (e.g. item no longer exists): do NOT
      // fall through and add a second tab.
      return null;
    } catch (err) {
      vtLogError(err, "restore unloaded tab in target failed");
    }
  }

  // Fallback: direct `Zotero_Tabs.add` with an unloaded type + `select: false`.
  try {
    const unloadedType =
      contentType === "reader" ||
      contentType === "note" ||
      contentType === "library"
        ? `${contentType}-unloaded`
        : contentType;
    const added = targetZtabs.add({
      type: unloadedType,
      title: entry.title ?? srcTab?.title ?? "",
      data: entry.data,
      index: nativeIndex,
      select: false,
      pinned: false,
    });
    return added?.id ? String(added.id) : null;
  } catch (err) {
    vtLogError(err, "direct add unloaded tab in target failed");
    return null;
  }
}

/**
 * Move one open tab from window A to window B at native index `nativeIndex`
 * WITHOUT opening its PDF and WITHOUT disturbing either window's current tab:
 * 1. Recreate it in B as an unloaded, unselected tab.
 * 2. Close A's original only after B's tab exists, using `skipFocus: true` and
 *    `skipWindowClose: true` so A keeps its open window/tabs and never focuses
 *    or reloads an unrelated tab due to window focus churn.
 */
async function moveItemTabToWindow(
  sourceZtabs: any,
  targetZtabs: any,
  docB: Document,
  entry: ItemOriginEntry,
  nativeIndex: number,
): Promise<string | null> {
  if (!docB.defaultView || !isWindowAlive(docB)) return null;
  const srcTab = findSourceTab(sourceZtabs, entry.oldTabId);
  const wasPinned = !!srcTab?.pinned;

  const newId = await addUnloadedTabInTarget(
    sourceZtabs,
    targetZtabs,
    srcTab,
    entry.itemId,
    nativeIndex,
  );
  if (!newId) return null;

  if (wasPinned && targetZtabs && typeof targetZtabs.setPinned === "function") {
    try {
      targetZtabs.setPinned(newId, true);
    } catch {
      // Pin on target is best-effort.
    }
  }

  try {
    if (sourceZtabs) {
      const stillInA = findSourceTab(sourceZtabs, entry.oldTabId);
      if (stillInA && stillInA.closable !== false) {
        sourceZtabs.close(entry.oldTabId, {
          skipHistory: true,
          skipFocus: true,
          skipWindowClose: true,
        });
      }
    }
  } catch (err) {
    vtLogError(err, "source tab close after unloaded move failed");
  }
  return newId;
}

function insertEntriesIntoB(
  data: VerticalTabsData,
  categoryId: string | null,
  entries: ItemTabEntry[],
  insertBeforeTabId: string | undefined,
): VerticalTabsData {
  if (!entries.length) return data;
  if (categoryId && data.categories.some((c) => c.id === categoryId)) {
    return insertItemsIntoCategoryAt(
      data,
      categoryId,
      entries,
      insertBeforeTabId ?? null,
    );
  }
  return insertUncategorizedItemsAt(data, entries, insertBeforeTabId ?? null);
}

async function transferSessionItemsToB(
  session: CrossDragSession,
  sourceZtabs: any,
  targetZtabs: any,
  docB: Document,
): Promise<{ movedEntries: ItemTabEntry[]; departedTabIds: string[] }> {
  const movedEntries: ItemTabEntry[] = [];
  const departedTabIds: string[] = [];
  for (const origin of session.itemEntries) {
    // Native index is computed fresh per tab so contiguous multi-tab moves
    // preserve their relative order before the same anchor.
    const nativeIndex = computeNativeIndexForAnchor(
      targetZtabs,
      session.itemDropTarget?.insertBeforeTabId,
    );
    const newTabId = await moveItemTabToWindow(
      sourceZtabs,
      targetZtabs,
      docB,
      origin,
      nativeIndex,
    );
    if (newTabId) {
      movedEntries.push({ itemId: origin.itemId, tabId: newTabId });
      if (!findSourceTab(sourceZtabs, origin.oldTabId)) {
        departedTabIds.push(origin.oldTabId);
      }
    }
  }
  return { movedEntries, departedTabIds };
}

/** Source A refresh when nothing was moved (e.g. user cancelled name dialog). */
function refreshSourceAfterCancelledNewCategory(docA: Document): void {
  if (!isWindowAlive(docA)) return;
  clearSourceFlushFailsafe(docA);
  setCategoryHandoffRenderHold(docA, false);
  renderWindowImmediately(docA, getData(docA));
}

/**
 * Cross-window drop on B's "+ New Category" zone (normal items only):
 * after the user confirms a name, move the dragged tab(s) from A to B and
 * place them into a brand-new category at the TOP of B's category list.
 * Cancel/empty name moves nothing and restores A's clean sidebar.
 */
async function performNewCategoryDrop(
  session: CrossDragSession,
  docB: Document,
  name: string | null,
): Promise<void> {
  const docA = session.sourceDoc;
  if (!name) {
    refreshSourceAfterCancelledNewCategory(docA);
    return;
  }
  if (!isWindowAlive(docA) || !isWindowAlive(docB)) {
    refreshSourceAfterCancelledNewCategory(docA);
    return;
  }
  const sourceZtabs = getZoteroTabs(docA) as any;
  const targetZtabs = getZoteroTabs(docB) as any;
  if (!sourceZtabs || !targetZtabs) {
    refreshSourceAfterCancelledNewCategory(docA);
    return;
  }

  try {
    const { movedEntries } = await transferSessionItemsToB(
      session,
      sourceZtabs,
      targetZtabs,
      docB,
    );
    if (isWindowAlive(docB)) {
      let nextB = getData(docB);
      const created = addCategoryAtTop(nextB, name);
      nextB = created.data;
      session.landedCategoryId = created.categoryId;
      nextB = insertItemsIntoCategoryAt(
        nextB,
        created.categoryId,
        movedEntries,
        undefined,
      );
      setCategoryHandoffRenderHold(docB, false);
      clearPreviewVisualsOnly(docB, "item", false);
      markNewCategoryEntrance(docB, created.categoryId);
      await commitWindowData(docB, nextB, { syncNativeOrder: true });
      flushDeferredRender(docB);
    }
  } finally {
    session.landedCommitDone = true;
    if (isWindowAlive(docA)) {
      try {
        clearTabSelection(docA);
      } catch {
        // Ignore selection cleanup errors.
      }
      refreshSourceAfterCancelledNewCategory(docA);
      await removeTabsFromSourceData(docA, session, true).catch(
        () => undefined,
      );
    }
    if (isWindowAlive(docB)) {
      setCategoryHandoffRenderHold(docB, false);
      flushDeferredRender(docB);
    }
  }
}

function waitForSourceDragEnd(
  session: CrossDragSession,
  docB: Document,
): Promise<void> {
  return new Promise((resolve) => {
    const winB = docB.defaultView;
    let settled = false;
    const run = () => {
      if (settled) return;
      settled = true;
      if (_active === session) _active = null;
      if (!session.sourceCleaned) {
        try {
          cleanupSourceAfterConsumedDrop(session);
        } catch {
          // Ignore backstop cleanup errors.
        }
      }
      resolve();
    };
    if (winB) {
      winB.setTimeout(run, 0);
      winB.setTimeout(run, 600);
    } else {
      run();
    }
  });
}

/**
 * Async half of cross-window category handoff (runs concurrently with the
 * 280ms landing flight):
 * 1. Wait for A's `dragend` so Gecko's native drag lifecycle completes cleanly.
 * 2. Transfer all open item tabs of the category from A to B and write B's
 *    layout with the recreated category placed at `categoryInsertBefore`,
 *    persisting B WITHOUT releasing B's render hold (DOM stays frozen).
 * 3. Kick off A's data cleanup + persist (releases A's hold when persisted).
 * 4. Return a synchronous `reveal` callback used by the handoff controller to
 *    render the real wrapper and start the smooth items unfold atomically.
 */
async function prepareCategoryCommitForReveal(
  session: CrossDragSession,
  docB: Document,
  categoryInsertBefore: string | null,
): Promise<(() => HTMLElement | null) | null> {
  const docA = session.sourceDoc;
  if (!isWindowAlive(docB)) return null;
  await waitForSourceDragEnd(session, docB);
  if (!isWindowAlive(docB) || !isWindowAlive(docA)) return null;
  const sourceZtabs = getZoteroTabs(docA) as any;
  const targetZtabs = getZoteroTabs(docB) as any;
  if (!sourceZtabs || !targetZtabs) return null;

  const newCatId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  session.landedCategoryId = newCatId;
  let nextB: VerticalTabsData;
  let departedTabIds: string[] = [];
  let anyMoved = false;

  try {
    const transferred = await transferSessionItemsToB(
      session,
      sourceZtabs,
      targetZtabs,
      docB,
    );
    departedTabIds = transferred.departedTabIds;
    anyMoved = transferred.movedEntries.length > 0;
    if (!isWindowAlive(docB)) return null;
    session.landedItemTabIds = transferred.movedEntries.map((m) => m.tabId);
    try {
      await scanOpenedTabs(docB);
    } catch {
      // Non-fatal: commit still writes explicit entries below.
    }
    if (!isWindowAlive(docB)) return null;

    let nb = getData(docB);
    if (session.categoryInfo) {
      const newCat: Category = {
        id: newCatId,
        name: session.categoryInfo.name,
        order: nb.categories.length,
        itemIds: [],
        tabIds: [],
        ...(session.categoryInfo.color !== undefined
          ? { color: session.categoryInfo.color }
          : {}),
        ...(session.categoryInfo.collapsed !== undefined
          ? { collapsed: session.categoryInfo.collapsed }
          : {}),
      };
      nb = {
        ...nb,
        categories: [...nb.categories, newCat],
      };
      nb = reorderCategories(nb, newCatId, categoryInsertBefore);
      nb = insertItemsIntoCategoryAt(
        nb,
        newCatId,
        transferred.movedEntries,
        undefined,
      );
    }
    nextB = nb;
    // B's render hold stays ON through persist; `reveal` renders synchronously.
    await commitWindowData(docB, nextB, { syncNativeOrder: true });
  } catch (err) {
    vtLogError(err, "cross-window category commit failed");
    return null;
  }

  // Clean A's persisted layout in parallel with B's landing reveal: A's source
  // wrapper is already gone from A's DOM and A's render hold is held until done.
  if (isWindowAlive(docA)) {
    try {
      clearTabSelection(docA);
    } catch {
      // Ignore selection cleanup errors.
    }
    const liveNow = new Set(getLiveOpenTabIds(docA));
    const goneIds = departedTabIds.filter((id) => !liveNow.has(id));
    if (goneIds.length) {
      try {
        removeTabsFromTrackingSilently(goneIds, docA);
      } catch {
        // Tracker cleanup best-effort.
      }
    }
    void removeTabsFromSourceData(docA, session, anyMoved).catch(() => {
      if (isWindowAlive(docA)) {
        setCategoryHandoffRenderHold(docA, false);
        renderWindowImmediately(docA, getData(docA));
      }
    });
  }

  return () => {
    if (!isWindowAlive(docB)) return null;
    session.landedCommitDone = true;
    session.previewActive = false;
    session.previewDoc = null;
    clearCategoryRelease(docB);
    // Keep B's render hold engaged through the 450ms unfold so coalesced or
    // in-flight async renders defer instead of rebuilding mid-animation.
    setCategoryHandoffRenderHold(docB, true);
    clearPreviewVisualsOnly(docB, "category", false);
    renderWindowImmediately(docB, nextB);
    const wrapper = docB.querySelector<HTMLElement>(
      `.vertical-tabs-category[data-category-id="${CSS.escape(newCatId)}"]`,
    );
    const winB = docB.defaultView;
    if (winB) {
      winB.setTimeout(() => {
        if (!isWindowAlive(docB)) return;
        setCategoryHandoffRenderHold(docB, false);
        flushDeferredRender(docB);
      }, COLLAPSE_ANIMATION_MS + 30);
    } else {
      setCategoryHandoffRenderHold(docB, false);
    }
    return wrapper;
  };
}

async function performItemOrCategoryDrop(
  session: CrossDragSession,
  docB: Document,
  itemTarget: ItemDropTarget,
  categoryInsertBefore: string | null,
  commitDeferred?: CommitDeferred,
): Promise<void> {
  const docA = session.sourceDoc;
  if (!isWindowAlive(docA) || !isWindowAlive(docB)) {
    session.landedCommitDone = true;
    session.previewActive = false;
    if (isWindowAlive(docA)) refreshSourceAfterCancelledNewCategory(docA);
    if (isWindowAlive(docB)) clearTargetPreview(docB, session, false);
    commitDeferred?.resolve();
    return;
  }
  const sourceZtabs = getZoteroTabs(docA) as any;
  const targetZtabs = getZoteroTabs(docB) as any;
  if (!sourceZtabs || !targetZtabs) {
    session.landedCommitDone = true;
    session.previewActive = false;
    refreshSourceAfterCancelledNewCategory(docA);
    if (isWindowAlive(docB)) clearTargetPreview(docB, session, false);
    commitDeferred?.resolve();
    return;
  }

  let movedEntries: ItemTabEntry[] = [];
  let departedTabIds: string[] = [];
  try {
    const transferred = await transferSessionItemsToB(
      session,
      sourceZtabs,
      targetZtabs,
      docB,
    );
    movedEntries = transferred.movedEntries;
    departedTabIds = transferred.departedTabIds;

    if (isWindowAlive(docB)) {
      session.landedItemTabIds = movedEntries.map((m) => m.tabId);
      try {
        await scanOpenedTabs(docB);
      } catch {
        // Non-fatal: commit still writes explicit entries below.
      }

      // Commit target B layout. Keep B's render hold ON during persistence so
      // the reserved preview gap and flying/parked card never collapse early.
      setCategoryHandoffRenderHold(docB, true);
      let nextB = getData(docB);
      if (session.kind === "category" && session.categoryInfo) {
        const newCatId = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
        session.landedCategoryId = newCatId;
        const newCat: Category = {
          id: newCatId,
          name: session.categoryInfo.name,
          order: nextB.categories.length,
          itemIds: [],
          tabIds: [],
          ...(session.categoryInfo.color !== undefined
            ? { color: session.categoryInfo.color }
            : {}),
          ...(session.categoryInfo.collapsed !== undefined
            ? { collapsed: session.categoryInfo.collapsed }
            : {}),
        };
        nextB = {
          ...nextB,
          categories: [...nextB.categories, newCat],
        };
        nextB = reorderCategories(nextB, newCatId, categoryInsertBefore);
        nextB = insertItemsIntoCategoryAt(
          nextB,
          newCatId,
          movedEntries,
          undefined,
        );
      } else {
        nextB = insertEntriesIntoB(
          nextB,
          itemTarget.categoryId,
          movedEntries,
          itemTarget.insertBeforeTabId,
        );
      }
      await commitWindowData(docB, nextB, { syncNativeOrder: true });

      // In ONE synchronous pre-paint turn: clear preview gap geometry and
      // render the committed real rows, then signal the landing flight so it
      // unhides the real row and removes the clone card in the same frame.
      session.previewActive = false;
      session.previewDoc = null;
      session.landedCommitDone = true;
      clearPreviewVisualsOnly(docB, session.kind, false);
      renderWindowImmediately(docB, nextB);
    }
  } catch (err) {
    vtLogError(err, "cross-window item/category commit failed");
    if (isWindowAlive(docB) && !session.landingFlightActive) {
      clearTargetPreview(docB, session, false);
    }
  } finally {
    if (!isWindowAlive(docB)) {
      session.landedCommitDone = true;
    }
    commitDeferred?.resolve();
    // Clean source A tracking + data: remove tabs that actually left A (and
    // delete the moved category). Always release A's render lock afterwards.
    if (isWindowAlive(docA)) {
      try {
        clearTabSelection(docA);
      } catch {
        // Ignore selection cleanup errors.
      }
      const liveNow = new Set(getLiveOpenTabIds(docA));
      const goneIds = departedTabIds.filter((id) => !liveNow.has(id));
      if (goneIds.length) {
        try {
          removeTabsFromTrackingSilently(goneIds, docA);
        } catch {
          // Tracker cleanup best-effort.
        }
      }
      await removeTabsFromSourceData(docA, session, movedEntries.length > 0);
    }
    // B's render hold is released by the landing flight's `onFinish` once the
    // clone card has arrived and swapped with the real row. If no flight is
    // running, release right away.
    if (isWindowAlive(docB) && !session.landingFlightActive) {
      setCategoryHandoffRenderHold(docB, false);
      flushDeferredRender(docB);
    }
  }
}

async function removeTabsFromSourceData(
  docA: Document,
  session: CrossDragSession,
  anyMoved: boolean,
): Promise<void> {
  let nextA = getData(docA);
  const liveIds = new Set(getLiveOpenTabIds(docA));
  if (session.kind === "category" && session.sourceCategoryId) {
    const catStillHasLiveTabs = nextA.categories.some(
      (c) =>
        c.id === session.sourceCategoryId &&
        c.tabIds.some((id) => liveIds.has(id)),
    );
    // Delete source category shell once it moved (or was empty). If nothing
    // moved at all (all transfers failed), leave A's category untouched.
    if (!catStillHasLiveTabs || anyMoved || session.itemEntries.length === 0) {
      nextA = deleteCategory(nextA, session.sourceCategoryId);
    }
  }
  // Prune by currently live native tab ids in A: covers tabs closed after
  // recreating them unloaded in B, and keeps empty categories in place.
  nextA = cleanStaleTabIds(nextA, liveIds);
  try {
    await commitWindowData(docA, nextA);
  } catch (err) {
    vtLogError(err, "persist source window after cross-window drop failed");
  } finally {
    if (isWindowAlive(docA)) {
      clearSourceFlushFailsafe(docA);
      setCategoryHandoffRenderHold(docA, false);
      renderWindowImmediately(docA, getData(docA));
    }
  }
}

async function performLibraryDrop(
  session: CrossDragSession,
  docB: Document,
  slot: number,
  commitDeferred?: CommitDeferred,
): Promise<void> {
  try {
    const docA = session.sourceDoc;
    const lib = session.librarySource;
    if (!lib || !isWindowAlive(docB)) return;
    const targetZtabs = getZoteroTabs(docB) as any;
    const sourceZtabs = getZoteroTabs(docA) as any;
    if (!targetZtabs) return;

    const computeTargetFirstUnpinned = (): number => {
      const tabs = (targetZtabs._tabs as any[] | undefined) || [];
      const idx = tabs.findIndex((t) => !t.pinned);
      return idx === -1 ? tabs.length : idx;
    };
    const entriesB = getLibraryTabEntries(docB);
    const plan = computeLibraryInsertPlan(
      entriesB,
      slot,
      computeTargetFirstUnpinned(),
    );

    const beforeLibIds = new Set(entriesB.map((e) => e.id));
    try {
      // Add as an UNSELECTED `library-unloaded` tab in B (`select: false`):
      // never opens/focuses a view in B and never triggers native moveToWindow's
      // forced selection/focus. Move out of A once confirmed created in B.
      const returnedId = targetZtabs.addLibraryTab({
        title: lib.title || undefined,
        icon: lib.icon,
        state: lib.state,
        index: plan.index,
        pinned: plan.pinned,
        select: false,
      });
      const newIdStr =
        returnedId !== undefined && returnedId !== null
          ? String(returnedId)
          : "";
      const created =
        (newIdStr &&
          getLibraryTabEntries(docB).find((e) => e.id === newIdStr)) ||
        getLibraryTabEntries(docB).find((e) => !beforeLibIds.has(e.id));
      const targetLibId = newIdStr || created?.id || null;
      if (targetLibId) session.landedLibraryTabId = targetLibId;
      const createdTab = targetLibId
        ? findSourceTab(targetZtabs, targetLibId)
        : undefined;
      if (!targetLibId || !createdTab) return;

      // `addLibraryTab` only forwards icon/state into `tab.data`; restore the
      // unpinned marker explicitly like Zotero's own undoClose hook does.
      if (lib.unpinned && !plan.pinned && createdTab.data) {
        createdTab.data.unpinned = true;
      }

      // Insert B's real library row synchronously right now (with row-expand
      // already suppressed by `settleCrossWindowLibraryDrop`) so the landing
      // card has a live target row to track before `commitDeferred` resolves.
      try {
        syncLibraryTabsSection(docB);
      } catch (err) {
        vtLogError(err, "sync target library section after drop failed");
      }

      // Remove A's original library tab (keeps A's open window and current
      // tab focus; only when A still has at least one other library tab).
      // A's sidebar sync hold stays ON so the row we removed on drop is NOT
      // re-created while the close is still in flight; releasing the hold in
      // `finally` performs one clean reconcile (or fade-out of leftovers).
      if (isWindowAlive(docA) && sourceZtabs) {
        const libCountA = getLibraryTabEntries(docA).length;
        const srcTabA = findSourceTab(sourceZtabs, lib.id);
        if (
          srcTabA &&
          srcTabA.closable !== false &&
          canCloseLibraryTab(sourceZtabs, lib.id, libCountA)
        ) {
          try {
            sourceZtabs.close(lib.id, {
              skipHistory: true,
              skipFocus: true,
              skipWindowClose: true,
            });
          } catch (err) {
            vtLogError(err, "close source library tab after drop failed");
          }
        }
      }
    } catch (err) {
      vtLogError(err, "cross-window library drop failed");
    }
  } finally {
    if (isWindowAlive(session.sourceDoc)) {
      // Releases A's library sync hold and runs a single suppressed-expand sync.
      setLibraryTabsSyncHold(session.sourceDoc, false);
    }
    session.landedCommitDone = true;
    commitDeferred?.resolve();
  }
}

/* ------------------------------ Source cleanup ----------------------------- */

/**
 * Hard cleanup on source A when B consumed the drop. Runs in `dragend` CAPTURE
 * phase on `docA` while A's float card + source proxy are still intact, and
 * stops immediate propagation so A's local `dragend` handlers never start a
 * cancel flight back to A's origin.
 */
function cleanupSourceAfterConsumedDrop(session: CrossDragSession): void {
  if (session.sourceCleaned) return;
  session.sourceCleaned = true;
  const docA = session.sourceDoc;
  if (!isWindowAlive(docA)) return;
  const sidebar = getSidebar(docA);

  if (session.kind === "library") {
    try {
      hardResetLibraryDragForCrossWindow(docA);
    } catch (err) {
      vtLogError(err, "library source cleanup failed");
    }
    // `hardReset` restores the original row into A's list and releases the
    // sync hold. Re-engage the sync hold and detach the source row(s) in this
    // SAME turn before paint so A's original library row never flashes back
    // while `performLibraryDrop` finishes creating in B and closing in A.
    // `performLibraryDrop`'s `finally` releases the hold (or keeps the row
    // recreated cleanly if A must retain it).
    setLibraryTabsSyncHold(docA, true);
    if (session.librarySource?.id) {
      const libSel = `.${LIBRARY_BTN_CLASS}[data-tab-id="${CSS.escape(session.librarySource.id)}"]`;
      docA
        .querySelectorAll<HTMLElement>(libSel)
        .forEach((el: HTMLElement) => el.remove());
    }
    sidebar?.classList.remove("vt-dragging");
    return;
  }

  if (session.kind === "category") {
    try {
      endCategoryDragSourceStateOnly(docA);
    } catch {
      // Ignore.
    }
    // `removeFloatDragImmediate` temporarily puts the original header back
    // into A's source wrapper and restores its expanded height. In the SAME
    // synchronous JS turn (before any paint) we remove that wrapper from A's
    // DOM and KEEP A's render hold engaged until all tabs have moved and
    // A's layout data has been updated. This prevents A's category from
    // flashing back at its old position during the async window transfer.
    removeFloatDragImmediate(docA);
    if (session.sourceCategoryId) {
      const selector = `.vertical-tabs-category[data-category-id="${CSS.escape(session.sourceCategoryId)}"]`;
      docA
        .querySelectorAll<HTMLElement>(selector)
        .forEach((el: HTMLElement) => el.remove());
    }
    clearCategoryGapPreview(docA, false);
    clearCategoryRelease(docA);
    clearCategoryPreview(docA, false);
    clearDropPreview(docA, false);
    clearAllItemDropIndicators(docA);
    setDraggedTabId(docA, null);
    setDraggedRowHeight(docA, null);
    setDragSourceCategoryId(docA, null);
    setCategoryHandoffRenderHold(docA, true);
    setDropRenderPending(docA, false);
    sidebar?.classList.remove("vt-dragging");
    invalidateRowHeightCache();
    // Render-hold backstop is shared in `armCommitHoldFailsafe` (B's timer also
    // releases A's hold if the async transfer never settles).
    return;
  }

  // item (single or multi): same rule as category above — `removeFloatDragImmediate`
  // briefly restores original rows into their source slots; in the SAME JS turn
  // before paint we remove those source rows from A's DOM and KEEP A's render
  // hold ON until `removeTabsFromSourceData` persists and re-renders A cleanly.
  // Without this the original row(s) visibly reappear at the origin for the
  // duration of the async transfer into B.
  removeFloatDragImmediate(docA);
  setCategoryHandoffRenderHold(docA, true);
  setDropRenderPending(docA, false);
  endMultiDrag(docA, true);
  setDraggedTabId(docA, null);
  setDraggedRowHeight(docA, null);
  setDragSourceCategoryId(docA, null);
  clearDropPreview(docA, false);
  clearCategoryPreview(docA, false);
  clearItemShiftPreview(docA);
  clearAllItemDropIndicators(docA);
  for (const entry of session.itemEntries) {
    const sel = `.vertical-tabs-item[data-tab-id="${CSS.escape(entry.oldTabId)}"]`;
    docA
      .querySelectorAll<HTMLElement>(sel)
      .forEach((el: HTMLElement) => el.remove());
  }
  docA
    .querySelectorAll(".vertical-tabs-item.dragging")
    .forEach((el: Element) => el.classList.remove("dragging"));
  sidebar?.classList.remove("vt-dragging");
  setCategoryHandoffRenderHold(docA, true);
  invalidateRowHeightCache();
  scheduleSourceFlushFailsafe(docA);
}

const SOURCE_FLUSH_TIMERS = new WeakMap<Document, number>();

function clearSourceFlushFailsafe(docA: Document): void {
  const prev = SOURCE_FLUSH_TIMERS.get(docA);
  if (prev === undefined) return;
  SOURCE_FLUSH_TIMERS.delete(docA);
  docA.defaultView?.clearTimeout(prev);
}

function scheduleSourceFlushFailsafe(docA: Document): void {
  const win = docA.defaultView;
  if (!win) return;
  const prev = SOURCE_FLUSH_TIMERS.get(docA);
  if (prev !== undefined) win.clearTimeout(prev);
  const id = win.setTimeout(() => {
    SOURCE_FLUSH_TIMERS.delete(docA);
    if (!isWindowAlive(docA)) return;
    setCategoryHandoffRenderHold(docA, false);
    // Rebuild A from live native tab ids only: tabs that already left for B
    // must never reappear at their old position, while unmoved tabs return.
    const liveIds = new Set(getLiveOpenTabIds(docA));
    renderWindowImmediately(docA, cleanStaleTabIds(getData(docA), liveIds));
  }, HOLD_FAILSAFE_MS);
  SOURCE_FLUSH_TIMERS.set(docA, id);
}

/* --------------------------------- Events ---------------------------------- */

/**
 * Native tab moves/closes in source window A MUST NOT start inside B's `drop`
 * event dispatch: detaching/closing A's drag source row before Gecko fires
 * `dragend` on it can keep `dragend` from reaching `docA`, leaving A's local
 * drag flags (`draggedTabId`, multi-drag, category source) stuck. Defer the
 * actual move to a macrotask (runs right after `dragend` and our capture-phase
 * source cleanup), and arm a source-cleanup backstop just in case.
 */
function scheduleAfterSourceDragEnd(
  session: CrossDragSession,
  docB: Document,
  start: () => void,
): void {
  const winB = docB.defaultView;
  const startLater = () => {
    if (_active === session) _active = null;
    if (!session.sourceCleaned) {
      try {
        cleanupSourceAfterConsumedDrop(session);
      } catch {
        // Ignore backstop cleanup errors.
      }
    }
    start();
  };
  if (winB) {
    winB.setTimeout(startLater, 0);
    winB.setTimeout(() => {
      if (!session.sourceCleaned) {
        try {
          cleanupSourceAfterConsumedDrop(session);
        } catch {
          // Ignore.
        }
      }
    }, 600);
  } else {
    startLater();
  }
}

function handleTargetDrop(
  docB: Document,
  session: CrossDragSession,
  e: DragEvent,
): void {
  // Always shield B's own local drop handlers from a foreign window's drop.
  e.preventDefault();
  e.stopImmediatePropagation();

  if (session.dropHandled || session.consumedByTarget) return;
  const { x, y } = getClientPoint(docB, e);
  const point = { x, y };

  const rejectInvalidDrop = () => {
    // Not consumed: dropEffect stays "none" so A's native dragend handlers
    // treat this as a CANCEL and fly A's original card back to its origin.
    try {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    } catch {
      // Ignore protected-mode DataTransfer errors.
    }
    session.consumedByTarget = false;
    session.dropHandled = true;
    teardownSessionTarget(session, true);
    // Reveal A's own card again (at A's last on-screen position) right before
    // A's bubble-phase `dragend` runs its cancel return animation.
    setSourceCardHidden(session, false);
  };

  if (session.kind === "library") {
    if (!isCrossWindowLibraryPoint(docB, x, y)) {
      rejectInvalidDrop();
      return;
    }
    const landingRect = computeLibraryLandingRect(docB, session);
    const slot = applyCrossWindowLibraryPreview(docB, x, y);
    if (slot < 0) {
      rejectInvalidDrop();
      return;
    }
    session.libSlot = slot;
    session.consumedByTarget = true;
    session.dropHandled = true;
    session.previewValid = true;
    // Freeze the library section's shifted preview gap via settle (its own
    // MutationObserver clears the spacer once the real row lands). Keep the
    // category render hold ON during the flight so unrelated tab-notifier
    // renders can't rebuild around the card; `onFinish` releases it.
    settleCrossWindowLibraryDrop(docB);
    setCategoryHandoffRenderHold(docB, true);
    session.previewActive = false;
    session.previewDoc = null;
    const commitDeferred = createCommitDeferred();
    startLandingFlight(
      docB,
      session,
      point,
      landingRect,
      () => resolveLibraryTargetRow(docB, session),
      commitDeferred.promise,
      () => {
        if (!isWindowAlive(docB)) return;
        clearCrossWindowLibraryPreview(docB);
        session.previewActive = false;
        session.previewDoc = null;
        setCategoryHandoffRenderHold(docB, false);
        flushDeferredRender(docB);
      },
    );
    scheduleAfterSourceDragEnd(session, docB, () => {
      void performLibraryDrop(session, docB, slot, commitDeferred).catch(
        (err) => {
          vtLogError(err, "cross-window library drop failed");
          commitDeferred.resolve();
          if (isWindowAlive(docB) && !session.landingFlightActive) {
            clearTargetPreview(docB, session, false);
          }
        },
      );
    });
    return;
  }

  if (session.kind === "item") {
    // "+ New Category" dashed zone drop: prompt immediately inside `drop` so
    // the dialog's sidebar collapse guard engages synchronously, before A's
    // dragend. Source tabs stay untouched until the user confirms a name.
    const zoneVisible =
      session.newCategoryMode || isNewCategoryZoneVisible(docB);
    const inZone =
      zoneVisible &&
      isPointInSidebar(docB, x, y) &&
      !isLibrarySectionPointer(docB, y) &&
      isNewCategoryZonePointer(docB, y);
    if (inZone) {
      const namePromise = promptCategoryName(docB, {
        title: getString("vertical-tabs-add-category"),
        initial: getString("vertical-tabs-category-new"),
        inputId: "vt-cross-window-new-category-drop-input",
      });
      setNewCategoryZoneVisibleForCrossWindow(docB, false);
      session.newCategoryMode = false;
      session.consumedByTarget = true;
      session.dropHandled = true;
      session.previewValid = true;
      session.previewActive = false;
      session.previewDoc = null;
      session.itemDropTarget = null;
      setCategoryHandoffRenderHold(docB, false);
      clearPreviewVisualsOnly(docB, "item", false);
      flushDeferredRender(docB);
      removeTargetCard(session);
      scheduleAfterSourceDragEnd(session, docB, () => {
        void namePromise
          .then((name) => performNewCategoryDrop(session, docB, name))
          .catch((err) => {
            vtLogError(err, "cross-window new-category drop failed");
            refreshSourceAfterCancelledNewCategory(session.sourceDoc);
          });
      });
      return;
    }

    const resolved = updateItemPreview(docB, session, x, y) ?? null;
    if (!resolved) {
      rejectInvalidDrop();
      return;
    }
    const landingRect = computeItemLandingRect(docB, session);
    session.itemDropTarget = resolved;
    session.consumedByTarget = true;
    session.dropHandled = true;
    session.previewValid = true;
    // Keep B's reserved preview gap + render hold frozen while the clone card
    // flies onto the slot; clear only the insertion line indicators. Commit
    // below rebuilds fresh DOM from real moved data and releases the hold.
    clearAllItemDropIndicators(docB);
    docB
      .querySelectorAll(
        ".vertical-tabs-category.drag-over, .vertical-tabs-drop-zone.drag-over",
      )
      .forEach((el: Element) => el.classList.remove("drag-over"));
    setCategoryHandoffRenderHold(docB, true);
    session.previewActive = false;
    session.previewDoc = null;
    const commitDeferred = createCommitDeferred();
    startLandingFlight(
      docB,
      session,
      point,
      landingRect,
      () => resolveItemTargetRow(docB, session),
      commitDeferred.promise,
      () => {
        if (!isWindowAlive(docB)) return;
        if (!session.landedCommitDone) {
          session.previewActive = false;
          session.previewDoc = null;
          clearPreviewVisualsOnly(docB, session.kind, false);
        }
        setCategoryHandoffRenderHold(docB, false);
        flushDeferredRender(docB);
      },
    );
    armCommitHoldFailsafe(docB, session);
    scheduleAfterSourceDragEnd(session, docB, () => {
      void performItemOrCategoryDrop(
        session,
        docB,
        resolved,
        null,
        commitDeferred,
      ).catch((err) => {
        vtLogError(err, "cross-window item drop failed");
        commitDeferred.resolve();
        if (isWindowAlive(docB) && !session.landingFlightActive) {
          clearTargetPreview(docB, session, false);
        }
      });
    });
    return;
  }

  // category
  const okGap =
    isPointInSidebar(docB, x, y) &&
    !isLibrarySectionPointer(docB, y) &&
    updateCategoryPreview(docB, session, x, y);
  if (!okGap) {
    rejectInvalidDrop();
    return;
  }
  const landingRect = computeCategoryLandingRect(docB, session);
  const gapInsert: string | null =
    session.categoryInsertBefore !== undefined
      ? session.categoryInsertBefore
      : (getCategoryGapInsertBefore(docB) ?? null);
  session.categoryInsertBefore = gapInsert;
  session.consumedByTarget = true;
  session.dropHandled = true;
  session.previewValid = true;
  // Leave B's shifted gap geometry (one-header blank slot) open underneath the
  // flying header card; only fade the green bar line. The card flies into that
  // exact slot, and once both flight and async tab/data commit finish, the real
  // wrapper is rendered synchronously in that same frame and smoothly unfolds.
  docB
    .querySelectorAll<HTMLElement>(".vertical-tabs-category-gap-indicator")
    .forEach((el: HTMLElement) => {
      el.style.opacity = "0";
    });
  docB
    .querySelectorAll(".vertical-tabs-category.drag-over")
    .forEach((el: Element) => el.classList.remove("drag-over"));
  setCategoryHandoffRenderHold(docB, true);
  session.previewActive = false;
  session.previewDoc = null;

  positionTargetCard(docB, session, point);
  const card = session.cardEl;
  if (!card) {
    // Defensive fallback: card already detached — run plain data commit path.
    armCommitHoldFailsafe(docB, session);
    scheduleAfterSourceDragEnd(session, docB, () => {
      void performItemOrCategoryDrop(
        session,
        docB,
        { categoryId: null },
        gapInsert,
      ).catch((err) => {
        vtLogError(err, "cross-window category drop failed");
        if (isWindowAlive(docB)) clearTargetPreview(docB, session, false);
      });
    });
    return;
  }
  session.cardEl = null;
  session.landingFlightCancel?.();
  const handoff = startCrossWindowCategoryHandoff(docB, card, {
    startX: session.cardX,
    startY: session.cardY,
    fallbackRect: landingRect,
    expandOnLand: !session.categoryInfo?.collapsed,
    prepareTarget: () =>
      prepareCategoryCommitForReveal(session, docB, gapInsert),
    onFallback: () => {
      session.landedCommitDone = true;
      if (isWindowAlive(docB)) clearTargetPreview(docB, session, false);
      const docA = session.sourceDoc;
      if (isWindowAlive(docA)) {
        setCategoryHandoffRenderHold(docA, false);
        renderWindowImmediately(docA, getData(docA));
      }
    },
  });
  session.landingFlightCancel = handoff.cancel;
  armCommitHoldFailsafe(docB, session);
}

/** Hard release of B's render hold if async tab transfers ever stall. */
function armCommitHoldFailsafe(
  docB: Document,
  session: CrossDragSession,
): void {
  const winB = docB.defaultView;
  if (!winB) return;
  const token = session.token;
  winB.setTimeout(() => {
    if (session.token !== token || session.landedCommitDone) return;
    session.landedCommitDone = true;
    session.landingFlightCancel?.();
    session.landingFlightCancel = null;
    if (isWindowAlive(docB)) {
      setCategoryHandoffRenderHold(docB, false);
      clearPreviewVisualsOnly(docB, session.kind, false);
      flushDeferredRender(docB);
    }
    const docA = session.sourceDoc;
    if (isWindowAlive(docA)) {
      setCategoryHandoffRenderHold(docA, false);
      renderWindowImmediately(docA, getData(docA));
    }
  }, HOLD_FAILSAFE_MS);
}

/* ----------------------- Per-document init / destroy ----------------------- */

export function initCrossWindowDrag(doc: Document): void {
  destroyCrossWindowDrag(doc);

  const onCaptureDragStart = (ev: Event) => {
    try {
      const e = ev as DragEvent;
      (doc as any)[PENDING_SOURCE_KEY] =
        captureSourceSnapshot(doc, e) || undefined;
    } catch (err) {
      vtLogError(err, "cross-window capture dragstart failed");
      delete (doc as any)[PENDING_SOURCE_KEY];
    }
  };

  const onBubbleDragStart = (ev: Event) => {
    try {
      publishSourceSession(doc, ev as DragEvent);
    } catch (err) {
      vtLogError(err, "cross-window bubble dragstart failed");
    }
  };

  /**
   * Source window A's REAL `dragover` (capture): unlike `drag` (which always
   * fires on source A every frame regardless of which window is on top and
   * whose screen coords also match A's geometry when A and B overlap), A only
   * receives `dragover` when the pointer is actually over A's hit-testable
   * content on top. So switching focus/previews back to A here can NEVER
   * fight window B's `dragover` in a foreground ping-pong loop.
   */
  const onSourceWindowDragOver = () => {
    const session = _active;
    if (!session || session.sourceDoc !== doc) return;
    if (session.consumedByTarget || session.dropHandled) return;

    const hasTargetState =
      !!session.targetDoc ||
      !!session.previewDoc ||
      session.newCategoryMode ||
      session.raisedWindowDoc !== doc;
    if (!hasTargetState) return;

    // Cooldown prevents boundary jitter from re-triggering layout teardown.
    if (Date.now() - session.lastRaiseSwitchAt < WINDOW_RAISE_COOLDOWN_MS)
      return;

    const docB = session.targetDoc || session.previewDoc;
    if (docB && isWindowAlive(docB)) {
      if (
        session.previewActive ||
        session.previewDoc ||
        session.newCategoryMode ||
        (session.kind === "item" && isNewCategoryZoneVisible(docB))
      ) {
        clearTargetPreview(docB, session, true);
      } else {
        setCategoryHandoffRenderHold(docB, false);
      }
    }
    session.newCategoryMode = false;
    removeTargetCard(session);
    session.targetDoc = null;
    setSourceCardHidden(session, false);
    noteWindowRaisedForSession(session, doc);
  };

  /**
   * `floatDragCard`'s `drag` capture handler forces `dropEffect = "move"`.
   * This bubble-phase listener on the same `doc` runs AFTER it and restores
   * the cross-window cursor outcome (illegal "none" over B's invalid regions
   * and outside windows, "move" over B's valid drop slot).
   */
  const onSourceDragBubbleEffect = (ev: Event) => {
    const session = _active;
    if (!session || session.sourceDoc !== doc) return;
    if (session.consumedByTarget || session.dropHandled) return;
    const e = ev as DragEvent;
    // Only apply cross-window cursor outcome while B is the window currently
    // under the cursor (tracked by real dragover events, not overlapping rects).
    const docB = session.targetDoc;
    if (
      !docB ||
      session.raisedWindowDoc !== docB ||
      Date.now() - session.lastTargetOverAt > 250
    ) {
      return;
    }
    const validInB = session.previewValid;
    try {
      if (e.dataTransfer)
        e.dataTransfer.dropEffect = validInB ? "move" : "none";
    } catch {
      // Ignore protected-mode DataTransfer errors.
    }
  };

  const onSourceDragEnd = (ev: Event) => {
    const session = _active;
    if (!session || session.sourceDoc !== doc) return;
    delete (doc as any)[PENDING_SOURCE_KEY];
    _active = null;
    if (session.consumedByTarget) {
      // Stop A's row/header/library dragend handlers from launching a cancel
      // flight and rebuilding A's sidebar against the moved-away layout.
      // Preview slot + B's landing flight are left running to finish in B.
      ev.preventDefault();
      ev.stopImmediatePropagation();
      removeTargetCard(session);
      cleanupSourceAfterConsumedDrop(session);
      if (session.targetDoc && isWindowAlive(session.targetDoc)) {
        keepTargetForegroundAfterDrop(session.targetDoc, session);
      }
    } else {
      // Cancelled / dropped on B's invalid area / dropped back outside B's
      // valid target: clean B quietly, restore A's card visibility BEFORE A's
      // bubble `dragend` fires so A's native cancel-flight returns the card
      // from its visible position back to A's original slot.
      teardownSessionTarget(session, true);
      setSourceCardHidden(session, false);
    }
  };

  const isForeignSession = (): CrossDragSession | null => {
    const session = _active;
    if (!session || session.sourceDoc === doc) return null;
    if (session.consumedByTarget) return null;
    return session;
  };

  const onTargetDragEnter = (ev: Event) => {
    const session = isForeignSession();
    if (!session) return;
    const e = ev as DragEvent;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (session.dropHandled) return;
    handleTargetOver(doc, session, e);
  };

  const onTargetDragOver = (ev: Event) => {
    const session = isForeignSession();
    if (!session) return;
    const e = ev as DragEvent;
    // Block B's local dragover handlers (rows, wrappers, library section,
    // new-category strip, sidebar) so only this cross-window preview shows.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (session.dropHandled) return;
    handleTargetOver(doc, session, e);
  };

  const onTargetDragLeave = (ev: Event) => {
    const session = isForeignSession();
    if (!session) return;
    const e = ev as DragEvent;
    if (session.dropHandled) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    const related = e.relatedTarget as Node | null;
    if (related && doc.contains(related)) return;
    e.preventDefault();
    e.stopImmediatePropagation();

    if (isScreenPointInWindow(doc, e.screenX, e.screenY)) {
      // Still inside B (e.g. crossing into a child <browser>/iframe): keep the
      // B clone card following the cursor and keep current preview state.
      const point = getClientPoint(doc, e);
      ensureTargetCard(doc, session, point);
      setSourceCardHidden(session, true);
      return;
    }

    // Cursor genuinely left window B.
    removeTargetCard(session);
    if (
      session.previewActive ||
      session.previewDoc ||
      session.newCategoryMode
    ) {
      clearTargetPreview(doc, session, true);
    } else if (session.kind === "item" && isNewCategoryZoneVisible(doc)) {
      setNewCategoryZoneVisibleForCrossWindow(doc, false);
    }
    if (isScreenPointInWindow(session.sourceDoc, e.screenX, e.screenY)) {
      noteWindowRaisedForSession(session, session.sourceDoc);
      setSourceCardHidden(session, false);
    } else {
      noteWindowRaisedForSession(session, null);
      setSourceCardHidden(session, true);
    }
  };

  const onTargetDrop = (ev: Event) => {
    const session = isForeignSession();
    if (!session) return;
    try {
      handleTargetDrop(doc, session, ev as DragEvent);
      if (session.consumedByTarget) {
        keepTargetForegroundAfterDrop(doc, session);
      }
    } catch (err) {
      vtLogError(err, "cross-window target drop failed");
      session.consumedByTarget = false;
      teardownSessionTarget(session, false);
      setSourceCardHidden(session, false);
    }
  };

  const handlers: CrossWindowHandlers = {
    onCaptureDragStart,
    onBubbleDragStart,
    onSourceWindowDragOver,
    onSourceDragBubbleEffect,
    onSourceDragEnd,
    onTargetDragEnter,
    onTargetDragOver,
    onTargetDragLeave,
    onTargetDrop,
  };

  doc.addEventListener("dragstart", onCaptureDragStart, true);
  doc.addEventListener("dragstart", onBubbleDragStart, false);
  doc.addEventListener("dragover", onSourceWindowDragOver, true);
  doc.addEventListener("drag", onSourceDragBubbleEffect, false);
  doc.addEventListener("dragend", onSourceDragEnd, true);
  doc.addEventListener("dragenter", onTargetDragEnter, true);
  doc.addEventListener("dragover", onTargetDragOver, true);
  doc.addEventListener("dragleave", onTargetDragLeave, true);
  doc.addEventListener("drop", onTargetDrop, true);
  (doc as any)[BOUND_KEY] = handlers;
}

export function destroyCrossWindowDrag(doc: Document): void {
  const bound = (doc as any)[BOUND_KEY] as CrossWindowHandlers | undefined;
  if (bound) {
    doc.removeEventListener("dragstart", bound.onCaptureDragStart, true);
    doc.removeEventListener("dragstart", bound.onBubbleDragStart, false);
    doc.removeEventListener("dragover", bound.onSourceWindowDragOver, true);
    doc.removeEventListener("drag", bound.onSourceDragBubbleEffect, false);
    doc.removeEventListener("dragend", bound.onSourceDragEnd, true);
    doc.removeEventListener("dragenter", bound.onTargetDragEnter, true);
    doc.removeEventListener("dragover", bound.onTargetDragOver, true);
    doc.removeEventListener("dragleave", bound.onTargetDragLeave, true);
    doc.removeEventListener("drop", bound.onTargetDrop, true);
    delete (doc as any)[BOUND_KEY];
  }
  delete (doc as any)[PENDING_SOURCE_KEY];

  if (
    _active &&
    (_active.sourceDoc === doc ||
      _active.targetDoc === doc ||
      _active.previewDoc === doc)
  ) {
    const session = _active;
    _active = null;
    if (session.kind === "item") {
      setNewCategoryZoneVisibleForCrossWindow(doc, false);
    }
    session.landingFlightCancel?.();
    session.landingFlightCancel = null;
    teardownSessionTarget(session, false);
    if (isWindowAlive(session.sourceDoc)) {
      setSourceCardHidden(session, false);
      setCategoryHandoffRenderHold(session.sourceDoc, false);
      flushDeferredRender(session.sourceDoc);
    }
  }
}
