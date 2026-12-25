/**
 * Custom floating-card drag layer for vertical tab dragging.
 *
 * Core design: the TOP floating card IS the original dragged row node itself
 * (moved into `document.documentElement`), NOT a clone. Text, font, ellipsis,
 * icon subtree, inline styles and event listeners are therefore identical by
 * construction — never two different elements trying to crossfade into each
 * other.
 *
 * Why moving the original node works with HTML5 DnD:
 * - `setDragImage` uses a rendered 1x1 transparent <canvas>, so Gecko's native
 *   snapshot does not matter and never produces a semi-transparent ghost.
 * - The row is `pointer-events: none` while floating, so hit-testing for
 *   dragover/drop goes straight through to the underlying sidebar rows.
 * - Reparenting within the same document keeps the node connected, so its own
 *   `dragend` listener (and every click/contextmenu listener) keeps firing.
 * - Re-renders clear `container.innerHTML`, which cannot touch the card while
 *   it lives on `documentElement`. Only at the final landing instant is the
 *   node placed back into the exact `targetRow` DOM slot.
 *
 * Layout parity during the drag:
 * - For item rows, a 0-height, 0-margin, `overflow:hidden` proxy carrying
 *   `.vt-drag-source-collapsed` is left at the source row's original position.
 *   Every baseline metric rule (collapsed-source detection in
 *   dragRowMetrics, visible-row exclusion in dropContainerUtils, exclusion in
 *   dropPreview) sees the exact same DOM geometry as before.
 * - For library rows (a flex column with non-collapsing 4px margins), removing
 *   the row from the flex flow removes `rowHeight + 8px`, which is already the
 *   exact `shiftHeight` formula used by libraryTabDrop, so no proxy is needed.
 *
 * Landing:
 * - `isFloatDragActive` stays true for the WHOLE handoff so post-drop renders
 *   skip `playMultiTabRelease` (`vt-drop-settle` starts at translateY(-6px)
 *   and used to poison the measured target top, shifting the card ~5px up).
 * - The original row flies from scale(0.9) to scale(1) on its real destination
 *   row's exact border-box rect, then replaces that real row atomically and
 *   restores its natural classes/inline styles. Only box-shadow/background
 *   settle smoothly — text never crossfades, never double-renders.
 */

import { isDarkMode } from "../render/colorUtils";
import { cancelCategoryCollapseAnimation } from "../render/categoryCollapse";
import { syncItemCloseButtonColor } from "../render/categoryTheme";
import { applyInitialSourceSlotPreview } from "./dropPreview";
import {
  clearLineCollapseExits,
  playLineCollapseExit,
  snapshotCategoryIndicatorLine,
  snapshotItemIndicatorLine,
  type LineExitSnapshot,
} from "./dropLineCollapse";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const STATE_KEY = "__vtFloatDragCardState";
const BASE_Z_INDEX = 2147483646;
const SIDEBAR_ID_LITERAL = "better-vertical-tabs-vertical-tabs-sidebar";

type FloatKind = "item" | "library" | "category";

export const FLOAT_CARD_SCALE = 0.9;
/** Pulled slightly aside (right) so it sits off the landing slot and follows the hand. */
export const FLOAT_PULL_ASIDE_PX = 12;
/** Lifted slightly up relative to the grab point (negative = upward). */
export const FLOAT_LIFT_Y_PX = -8;
/** At most three stacked cards (1 grabbed on top + up to 2 underneath). */
export const MAX_STACK_CARDS = 3;
/** Tight offsets per deeper layer so stacked cards just peek out underneath. */
export const STACK_OFFSET_X_PX = 3;
export const STACK_OFFSET_Y_PX = 5;
/** Grow + spring into the placement slot BEFORE swapping back into the list. */
export const FLOAT_FLIGHT_MS = 280;
export const FLOAT_FADE_MS = 160;
/** Entrance rounded-card fade-in duration (ms). */
export const FLOAT_ENTRANCE_FADE_MS = 180;
/** Card background/shadow start dissolving at this fraction of the flight. */
export const SURFACE_FADE_START_RATIO = 0.5;
/**
 * Spring easing with a gentle overshoot (~5% peak) that settles to 1 —
 * used for the landing / cancel-return flight ("every item springs into its
 * new place" from kubai-drag-ripple, with enough bounce to feel elastic).
 */
export const FLOAT_SPRING_EASING =
  "linear(0, 0.06, 0.17, 0.32, 0.5, 0.68, 0.85, 0.98, 1.045, 1.05, 1.035, 1.012, 1.001, 0.997, 1)";
const FLOAT_SPRING_FALLBACK_EASING = "cubic-bezier(0.3, 1.35, 0.5, 1)";
/** Proxy class for the collapsed source slot (shares the collapsed CSS rule). */
export const SOURCE_PROXY_ATTR = "data-vt-source-proxy";
/** Invisible spacer class animating height open on cancel/invalid-drop return. */
export const RETURN_SLOT_CLASS = "vt-drag-return-slot";
export const HIDDEN_ROW_ATTR = "data-vt-card-hidden";
const FLIGHT_MAX_WAIT_FOR_RENDER_MS = 56;
const FLIGHT_SETTLE_PAD_MS = 24;
const HANDOFF_SAFETY_MS = 1200;
export const FOLLOW_TICK_MS = 16;
/** Global cursor marker on <html>: requests the grab-hand cursor everywhere. */
export const FLOAT_CURSOR_CLASS = "vt-drag-cursor";

export interface FloatCardPose {
  x: number;
  y: number;
  scale: number;
  transform: string;
}

export interface FloatRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LayerMotion {
  /** Exponential time constant (ms) for the follow loop — smaller = tighter. */
  followTauMs: number;
  /** Tiny stagger on landing/cancel so layers arrive in a quick cascade. */
  flightDelayMs: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * How many floating cards to draw for a given number of dragged tabs:
 * 1 tab -> 1 card, 2 tabs -> 2 cards, 3+ tabs -> 3 cards (capped stack).
 */
export function computeStackCardCount(draggedCount: number): number {
  if (draggedCount <= 0) return 0;
  return Math.min(MAX_STACK_CARDS, Math.floor(draggedCount));
}

/** Top-left + scale(0.9) with transform-origin 0 0. */
export function computeFloatCardPose(
  pointerX: number,
  pointerY: number,
  grabX: number,
  grabY: number,
  scale: number = FLOAT_CARD_SCALE,
): FloatCardPose {
  const x = pointerX - grabX * scale + FLOAT_PULL_ASIDE_PX;
  const y = pointerY - grabY * scale + FLOAT_LIFT_Y_PX;
  return {
    x,
    y,
    scale,
    transform: `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${scale})`,
  };
}

/** Position of a deeper stack layer relative to the top card's pose. */
export function computeStackedCardPose(
  basePose: FloatCardPose,
  layerIndex: number,
): FloatCardPose {
  const x = basePose.x + layerIndex * STACK_OFFSET_X_PX;
  const y = basePose.y + layerIndex * STACK_OFFSET_Y_PX;
  return {
    x,
    y,
    scale: basePose.scale,
    transform: `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${basePose.scale})`,
  };
}

/** Target border-box height for the returning tab's expanding slot. */
export function computeReturnSlotTargetHeight(sourceHeight: number): number {
  return round2(Math.max(0, sourceHeight));
}

/**
 * Frame-rate-independent exponential smoothing factor for one tick.
 * Never holds still for a fixed delay window, so trailing layers never
 * start-stop between pointer events.
 */
export function computeLerpAlpha(dtMs: number, tauMs: number): number {
  if (dtMs <= 0) return 0;
  if (tauMs <= 0) return 1;
  return 1 - Math.exp(-dtMs / tauMs);
}

/** Small time constants so trailing is subtle: 8 / 18 / 28ms. */
export function computeLayerMotion(layerIndex: number): LayerMotion {
  const layer = Math.max(0, Math.floor(layerIndex));
  return {
    followTauMs: 8 + layer * 10,
    flightDelayMs: layer * 10,
  };
}

/** Landing border-box rect centered vertically on the insertion line. */
export function computeFloatLandingRect(
  lineCenterY: number,
  left: number,
  width: number,
  height: number,
): FloatRect {
  return { left, top: lineCenterY - height / 2, width, height };
}

/** Pure FLIP offset from a visual rect to a natural-layout target rect. */
export function computeFlipDelta(
  visual: { left: number; top: number },
  natural: { left: number; top: number },
): { dx: number; dy: number } {
  return {
    dx: round2(visual.left - natural.left),
    dy: round2(visual.top - natural.top),
  };
}

/**
 * Soft initial lift that ramps into tight pointer tracking: time constant
 * starts ~42ms (no 86%-in-one-frame snap) and decays toward ~9ms over 300ms.
 */
export function computeEntranceTau(elapsedMs: number): number {
  return 9 + 33 * Math.exp(-Math.max(0, elapsedMs) / 110);
}

/**
 * Timing for dissolving the card's rounded-rect background / shadow / outline
 * into the target row's natural surface: starts at HALF of the flight time
 * (plus any layer delay) and finishes right as the flight settles.
 */
export function computeSurfaceFadeTiming(
  flightMs: number,
  flightDelayMs = 0,
): { delayMs: number; durationMs: number } {
  const half = flightMs * SURFACE_FADE_START_RATIO;
  return {
    delayMs: round2(flightDelayMs + half),
    durationMs: round2(flightMs - half),
  };
}

function resolveFlightEasing(win: Window | null): string {
  try {
    if (
      win &&
      "CSS" in win &&
      (win as any).CSS?.supports?.(
        "transition-timing-function",
        "linear(0, 0.5, 1.05, 1)",
      )
    ) {
      return FLOAT_SPRING_EASING;
    }
  } catch {
    // Fall through to cubic-bezier fallback.
  }
  return FLOAT_SPRING_FALLBACK_EASING;
}

type FinishOutcome = "land" | "cancel";

interface CardSurfaceStyle {
  backgroundColor: string;
  boxShadow: string;
  borderRadius: string;
}

interface FloatCardLayer {
  el: HTMLElement;
  layer: number;
  /** Tab id (item/library) or category id (category kind). */
  tabId: string;
  /** True ONLY for layer 0: `el` is the original sourceRow moved out. */
  isOriginalNode: boolean;
  savedCssText: string;
  savedDraggable: string | null;
  sourceParent: Node | null;
  sourceNextSibling: Node | null;
  proxy: HTMLElement | null;
  sourceRect: FloatRect;
  posX: number;
  posY: number;
  posScale: number;
  flightStarted: boolean;
  completed: boolean;
  /** For kind === "category": wrapper the original header belonged to. */
  categoryWrapper: HTMLElement | null;
  wasCategoryCollapsed: boolean;
  savedWrapperCssText: string;
}

interface TargetEntry {
  rect: { left: number; top: number };
  row: HTMLElement | null;
  surface?: CardSurfaceStyle;
}

interface FloatDragState {
  kind: FloatKind;
  cards: FloatCardLayer[];
  canvas: HTMLCanvasElement | null;
  grabX: number;
  grabY: number;
  pointerX: number;
  pointerY: number;
  sourceRect: FloatRect;
  dropTargetRect: FloatRect | null;
  /** Active insertion line captured at drop release (before DOM re-render). */
  releaseLineSnapshot: LineExitSnapshot | null;
  finishing: boolean;
  flightLaunched: boolean;
  finishedAll: boolean;
  timers: number[];
  loopTimer: number | null;
  lastTickMs: number;
  startedAtMs: number;
  targets: TargetEntry[];
  onMove: (e: Event) => void;
  onBubbleDragOver: (e: Event) => void;
  onCaptureDrop: (e: Event) => void;
  onRendered: (e: Event) => void;
}

function getState(doc: Document): FloatDragState | undefined {
  return (doc as any)[STATE_KEY] as FloatDragState | undefined;
}

/**
 * True for the ENTIRE lifetime of the floating card, including landing and
 * DOM handoff — post-drop renders use this to suppress row release animations.
 */
export function isFloatDragActive(doc: Document): boolean {
  return !!getState(doc);
}

function createXhtmlEl<K extends "div" | "canvas">(
  doc: Document,
  tag: K,
): HTMLElementTagNameMap[K] {
  return doc.createElementNS(XHTML_NS, tag) as HTMLElementTagNameMap[K];
}

function toFloatRect(r: DOMRect): FloatRect {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Clone used ONLY for the purely decorative deeper stack layers (1 and 2),
 * which never swap into the list. Copy layout/typography properties and keep
 * absolutely-positioned decorations out of flow.
 */
function buildDecorativeClone(
  doc: Document,
  sourceRow: HTMLElement,
  rect: FloatRect,
  layer: number,
): HTMLElement {
  const win = doc.defaultView;
  const card = sourceRow.cloneNode(true) as HTMLElement;
  card.removeAttribute("id");
  card.removeAttribute("draggable");
  card.removeAttribute(SOURCE_PROXY_ATTR);
  card
    .querySelectorAll("[id]")
    .forEach((el: Element) => el.removeAttribute("id"));

  card
    .querySelectorAll(".vertical-tabs-item-close")
    .forEach((el: Element) => el.remove());

  const propsToCopy = [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "line-height",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "gap",
    "color",
  ];
  copyComputedProps(win, sourceRow, card, propsToCopy);

  const pairs: Array<[string, readonly string[]]> = [
    [
      ".vertical-tabs-item-icon, .vertical-tabs-item-icon-fallback, .vertical-tabs-home-btn-icon",
      [
        "width",
        "height",
        "margin",
        "margin-left",
        "margin-right",
        "flex-shrink",
        "position",
      ],
    ],
    [
      ".vertical-tabs-item-content",
      [
        "margin",
        "margin-left",
        "margin-right",
        "padding",
        "gap",
        "width",
        "box-sizing",
      ],
    ],
    [
      ".vertical-tabs-item-title, .vertical-tabs-home-btn-title",
      [
        "font-family",
        "font-size",
        "font-weight",
        "font-style",
        "letter-spacing",
        "line-height",
        "margin",
        "padding",
        "width",
        "box-sizing",
      ],
    ],
  ];
  for (const [selector, props] of pairs) {
    copyComputedProps(
      win,
      sourceRow.querySelector(selector),
      card.querySelector(selector),
      props,
    );
  }

  // Remove cloned inline pin/height/opacity styles after computed props were
  // captured so preview states do not bleed into the decorative card.
  for (const el of Array.from(card.querySelectorAll("*"))) {
    const htmlEl = el as HTMLElement;
    htmlEl.style.removeProperty("height");
    htmlEl.style.removeProperty("min-height");
    htmlEl.style.removeProperty("transform");
    htmlEl.style.removeProperty("opacity");
  }

  card.classList.remove(
    "dragging",
    "vt-drag-lift",
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
    "vt-drop-preview-shift",
    "drop-before",
    "drop-after",
    "vt-drop-settle",
    "vt-multi-source-collapse",
    "vt-multi-release",
    "vt-sidebar-row-hover",
  );
  card.classList.add("vt-drag-float-card");
  card.style.boxSizing = "border-box";
  card.style.margin = "0";
  card.style.width = `${rect.width}px`;
  card.style.height = `${rect.height}px`;
  card.style.minHeight = "0px";
  card.style.zIndex = String(BASE_Z_INDEX - layer);
  return card;
}

function copyComputedProps(
  win: Window | null,
  from: Element | null,
  to: Element | null,
  props: readonly string[],
): void {
  if (!win || !from || !to || !win.getComputedStyle) return;
  const cs = win.getComputedStyle(from);
  if (!cs) return;
  const targetStyle = (to as HTMLElement).style;
  for (const prop of props) {
    const value = cs.getPropertyValue(prop);
    if (value) targetStyle.setProperty(prop, value);
  }
}

/** Category color for the floating header card's rounded-rect background. */
function computeCategoryCardBackground(
  doc: Document,
  wrapper: HTMLElement | null,
): string {
  if (wrapper) {
    const dark = isDarkMode(doc);
    const colorAttr = dark
      ? wrapper.dataset.vtColorDark
      : wrapper.dataset.vtColorLight;
    if (colorAttr) return colorAttr;
    const cs = doc.defaultView?.getComputedStyle(wrapper);
    const bg = cs?.backgroundColor || "";
    if (bg && bg !== "transparent" && !bg.endsWith(", 0)")) return bg;
  }
  return isDarkMode(doc) ? "#2f2f2f" : "#F2F2F2";
}

/**
 * Turn the original source row into the floating top card IN PLACE (DOM moved
 * to `document.documentElement`), leaving an exact collapsed-geometry proxy
 * behind for item drags so all baseline preview formulas stay untouched.
 * For category drags the source is the category HEADER; its wrapper stays in
 * the list (handled by categoryDragSource) and the header is colored with the
 * category's own color.
 */
function prepareOriginalRowCard(
  doc: Document,
  sourceRow: HTMLElement,
  kind: FloatKind,
  rect: FloatRect,
): {
  el: HTMLElement;
  savedCssText: string;
  savedDraggable: string | null;
  sourceParent: Node | null;
  sourceNextSibling: Node | null;
  proxy: HTMLElement | null;
  categoryWrapper: HTMLElement | null;
  wasCategoryCollapsed: boolean;
  savedWrapperCssText: string;
} {
  const win = doc.defaultView;
  const savedCssText = sourceRow.style.cssText;
  const savedDraggable = sourceRow.getAttribute("draggable");
  const sourceParent = sourceRow.parentNode;
  const sourceNextSibling = sourceRow.nextSibling;

  const categoryWrapper =
    kind === "category"
      ? (sourceRow.closest(".vertical-tabs-category") as HTMLElement | null)
      : null;
  const wasCategoryCollapsed =
    categoryWrapper?.classList.contains("collapsed") ?? false;
  const savedWrapperCssText = categoryWrapper?.style.cssText ?? "";

  let proxy: HTMLElement | null = null;
  if (kind === "item" && sourceParent) {
    proxy = createXhtmlEl(doc, "div");
    proxy.className = "vertical-tabs-item vt-drag-source-collapsed";
    proxy.setAttribute(SOURCE_PROXY_ATTR, "1");
    const tabId = sourceRow.dataset.tabId;
    if (tabId) proxy.dataset.tabId = tabId;
    sourceParent.insertBefore(proxy, sourceRow);
  }

  // Capture computed values BEFORE stripping sidebar context.
  const boxProps = [
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "gap",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "line-height",
    "color",
  ];
  const captured = new Map<string, string>();
  if (win?.getComputedStyle) {
    const cs = win.getComputedStyle(sourceRow);
    if (cs) {
      for (const p of boxProps) {
        const v = cs.getPropertyValue(p);
        if (v) captured.set(p, v);
      }
    }
  }

  // Category header children also live under #SIDEBAR_ID rules: capture the
  // live chevron rotation and svg box so they don't reset outside the sidebar.
  const chevron = sourceRow.querySelector<HTMLElement>(
    ".vertical-tabs-chevron",
  );
  const chevronSvg = sourceRow.querySelector(
    ".vertical-tabs-chevron svg",
  ) as HTMLElement | null;
  const chevronTransform = chevron
    ? (win?.getComputedStyle(chevron)?.transform ?? "")
    : "";
  const svgRect = chevronSvg ? chevronSvg.getBoundingClientRect() : null;
  const categoryBg =
    kind === "category"
      ? computeCategoryCardBackground(doc, categoryWrapper)
      : "";

  sourceRow.classList.remove(
    "dragging",
    "vt-drop-preview-shift",
    "drop-before",
    "drop-after",
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
    "vt-sidebar-row-hover",
  );
  sourceRow.style.removeProperty("--vt-drop-shift-y");
  sourceRow.style.removeProperty("--vt-ripple-delay");
  sourceRow.classList.add("vt-drag-float-card");
  if (kind === "category") sourceRow.classList.add("vt-drag-float-category");
  sourceRow.style.cssText = "";
  sourceRow.style.position = "fixed";
  sourceRow.style.left = "0px";
  sourceRow.style.top = "0px";
  sourceRow.style.margin = "0";
  sourceRow.style.boxSizing = "border-box";
  sourceRow.style.width = `${rect.width}px`;
  sourceRow.style.height = `${rect.height}px`;
  sourceRow.style.minHeight = "0px";
  sourceRow.style.transformOrigin = "0 0";
  sourceRow.style.zIndex = String(BASE_Z_INDEX);
  for (const [prop, value] of captured) {
    sourceRow.style.setProperty(prop, value);
  }
  if (kind === "category") {
    sourceRow.style.backgroundColor = categoryBg;
    sourceRow.style.backgroundImage = "none";
    if (chevron && chevronTransform && chevronTransform !== "none") {
      chevron.style.transform = chevronTransform;
    }
    if (chevronSvg && svgRect) {
      (chevronSvg as unknown as HTMLElement).style.width = `${svgRect.width}px`;
      (chevronSvg as unknown as HTMLElement).style.height =
        `${svgRect.height}px`;
    }
  }

  (doc.documentElement || doc.body)?.appendChild(sourceRow);

  return {
    el: sourceRow,
    savedCssText,
    savedDraggable,
    sourceParent,
    sourceNextSibling,
    proxy,
    categoryWrapper,
    wasCategoryCollapsed,
    savedWrapperCssText,
  };
}

/**
 * Screen position of the active insertion line's center, if a preview is up.
 */
export function findInsertionLineCenterY(
  doc: Document,
  kind: FloatKind,
): number | null {
  if (kind === "category") return null;
  if (kind === "library") {
    const indicators = doc.querySelectorAll<HTMLElement>(
      ".vertical-tabs-library-drop-indicator",
    );
    for (const el of indicators) {
      if (!el.isConnected || el.style.opacity === "0") continue;
      const r = el.getBoundingClientRect();
      if (r.height > 0 || r.width > 0) return r.top + r.height / 2;
    }
    return null;
  }

  const win = doc.defaultView;
  if (!win?.getComputedStyle) return null;

  const anchorRow = doc.querySelector<HTMLElement>(
    ".vertical-tabs-item.drop-before, .vertical-tabs-item.drop-after",
  );
  if (anchorRow) {
    const isBefore = anchorRow.classList.contains("drop-before");
    const cs = win.getComputedStyle(
      anchorRow,
      isBefore ? "::before" : "::after",
    );
    if (cs && cs.opacity !== "0") {
      const rowCs = win.getComputedStyle(anchorRow);
      const r = anchorRow.getBoundingClientRect();
      const h = parseFloat(cs.height) || 1;
      if (isBefore) {
        const topPx = parseFloat(cs.top);
        const bTop = parseFloat(rowCs?.borderTopWidth || "0") || 0;
        if (!Number.isNaN(topPx)) return r.top + bTop + topPx + h / 2;
      } else {
        const botPx = parseFloat(cs.bottom);
        const bBot = parseFloat(rowCs?.borderBottomWidth || "0") || 0;
        if (!Number.isNaN(botPx)) return r.bottom - bBot - botPx - h / 2;
      }
    }
  }

  const container = doc.querySelector<HTMLElement>(
    ".vertical-tabs-drop-zone.vt-drop-preview-empty, .vertical-tabs-drop-zone.vt-drop-preview-top-gap, .vertical-tabs-items.vt-drop-preview-top-gap",
  );
  if (container) {
    const cs = win.getComputedStyle(container, "::before");
    if (cs && cs.opacity !== "0") {
      const topPx = parseFloat(cs.top);
      const bTop =
        parseFloat(win.getComputedStyle(container)?.borderTopWidth || "0") || 0;
      if (!Number.isNaN(topPx)) {
        return container.getBoundingClientRect().top + bTop + topPx;
      }
    }
  }
  return null;
}

function suppressNativeDragImage(
  doc: Document,
  dataTransfer: DataTransfer | null,
): HTMLCanvasElement | null {
  if (!dataTransfer || typeof dataTransfer.setDragImage !== "function") {
    return null;
  }
  try {
    const canvas = createXhtmlEl(doc, "canvas");
    canvas.width = 1;
    canvas.height = 1;
    canvas.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;z-index:2147483645;";
    doc.documentElement?.appendChild(canvas);
    dataTransfer.setDragImage(canvas, 0, 0);
    return canvas;
  } catch {
    return null;
  }
}

function clearStateTimers(doc: Document, state: FloatDragState): void {
  const win = doc.defaultView;
  for (const t of state.timers) {
    win?.clearTimeout(t);
  }
  state.timers = [];
  if (state.loopTimer !== null) {
    win?.clearTimeout(state.loopTimer);
    state.loopTimer = null;
  }
}

function detachListeners(doc: Document, state: FloatDragState): void {
  doc.removeEventListener("drag", state.onMove, true);
  doc.removeEventListener("dragover", state.onMove, true);
  doc.removeEventListener("dragover", state.onBubbleDragOver, false);
  doc.removeEventListener("drop", state.onCaptureDrop, true);
  doc.removeEventListener("vertical-tabs:rendered", state.onRendered);
}

export function startFloatDrag(
  doc: Document,
  sourceRow: HTMLElement,
  event: DragEvent,
  kind: FloatKind,
  stackSourceRows: readonly HTMLElement[] = [],
): void {
  removeFloatDragImmediate(doc);

  const win = doc.defaultView;
  const canvas = suppressNativeDragImage(doc, event.dataTransfer);
  const mql = win?.matchMedia
    ? win.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  const reducedMotion = !!mql && mql.matches;

  const rect = sourceRow.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) {
    canvas?.remove();
    return;
  }
  const sourceRect: FloatRect = toFloatRect(rect);
  const cardTabId =
    kind === "category"
      ? sourceRow
          .closest(".vertical-tabs-category")
          ?.getAttribute("data-category-id") ||
        sourceRow
          .closest("[data-category-id]")
          ?.getAttribute("data-category-id") ||
        ""
      : sourceRow.dataset.tabId || "";

  const hasPointer = event.clientX !== 0 || event.clientY !== 0;
  const clientX = hasPointer ? event.clientX : rect.left + rect.width / 2;
  const clientY = hasPointer ? event.clientY : rect.top + rect.height / 2;
  const grabX = clamp(clientX - rect.left, 0, rect.width);
  const grabY = clamp(clientY - rect.top, 0, rect.height);

  const cards: FloatCardLayer[] = [];
  if (!reducedMotion) {
    // Layer 0 is ALWAYS the original row/header node itself.
    const topInfo = prepareOriginalRowCard(doc, sourceRow, kind, sourceRect);
    const topEl = topInfo.el;
    topEl.style.transition = `opacity ${FLOAT_ENTRANCE_FADE_MS}ms ease-out`;
    topEl.style.opacity = "0";
    topEl.style.transform = `translate3d(${round2(rect.left)}px, ${round2(rect.top)}px, 0) scale(1)`;
    void topEl.offsetWidth;
    topEl.style.opacity = "1";
    cards.push({
      el: topEl,
      layer: 0,
      tabId: cardTabId,
      isOriginalNode: true,
      savedCssText: topInfo.savedCssText,
      savedDraggable: topInfo.savedDraggable,
      sourceParent: topInfo.sourceParent,
      sourceNextSibling: topInfo.sourceNextSibling,
      proxy: topInfo.proxy,
      sourceRect,
      posX: rect.left,
      posY: rect.top,
      posScale: 1,
      flightStarted: false,
      completed: false,
      categoryWrapper: topInfo.categoryWrapper,
      wasCategoryCollapsed: topInfo.wasCategoryCollapsed,
      savedWrapperCssText: topInfo.savedWrapperCssText,
    });

    // Keep rows below motionless at the source's own slot on frame 1: reserve
    // the exact original one-row placeholder immediately (without waiting for
    // the first async dragover), instead of painting a collapsed 0px slot first.
    const originContainer = topInfo.sourceParent as HTMLElement | null;
    if (
      kind === "item" &&
      stackSourceRows.length === 0 &&
      !sourceRow.classList.contains("vt-selected") &&
      originContainer &&
      typeof originContainer.querySelectorAll === "function" &&
      topInfo.proxy
    ) {
      applyInitialSourceSlotPreview(
        doc,
        originContainer,
        topInfo.proxy,
        cardTabId,
      );
    }

    // Deeper decorative stack cards (up to 2) — purely visual, never swapped in.
    const maxLayers = computeStackCardCount(1 + stackSourceRows.length);
    const sources = [
      sourceRow,
      ...stackSourceRows.filter((r) => r && r !== sourceRow),
    ];
    for (let layer = 1; layer < maxLayers && layer < sources.length; layer++) {
      const src = sources[layer];
      const r = src.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const layerRect = toFloatRect(r);
      const card = buildDecorativeClone(doc, src, layerRect, layer);
      const stagger = layer * 24;
      card.style.transition = `opacity ${FLOAT_ENTRANCE_FADE_MS}ms ease-out ${stagger}ms`;
      card.style.opacity = "0";
      card.style.transform = `translate3d(${round2(r.left)}px, ${round2(r.top)}px, 0) scale(1)`;
      (doc.documentElement || doc.body)?.appendChild(card);
      void card.offsetWidth;
      card.style.opacity = "1";
      cards.push({
        el: card,
        layer,
        tabId: src.dataset.tabId || "",
        isOriginalNode: false,
        savedCssText: "",
        savedDraggable: null,
        sourceParent: src.parentNode,
        sourceNextSibling: src.nextSibling,
        proxy: null,
        sourceRect: layerRect,
        posX: r.left,
        posY: r.top,
        posScale: 1,
        flightStarted: false,
        completed: false,
        categoryWrapper: null,
        wasCategoryCollapsed: false,
        savedWrapperCssText: "",
      });
    }
  }

  doc.documentElement?.classList.add(FLOAT_CURSOR_CLASS);

  const nowMs = Date.now();
  const state: FloatDragState = {
    kind,
    cards,
    canvas,
    sourceRect,
    grabX,
    grabY,
    pointerX: clientX,
    pointerY: clientY,
    dropTargetRect: null,
    releaseLineSnapshot: null,
    finishing: false,
    flightLaunched: false,
    finishedAll: false,
    timers: [],
    loopTimer: null,
    lastTickMs: nowMs,
    startedAtMs: nowMs,
    targets: [],
    onMove: (ev: Event) => {
      const e = ev as DragEvent;
      if (state.finishing) return;
      try {
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      } catch {
        // Ignore protected-mode DataTransfer errors.
      }
      if (
        typeof e.clientX !== "number" ||
        typeof e.clientY !== "number" ||
        (e.clientX === 0 && e.clientY === 0)
      ) {
        return;
      }
      state.pointerX = e.clientX;
      state.pointerY = e.clientY;
    },
    onBubbleDragOver: (ev: Event) => {
      if (state.finishing) return;
      const e = ev as DragEvent;
      try {
        if (e.dataTransfer && e.defaultPrevented) {
          e.dataTransfer.dropEffect = "move";
        }
      } catch {
        // Ignore protected-mode DataTransfer errors.
      }
    },
    onCaptureDrop: () => {
      if (state.finishing) return;
      // Capture the intact insertion line NOW (capture phase, before target
      // drop handlers clear indicator classes and the list re-renders).
      captureFloatReleaseLineSnapshot(doc);
      if (kind === "category") {
        const ind = doc.querySelector<HTMLElement>(
          ".vertical-tabs-category-gap-indicator",
        );
        if (ind && ind.isConnected) {
          const r = ind.getBoundingClientRect();
          state.dropTargetRect = computeFloatLandingRect(
            r.top + r.height / 2,
            sourceRect.left,
            sourceRect.width,
            sourceRect.height,
          );
        }
        return;
      }
      const lineCenterY = findInsertionLineCenterY(doc, kind);
      if (lineCenterY !== null) {
        state.dropTargetRect = computeFloatLandingRect(
          lineCenterY,
          sourceRect.left,
          state.sourceRect.width,
          state.sourceRect.height,
        );
      }
    },
    onRendered: () => {
      // Implemented in finishFloatDrag (no-op while following).
    },
  };

  (doc as any)[STATE_KEY] = state;
  doc.addEventListener("drag", state.onMove, true);
  doc.addEventListener("dragover", state.onMove, true);
  doc.addEventListener("dragover", state.onBubbleDragOver, false);
  doc.addEventListener("drop", state.onCaptureDrop, true);

  if (cards.length && win) {
    const tick = () => {
      if (state.finishing || (doc as any)[STATE_KEY] !== state) return;
      const now = Date.now();
      const dt = clamp(now - state.lastTickMs, 1, 64);
      state.lastTickMs = now;

      const basePose = computeFloatCardPose(
        state.pointerX,
        state.pointerY,
        state.grabX,
        state.grabY,
      );
      const elapsedMs = now - state.startedAtMs;
      for (const c of state.cards) {
        if (!c.el.isConnected) continue;
        const target = computeStackedCardPose(basePose, c.layer);
        const tau = computeEntranceTau(elapsedMs) + c.layer * 9;
        const alpha = computeLerpAlpha(dt, tau);
        c.posX += (target.x - c.posX) * alpha;
        c.posY += (target.y - c.posY) * alpha;
        c.posScale += (target.scale - c.posScale) * alpha;
        c.el.style.transform = `translate3d(${round2(c.posX)}px, ${round2(c.posY)}px, 0) scale(${round3(c.posScale)})`;
      }
      state.loopTimer = win.setTimeout(tick, FOLLOW_TICK_MS) ?? null;
    };
    state.loopTimer = win.setTimeout(tick, 8) ?? null;
  }
}

/** Find the real in-sidebar row/header for an id (never a card or proxy). */
function findRealRowForTab(
  doc: Document,
  kind: FloatKind,
  tabId: string,
): HTMLElement | null {
  if (!tabId) return null;
  if (kind === "category") {
    const wrappers = doc.querySelectorAll<HTMLElement>(
      `#${SIDEBAR_ID_LITERAL} .vertical-tabs-category[data-category-id="${CSS.escape(tabId)}"]`,
    );
    for (const w of wrappers) {
      if (!w.isConnected || w.classList.contains("vt-drag-float-card"))
        continue;
      const h = w.querySelector(
        ":scope > .vertical-tabs-category-header",
      ) as HTMLElement | null;
      if (!h || h.classList.contains("vt-drag-float-card")) continue;
      const r = h.getBoundingClientRect();
      if (r.width >= 4 && r.height >= 4) return h;
    }
    return null;
  }
  const cls =
    kind === "library" ? "vertical-tabs-home-btn" : "vertical-tabs-item";
  const rows = doc.querySelectorAll<HTMLElement>(
    `.${cls}[data-tab-id="${CSS.escape(tabId)}"]`,
  );
  for (const row of rows) {
    if (!row.isConnected) continue;
    if (row.classList.contains("vt-drag-float-card")) continue;
    if (row.hasAttribute(SOURCE_PROXY_ATTR)) continue;
    // Must be inside the sidebar (not a stray detached clone elsewhere).
    if (
      kind === "item" &&
      !row.closest(".vertical-tabs-items, .vertical-tabs-drop-zone")
    )
      continue;
    const r = row.getBoundingClientRect();
    if (r.width >= 4 && r.height >= 4) return row;
  }
  return null;
}

/** Strip any inline animation/visibility leftovers so rect measurement is natural. */
function normalizeTargetRowForMeasurement(row: HTMLElement): void {
  row.classList.remove(
    "vt-drop-settle",
    "vt-multi-release",
    "vt-drop-preview-shift",
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
  );
  row.style.removeProperty("--vt-drop-shift-y");
  row.style.removeProperty("--vt-ripple-delay");
}

function unhideMarkedRows(doc: Document): void {
  const list = doc.querySelectorAll(`[${HIDDEN_ROW_ATTR}]`);
  for (let i = 0; i < list.length; i++) {
    const row = list[i] as HTMLElement | null;
    if (!row) continue;
    row.style.removeProperty("visibility");
    row.removeAttribute(HIDDEN_ROW_ATTR);
  }
}

function removeSourceProxy(c: FloatCardLayer): void {
  c.proxy?.remove();
  c.proxy = null;
}

/** Restore the source category wrapper's natural (pre-drag) geometry/styles. */
function normalizeSourceCategoryWrapper(
  wrapper: HTMLElement,
  c: FloatCardLayer,
): void {
  cancelCategoryCollapseAnimation(wrapper, { reset: true });
  wrapper.classList.remove(
    "vt-catdrag-source",
    "vt-height-animating",
    "vt-drop-preview-shift",
    "vt-category-preview",
    "drag-over",
  );
  wrapper.style.cssText = c.savedWrapperCssText;
  wrapper.style.removeProperty("--vt-drop-shift-y");
  wrapper.classList.toggle("collapsed", c.wasCategoryCollapsed);
  const items = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (items) {
    items.style.height = "";
    items.style.removeProperty("opacity");
  }
}

/** Clean a freshly rendered target wrapper so our header lands in natural state. */
function cleanFreshCategoryWrapperForLanding(wrapper: HTMLElement): void {
  wrapper.classList.remove(
    "vt-catdrag-source",
    "vt-height-animating",
    "vt-drop-preview-shift",
    "vt-category-preview",
  );
  wrapper.style.removeProperty("opacity");
  wrapper.style.removeProperty("height");
  wrapper.style.removeProperty("transition");
  wrapper.style.removeProperty("--vt-drop-shift-y");
}

function restoreCategoryHeaderChildren(el: HTMLElement): void {
  const chev = el.querySelector<HTMLElement>(".vertical-tabs-chevron");
  if (chev) chev.style.removeProperty("transform");
  const svg = el.querySelector<HTMLElement>(".vertical-tabs-chevron svg");
  if (svg) {
    svg.style.removeProperty("width");
    svg.style.removeProperty("height");
  }
}

/** Put `el` as the wrapper's first child (replacing any fresh header). */
function insertHeaderAtWrapperStart(
  wrapper: HTMLElement,
  el: HTMLElement,
  preferredTarget: HTMLElement | null,
): void {
  const existing =
    preferredTarget &&
    preferredTarget !== el &&
    preferredTarget.parentNode === wrapper
      ? preferredTarget
      : (wrapper.querySelector(
          ":scope > .vertical-tabs-category-header",
        ) as HTMLElement | null);
  if (existing && existing !== el) {
    wrapper.replaceChild(el, existing);
  } else {
    wrapper.insertBefore(el, wrapper.firstChild);
  }
}

function measureCardSurface(
  win: Window | null,
  row: HTMLElement | null,
): CardSurfaceStyle | undefined {
  if (!win?.getComputedStyle || !row) return undefined;
  const cs = win.getComputedStyle(row);
  if (!cs) return undefined;
  return {
    backgroundColor: cs.backgroundColor || "rgba(0, 0, 0, 0)",
    boxShadow:
      cs.boxShadow && cs.boxShadow !== "none"
        ? cs.boxShadow
        : "0 0 0 rgba(0, 0, 0, 0)",
    borderRadius: cs.borderRadius || "6px",
  };
}

function restoreElNaturalInlineStyle(
  c: FloatCardLayer,
  el: HTMLElement,
  isCategory: boolean,
): void {
  el.classList.remove("vt-drag-float-card", "vt-drag-float-category");
  el.style.cssText = c.savedCssText;
  if (c.savedDraggable !== null) {
    el.setAttribute("draggable", c.savedDraggable);
  } else {
    el.removeAttribute("draggable");
  }
  if (isCategory) restoreCategoryHeaderChildren(el);
  el.className = el.className
    .split(/\s+/)
    .filter(
      (cls) =>
        cls &&
        cls !== "vt-drag-float-card" &&
        cls !== "vt-drag-float-category" &&
        cls !== "dragging" &&
        cls !== "vt-drag-source-collapsed" &&
        cls !== "vt-library-source-collapsed" &&
        cls !== "vt-drop-preview-shift" &&
        cls !== "drop-before" &&
        cls !== "drop-after",
    )
    .join(" ");
}

/**
 * Put the ORIGINAL row/header node back into the exact target DOM slot with
 * natural styles, then FLIP-correct any tiny pixel remainder from its visual
 * rect. Text stays 100% on this single element — zero crossfade.
 */
function placeOriginalRowBack(
  doc: Document,
  c: FloatCardLayer,
  targetRow: HTMLElement | null,
  kind: FloatKind,
): void {
  const el = c.el;
  if (!el.isConnected) {
    removeSourceProxy(c);
    return;
  }

  const visualRect = el.getBoundingClientRect();
  restoreElNaturalInlineStyle(c, el, kind === "category");

  // Insert into the exact DOM position (synchronously, before next paint).
  let placed = false;
  if (kind === "category") {
    let wrapper: HTMLElement | null = null;
    if (
      targetRow &&
      targetRow.isConnected &&
      (targetRow.parentNode as Element | null)?.classList.contains(
        "vertical-tabs-category",
      )
    ) {
      wrapper = targetRow.parentNode as HTMLElement;
    }
    if (!wrapper) {
      const found = doc.querySelector(
        `#${SIDEBAR_ID_LITERAL} .vertical-tabs-category[data-category-id="${CSS.escape(c.tabId)}"]`,
      );
      wrapper = (found as HTMLElement | null) || c.categoryWrapper;
    }
    if (wrapper && wrapper.isConnected) {
      if (wrapper === c.categoryWrapper) {
        normalizeSourceCategoryWrapper(wrapper, c);
      } else {
        cleanFreshCategoryWrapperForLanding(wrapper);
      }
      insertHeaderAtWrapperStart(wrapper, el, targetRow);
      placed = true;
    }
  } else if (targetRow && targetRow.isConnected && targetRow.parentNode) {
    targetRow.parentNode.replaceChild(el, targetRow);
    placed = true;
  } else if (c.proxy && c.proxy.isConnected && c.proxy.parentNode) {
    c.proxy.parentNode.insertBefore(el, c.proxy);
    placed = true;
  } else if (c.sourceParent && (c.sourceParent as Element).isConnected) {
    const parentEl = c.sourceParent as Element;
    const anchor =
      c.sourceNextSibling && c.sourceNextSibling.parentNode === parentEl
        ? c.sourceNextSibling
        : null;
    parentEl.insertBefore(el, anchor);
    placed = true;
  }
  removeSourceProxy(c);

  if (!placed) {
    el.remove();
    return;
  }
  if (kind === "item") {
    // Original node carries its close button's old --vt-close-bg / dataset:
    // re-sync from the wrapper this row now lives in (default when uncolored).
    syncItemCloseButtonColor(el, isDarkMode(doc));
  }

  // Measure natural layout rect and FLIP from the card's last visual rect.
  const naturalRect = el.getBoundingClientRect();
  const { dx, dy } = computeFlipDelta(visualRect, naturalRect);
  const win = doc.defaultView;
  if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) {
    el.style.transition = "none";
    el.style.transformOrigin = "0 0";
    el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    void el.offsetHeight;
    el.style.transition = "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)";
    el.style.transform = "none";
    win?.setTimeout(() => {
      if (!el.isConnected) return;
      el.style.removeProperty("transition");
      el.style.removeProperty("transform");
      el.style.removeProperty("transform-origin");
    }, 240);
  } else {
    el.style.removeProperty("transform-origin");
  }
}

/**
 * On cancel / invalid drop, turn the collapsed source proxy into an invisible
 * spacer that smoothly grows its height back to the original row's height,
 * reserving the exact landing space before the returning card arrives.
 * Natural margins are applied up front so the proxy's border-box top equals
 * the restored row's final border-box top (zero end-of-flight pop).
 */
function startExpandProxyForReturn(
  doc: Document,
  c: FloatCardLayer,
  flightMs: number,
): void {
  const proxy = c.proxy;
  if (!proxy || !proxy.isConnected) return;
  const win = doc.defaultView;

  let mTop = 4;
  let mBottom = 4;
  let mLeft: string | null = null;
  let mRight: string | null = null;
  const parentEl = proxy.parentElement;
  if (parentEl) {
    const sib = Array.from(parentEl.children).find(
      (el) =>
        el !== proxy &&
        (el as HTMLElement).classList?.contains("vertical-tabs-item") &&
        !(el as HTMLElement).classList.contains("vt-drag-source-collapsed") &&
        !(el as HTMLElement).hasAttribute(SOURCE_PROXY_ATTR),
    ) as HTMLElement | undefined;
    const cs = sib && win ? win.getComputedStyle(sib) : null;
    if (cs) {
      const t = parseFloat(cs.marginTop);
      const b = parseFloat(cs.marginBottom);
      if (Number.isFinite(t)) mTop = t;
      if (Number.isFinite(b)) mBottom = b;
      mLeft = cs.marginLeft || null;
      mRight = cs.marginRight || null;
    }
  }

  const startH = proxy.getBoundingClientRect().height;
  const targetH = computeReturnSlotTargetHeight(c.sourceRect.height);

  proxy.classList.remove("vt-drag-source-collapsed", "vt-drop-preview-shift");
  proxy.classList.add(RETURN_SLOT_CLASS);
  proxy.style.removeProperty("--vt-drop-shift-y");
  proxy.style.removeProperty("--vt-ripple-delay");
  proxy.style.setProperty("box-sizing", "border-box", "important");
  proxy.style.setProperty("min-height", "0px", "important");
  proxy.style.setProperty("padding-top", "0px", "important");
  proxy.style.setProperty("padding-bottom", "0px", "important");
  proxy.style.setProperty("margin-top", `${mTop}px`, "important");
  proxy.style.setProperty("margin-bottom", `${mBottom}px`, "important");
  if (mLeft !== null)
    proxy.style.setProperty("margin-left", mLeft, "important");
  if (mRight !== null)
    proxy.style.setProperty("margin-right", mRight, "important");
  proxy.style.transition = "none";
  proxy.style.height = `${startH}px`;
  void proxy.offsetHeight;
  proxy.style.transition = `height ${flightMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
  proxy.style.height = `${targetH}px`;
}

/** Capture the visible insertion line before release cleanup removes it. */
export function captureFloatReleaseLineSnapshot(doc: Document): void {
  const state = getState(doc);
  if (!state || state.finishing || state.releaseLineSnapshot) return;
  if (state.kind === "item") {
    state.releaseLineSnapshot = snapshotItemIndicatorLine(doc);
  } else if (state.kind === "category") {
    state.releaseLineSnapshot = snapshotCategoryIndicatorLine(doc);
  }
}

export function finishFloatDrag(
  doc: Document,
  outcome: FinishOutcome,
  onComplete?: () => void,
): void {
  const state = getState(doc);
  if (state?.finishing) return;
  if (!state) {
    onComplete?.();
    return;
  }
  // Contract the release-time placeholder divider line toward its center.
  // Spawned on documentElement so list re-renders cannot cut it off.
  if (state.kind === "item" || state.kind === "category") {
    const snap =
      state.releaseLineSnapshot ??
      (state.kind === "category"
        ? snapshotCategoryIndicatorLine(doc)
        : snapshotItemIndicatorLine(doc));
    playLineCollapseExit(doc, snap);
  }
  state.finishing = true;

  detachListeners(doc, state);
  if (state.loopTimer !== null) {
    doc.defaultView?.clearTimeout(state.loopTimer);
    state.loopTimer = null;
  }
  state.canvas?.remove();
  doc.documentElement?.classList.remove(FLOAT_CURSOR_CLASS);

  const win = doc.defaultView;
  const springEasing = resolveFlightEasing(win);
  const flightMs = FLOAT_FLIGHT_MS;

  // On CANCEL restore source category wrapper to natural geometry right away
  // so the return target is natural. On LAND keep it collapsed until the fresh
  // reorder render replaces the DOM (no pop-open underneath the drop gap).
  if (state.kind === "category" && outcome === "cancel") {
    for (const c of state.cards) {
      if (c.isOriginalNode && c.categoryWrapper?.isConnected) {
        normalizeSourceCategoryWrapper(c.categoryWrapper, c);
      }
    }
  }
  // Invalid-drop return: open an exact-height placeholder at the original
  // slot DURING the flight so the row flies into a space already opening up.
  if (state.kind === "item" && outcome === "cancel") {
    for (const c of state.cards) {
      if (c.isOriginalNode) startExpandProxyForReturn(doc, c, flightMs);
    }
  }

  // Keep STATE_KEY set (so isFloatDragActive stays true and suppresses cascade
  // animations on every render until the handoff is fully complete).
  const cleanupAll = () => {
    if (state.finishedAll) return;
    state.finishedAll = true;
    doc.removeEventListener("vertical-tabs:rendered", onRenderedDuringFlight);
    unhideMarkedRows(doc);
    for (const c of state.cards) {
      c.proxy?.remove();
      if (
        c.el.isConnected &&
        (!c.isOriginalNode || !isInSidebar(doc, c.el, state.kind))
      ) {
        // For original nodes that failed placement, never leave them floating.
        if (c.isOriginalNode && placeOriginalFallback(c)) {
          continue;
        }
      }
      if (c.isOriginalNode && isInSidebar(doc, c.el, state.kind)) {
        removeSourceProxy(c);
      } else {
        c.el.remove();
      }
    }
    if ((doc as any)[STATE_KEY] === state) {
      delete (doc as any)[STATE_KEY];
    }
    if (onComplete) {
      try {
        onComplete();
      } catch {
        // Ignore callback errors; cleanup is already done.
      }
    }
  };

  function isInSidebar(d: Document, el: HTMLElement, kind: FloatKind): boolean {
    return (
      !!el.closest(`#${SIDEBAR_ID_LITERAL}`) ||
      (kind === "library" && !!el.closest(".vertical-tabs-library-tabs"))
    );
  }

  function placeOriginalFallback(c: FloatCardLayer): boolean {
    const el = c.el;
    if (state?.kind === "category") {
      const wrapper =
        c.categoryWrapper && c.categoryWrapper.isConnected
          ? c.categoryWrapper
          : null;
      if (wrapper) {
        normalizeSourceCategoryWrapper(wrapper, c);
        restoreElNaturalInlineStyle(c, el, true);
        insertHeaderAtWrapperStart(wrapper, el, null);
        removeSourceProxy(c);
        return true;
      }
      return false;
    }
    if (c.sourceParent && (c.sourceParent as Element).isConnected) {
      restoreElNaturalInlineStyle(c, el, false);
      el.style.removeProperty("transform");
      const parentEl = c.sourceParent as Element;
      const anchor =
        c.sourceNextSibling && c.sourceNextSibling.parentNode === parentEl
          ? c.sourceNextSibling
          : null;
      parentEl.insertBefore(el, anchor);
      removeSourceProxy(c);
      if (state?.kind === "item") {
        syncItemCloseButtonColor(el, isDarkMode(doc));
      }
      return true;
    }
    return false;
  }

  const liveCards = state.cards.filter((c) => c.el.isConnected);
  if (!liveCards.length) {
    cleanupAll();
    return;
  }

  for (const c of liveCards) {
    c.el.style.pointerEvents = "none";
    if (c.el.style.opacity !== "1") {
      c.el.style.transition = "opacity 80ms ease-out";
      c.el.style.opacity = "1";
    }
  }

  const hiddenRows = new Set<HTMLElement>();

  const computeTargetFor = (c: FloatCardLayer): TargetEntry => {
    // Cancel flight tracks the expanding source proxy while it is alive.
    if (outcome === "cancel" && c.proxy && c.proxy.isConnected) {
      const pr = c.proxy.getBoundingClientRect();
      return {
        rect: { left: pr.left, top: pr.top },
        row: null,
        surface: {
          backgroundColor: "rgba(0, 0, 0, 0)",
          boxShadow: "0 0 0 rgba(0, 0, 0, 0)",
          borderRadius: "6px",
        },
      };
    }
    const realRow = findRealRowForTab(doc, state.kind, c.tabId);
    if (realRow) {
      normalizeTargetRowForMeasurement(realRow);
      const r = realRow.getBoundingClientRect();
      return {
        rect: { left: r.left, top: r.top },
        row: realRow,
        surface: measureCardSurface(win, realRow),
      };
    }
    if (outcome === "land" && state.dropTargetRect) {
      const base = state.dropTargetRect;
      return { rect: { left: base.left, top: base.top }, row: null };
    }
    // Cancel for category: header's natural slot is at the wrapper's top-left.
    if (state.kind === "category" && c.categoryWrapper?.isConnected) {
      normalizeSourceCategoryWrapper(c.categoryWrapper, c);
      const wr = c.categoryWrapper.getBoundingClientRect();
      return {
        rect: { left: wr.left, top: wr.top },
        row: null,
        surface: {
          backgroundColor: "rgba(0, 0, 0, 0)",
          boxShadow: "0 0 0 rgba(0, 0, 0, 0)",
          borderRadius: "6px",
        },
      };
    }
    // Cancel fallback: fly back to the original source slot (proxy position).
    if (c.proxy && c.proxy.isConnected) {
      const pr = c.proxy.getBoundingClientRect();
      return {
        rect: { left: c.sourceRect.left, top: pr.top || c.sourceRect.top },
        row: null,
      };
    }
    return {
      rect: { left: c.sourceRect.left, top: c.sourceRect.top },
      row: null,
    };
  };

  const refreshTargets = () => {
    if (state.finishedAll) return;
    // Clean stale hidden-row references; re-hide freshly rendered target rows.
    for (const row of hiddenRows) {
      if (!row.isConnected) hiddenRows.delete(row);
    }
    const nextTargets = liveCards.map((c) => {
      const prev = state.targets[c.layer];
      const t = computeTargetFor(c);
      // For land, prefer a freshly found real row's current position.
      if (prev && !t.row && prev.row && prev.row.isConnected) return prev;
      return t;
    });
    state.targets = nextTargets;

    // Hide real target rows during flight so nothing overlaps the card.
    for (const t of nextTargets) {
      if (t.row && t.row.isConnected) {
        t.row.style.visibility = "hidden";
        t.row.setAttribute(HIDDEN_ROW_ATTR, "1");
        hiddenRows.add(t.row);
      }
    }

    // If flight already started, retarget the transform ONLY (never overwrite
    // the running delayed background/shadow/outline/opacity transitions).
    for (let i = 0; i < liveCards.length; i++) {
      const c = liveCards[i];
      if (!c.flightStarted || c.completed || !c.el.isConnected) continue;
      const target = nextTargets[i].rect;
      c.el.style.transform = `translate3d(${round2(target.left)}px, ${round2(target.top)}px, 0) scale(1)`;
    }
  };

  const finishLayer = (c: FloatCardLayer) => {
    if (c.completed) return;
    c.completed = true;
    if (!c.el.isConnected) {
      c.el.remove();
      return;
    }

    if (c.isOriginalNode) {
      // Atomic handoff of the SAME node: text never switches or crossfades.
      const preferProxy = outcome === "cancel" && c.proxy?.isConnected;
      const latestTarget = preferProxy
        ? null
        : findRealRowForTab(doc, state.kind, c.tabId);
      const finalRow =
        latestTarget ||
        (!preferProxy &&
        state.targets[c.layer]?.row &&
        state.targets[c.layer].row!.isConnected
          ? state.targets[c.layer].row
          : null);
      placeOriginalRowBack(doc, c, finalRow, state.kind);
      if (state.cards.every((card) => card.completed)) {
        cleanupAll();
      }
      return;
    }

    // Decorative stack layer: its opacity already faded to 0 in the second
    // half of the flight — reveal its real row and remove the clone cleanly.
    const targetRow = findRealRowForTab(doc, state.kind, c.tabId);
    if (targetRow && targetRow.hasAttribute(HIDDEN_ROW_ATTR)) {
      targetRow.style.removeProperty("visibility");
      targetRow.removeAttribute(HIDDEN_ROW_ATTR);
      hiddenRows.delete(targetRow);
    }
    c.el.remove();
    if (state.cards.every((card) => card.completed)) cleanupAll();
  };

  const launchFlight = () => {
    if (state.flightLaunched || state.finishedAll) return;
    state.flightLaunched = true;
    doc.removeEventListener("vertical-tabs:rendered", onRenderedDuringFlight);
    doc.addEventListener("vertical-tabs:rendered", onRenderedDuringFlight);

    refreshTargets();

    for (const c of liveCards) {
      if (!c.el.isConnected) continue;
      const motion = computeLayerMotion(c.layer);
      const card = c.el;
      const fade = computeSurfaceFadeTiming(flightMs, motion.flightDelayMs);
      card.style.pointerEvents = "none";
      void card.offsetWidth;

      // Commit current surface styles BEFORE installing transition + targets.
      card.style.transition = "none";
      card.style.opacity = "1";
      void card.offsetHeight;

      const transitions = [
        `transform ${flightMs}ms ${springEasing} ${motion.flightDelayMs}ms`,
        `background-color ${fade.durationMs}ms ease-out ${fade.delayMs}ms`,
        `box-shadow ${fade.durationMs}ms ease-out ${fade.delayMs}ms`,
        `outline-color ${fade.durationMs}ms ease-out ${fade.delayMs}ms`,
        `border-radius ${fade.durationMs}ms ease-out ${fade.delayMs}ms`,
      ];
      if (!c.isOriginalNode) {
        // Decorative clones fade opacity away across the second half as well.
        transitions.push(
          `opacity ${fade.durationMs}ms ease-out ${fade.delayMs}ms`,
        );
      }
      card.style.transition = transitions.join(", ");

      const target = state.targets[c.layer]?.rect || c.sourceRect;
      const surface = state.targets[c.layer]?.surface || {
        backgroundColor: "rgba(0, 0, 0, 0)",
        boxShadow: "0 0 0 rgba(0, 0, 0, 0)",
        borderRadius: "6px",
      };
      card.style.transform = `translate3d(${round2(target.left)}px, ${round2(target.top)}px, 0) scale(1)`;
      // Rounded-rect card surface + shadow dissolve starting at half time:
      card.style.backgroundColor = surface.backgroundColor;
      card.style.boxShadow = surface.boxShadow;
      card.style.outlineColor = "rgba(0, 0, 0, 0)";
      card.style.borderRadius = surface.borderRadius;
      if (!c.isOriginalNode) card.style.opacity = "0";
      c.flightStarted = true;

      // One correction once category-preview containers settle so a returning
      // card still lands exactly on its proxy's border-box top.
      if (
        outcome === "cancel" &&
        state.kind === "item" &&
        c.proxy?.isConnected
      ) {
        const corrTimer = win?.setTimeout(() => {
          if (c.completed || !c.el.isConnected || !c.proxy?.isConnected) return;
          const pr = c.proxy.getBoundingClientRect();
          state.targets[c.layer] = {
            ...(state.targets[c.layer] || { row: null }),
            rect: { left: pr.left, top: pr.top },
            row: null,
          };
          c.el.style.transform = `translate3d(${round2(pr.left)}px, ${round2(pr.top)}px, 0) scale(1)`;
        }, motion.flightDelayMs + 90);
        if (corrTimer !== undefined) state.timers.push(corrTimer);
      }

      const phase2Timer = win?.setTimeout(
        () => {
          finishLayer(c);
        },
        flightMs + motion.flightDelayMs + FLIGHT_SETTLE_PAD_MS,
      );
      if (phase2Timer !== undefined) state.timers.push(phase2Timer);
    }

    const safetyTimer = win?.setTimeout(cleanupAll, HANDOFF_SAFETY_MS);
    if (safetyTimer !== undefined) state.timers.push(safetyTimer);
  };

  function onRenderedDuringFlight() {
    // A fresh render replaced sidebar DOM — re-resolve target rects and keep
    // fresh target rows hidden so nothing flashes underneath the flying card.
    refreshTargets();
  }

  // Listen for the first post-drop render so we launch onto settled positions.
  doc.addEventListener("vertical-tabs:rendered", onRenderedDuringFlight);
  const fallbackLaunch = win?.setTimeout(
    launchFlight,
    FLIGHT_MAX_WAIT_FOR_RENDER_MS,
  );
  if (fallbackLaunch !== undefined) state.timers.push(fallbackLaunch);

  // For library drops (or immediate cancel without a pending render), start as
  // soon as possible once current positions are natural.
  if (state.kind === "library" || outcome === "cancel") {
    const earlyTimer = win?.setTimeout(launchFlight, 16);
    if (earlyTimer !== undefined) state.timers.push(earlyTimer);
  }
}

/** Immediate teardown (init / destroy / plugin disable). */
export function removeFloatDragImmediate(doc: Document): void {
  const state = getState(doc);
  clearLineCollapseExits(doc);
  doc.documentElement?.classList.remove(FLOAT_CURSOR_CLASS);
  unhideMarkedRows(doc);
  if (state) {
    state.finishing = true;
    detachListeners(doc, state);
    clearStateTimers(doc, state);
    state.canvas?.remove();
    for (const c of state.cards) {
      // Original nodes must be restored to natural styles before removing
      // overlays; if their proxy/parent still exists, put them back safely.
      if (c.isOriginalNode && c.el.isConnected && !isRowInSidebar(c.el)) {
        if (state.kind === "category" && c.categoryWrapper?.isConnected) {
          normalizeSourceCategoryWrapper(c.categoryWrapper, c);
          restoreElNaturalInlineStyle(c, c.el, true);
          insertHeaderAtWrapperStart(c.categoryWrapper, c.el, null);
          removeSourceProxy(c);
        } else if (c.proxy && c.proxy.isConnected && c.proxy.parentNode) {
          restoreElNaturalInlineStyle(c, c.el, false);
          c.proxy.parentNode.replaceChild(c.el, c.proxy);
          c.proxy = null;
        } else if (c.sourceParent && (c.sourceParent as Element).isConnected) {
          restoreElNaturalInlineStyle(c, c.el, false);
          const parentEl = c.sourceParent as Element;
          const anchor =
            c.sourceNextSibling && c.sourceNextSibling.parentNode === parentEl
              ? c.sourceNextSibling
              : null;
          parentEl.insertBefore(c.el, anchor);
          c.proxy?.remove();
        } else {
          c.el.remove();
        }
      } else {
        c.el.remove();
      }
      c.proxy?.remove();
    }
    delete (doc as any)[STATE_KEY];
  }
  doc
    .querySelectorAll("[data-vt-source-proxy]")
    .forEach((el: Element) => el.remove());
  // Remove leftover decorative clones (never strip a live sidebar row).
  doc.querySelectorAll(".vt-drag-float-card").forEach((el: Element) => {
    if (!isRowInSidebar(el as HTMLElement)) el.remove();
  });
}

function isRowInSidebar(el: HTMLElement): boolean {
  return !!el.closest(
    "#better-vertical-tabs-vertical-tabs-sidebar, .vertical-tabs-library-tabs",
  );
}
