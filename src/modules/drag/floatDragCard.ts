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
 * - Flight starts synchronously in `finishFloatDrag` and moves (x, y) to the
 *   target via a deterministic cubic ease-out curve in rAF. Live target-rect
 *   retargets only rebase the curve's origin (never jump current position).
 * - Once near the destination (past fadeStartRatio of flight time) ONLY the card
 *   surface (background-color alpha, box-shadow color alpha, outline-color alpha)
 *   fades out via ease-out, reaching surface alpha 0 on the exact frame it
 *   arrives — handoff happens atomically inside that same rAF callback.
 *   Card opacity and inner text/icons stay at opacity 1 the entire time (both
 *   entrance and release); only shadow color alpha changes, never geometry.
 *   FLIP runs only when residual error exceeds 2px.
 */

import { isDarkMode } from "../render/colorUtils";
import { isLayeredShadowEnabled } from "../render/shadowPref";
import {
  setCategoryHandoffRenderHold,
  takeDeferredRender,
} from "../render/dragRenderGate";
import {
  cancelCategoryCollapseAnimation,
  toggleCategoryCollapseAnimated,
} from "../render/categoryCollapse";
import { syncItemCloseButtonColor } from "../render/categoryTheme";
import { applyInitialSourceSlotPreview } from "./dropPreview";
import { takeMultiCancelTargets } from "./itemDragState";
import {
  CATEGORY_ITEMS_FOLD_MS,
  noteExpandedCategoryDragFlow,
} from "./categoryDragSource";
import {
  clearCategoryGapPreview,
  getCategoryGapInsertBefore,
  getCategoryGapLandingRect,
} from "./categoryGapPreview";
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

/** 1:1 unscaled card so text never blurs and landing scale equals drag scale. */
export const FLOAT_CARD_SCALE = 1;
/** Final pull-aside target (converged progressively from 0 at drag start). */
export const FLOAT_PULL_ASIDE_PX = 12;
/** Final lift target (negative = upward; converged progressively from 0). */
export const FLOAT_LIFT_Y_PX = -8;
/** Entrance ease-out fade for white rounded surface + shadow together (ms). */
export const FLOAT_ENTRANCE_EASE_OUT_MS = 100;
/** Post-entrance ease-out ramp for the (12, -8) pull/lift offsets (ms). */
export const FLOAT_OFFSET_EASE_OUT_MS = 140;
/** At most three stacked cards (1 grabbed on top + up to 2 underneath). */
export const MAX_STACK_CARDS = 3;
/** Tight offsets per deeper layer so stacked cards just peek out underneath. */
export const STACK_OFFSET_X_PX = 3;
export const STACK_OFFSET_Y_PX = 5;
/** Origin-to-stack gather time for deeper cards on drag start (ms). */
const STACK_GATHER_MS = 220;
/** Release flight position ease-out duration (ms). */
export const FLOAT_FLIGHT_EASE_OUT_MS = 280;
/** Duration of the drag-start items skirt fold-up for expanded categories. */
const CATEGORY_SKIRT_COLLAPSE_MS = CATEGORY_ITEMS_FOLD_MS;
/** Flight progress fraction where ease-out fade-out starts ("near home"). */
export const FLOAT_FLIGHT_FADE_START_RATIO = 0.55;
/** Residual delta (px) above which handoff runs a fallback FLIP correction. */
export const HANDOFF_FLIP_TOLERANCE_PX = 2;
/** Proxy class for the collapsed source slot (shares the collapsed CSS rule). */
export const SOURCE_PROXY_ATTR = "data-vt-source-proxy";
/** Invisible spacer class for the fixed-height cancel return placeholder. */
export const RETURN_SLOT_CLASS = "vt-drag-return-slot";
export const HIDDEN_ROW_ATTR = "data-vt-card-hidden";
const HANDOFF_SAFETY_MS = 1600;
/** Global cursor marker on <html>: requests the grab-hand cursor everywhere. */
export const FLOAT_CURSOR_CLASS = "vt-drag-cursor";
/** One-shot callbacks waiting for the active flight/handoff to finish. */
const AFTER_FLOAT_DRAG_KEY = "__vtAfterFloatDragCallbacks";
/** Sibling bottom reservation used by scroll-free library drop previews. */
const LIBRARY_DROP_SPACER_CLASS = "vt-library-drop-spacer";
/** Overflow override applied to the library list in scroll-free preview mode. */
const LIBRARY_SCROLL_FREE_CLASS = "vt-library-scroll-free";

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

export function round2(n: number): number {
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

/**
 * 1:1 pointer-anchored pose with explicit (possibly progressive) pull/lift
 * offsets and transform-origin 0 0. Pointer never low-pass filtered.
 */
export function computeFloatCardPose(
  pointerX: number,
  pointerY: number,
  grabX: number,
  grabY: number,
  scale: number = FLOAT_CARD_SCALE,
  pullX: number = FLOAT_PULL_ASIDE_PX,
  liftY: number = FLOAT_LIFT_Y_PX,
): FloatCardPose {
  const x = pointerX - grabX * scale + pullX;
  const y = pointerY - grabY * scale + liftY;
  return {
    x,
    y,
    scale,
    transform: `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${round3(scale)})`,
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
    transform: `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${round3(basePose.scale)})`,
  };
}

/** Target border-box height for the returning tab's static slot. */
export function computeReturnSlotTargetHeight(sourceHeight: number): number {
  return round2(Math.max(0, sourceHeight));
}

/** Cubic ease-out curve: fast start, gentle asymptotic arrival (no overshoot). */
export function easeOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return 1 - (1 - u) * (1 - u) * (1 - u);
}

export interface CardSurfacePaint {
  backgroundColor: string;
  boxShadow: string;
  outlineColor: string;
}

/**
 * Multiply ONLY a CSS color's alpha channel by factor in [0, 1] (rgb/hex values
 * are untouched). Handles rgb()/rgba()/hex/transparent and falls back to
 * color-mix for modern color spaces so lengths/shadow geometry never change.
 */
export function scaleCssColorAlpha(color: string, factor: number): string {
  const k = clamp(factor, 0, 1);
  const c = (color || "").trim();
  if (k >= 1) return c;
  if (!c || c.toLowerCase() === "transparent") return "rgba(0, 0, 0, 0)";
  const rgbMatch = c.match(/^rgba?\(\s*([^)]+)\)$/i);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(",").map((p) => p.trim());
    if (parts.length >= 3) {
      const baseA = parts.length >= 4 ? parseFloat(parts[3]) : 1;
      const a = round3((Number.isFinite(baseA) ? baseA : 1) * k);
      return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${a})`;
    }
  }
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    const ex = (s: string) => s + s;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(ex(hex[0]), 16);
      const g = parseInt(ex(hex[1]), 16);
      const b = parseInt(ex(hex[2]), 16);
      const a = hex.length === 4 ? parseInt(ex(hex[3]), 16) / 255 : 1;
      return `rgba(${r}, ${g}, ${b}, ${round3(a * k)})`;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return `rgba(${r}, ${g}, ${b}, ${round3(a * k)})`;
    }
  }
  return `color-mix(in srgb, ${c} ${Math.round(k * 1000) / 10}%, transparent)`;
}

/**
 * Scale alpha of each color inside a CSS box-shadow list while keeping x/y/blur/
 * spread lengths (and inset keyword) byte-identical — shadow appearance fades
 * without ever shifting or growing the rounded rectangle.
 */
export function scaleBoxShadowAlpha(boxShadow: string, factor: number): string {
  const k = clamp(factor, 0, 1);
  const bs = (boxShadow || "").trim();
  if (k >= 1) return bs || "none";
  if (!bs || bs === "none") return "none";
  const layers: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of bs) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      layers.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) layers.push(cur.trim());
  const colorRe = /(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}\b)/i;
  return layers
    .map((layer) => layer.replace(colorRe, (m) => scaleCssColorAlpha(m, k)))
    .join(", ");
}

function parseCssColorRgba(
  color: string,
): [number, number, number, number] | null {
  const c = (color || "").trim().toLowerCase();
  if (!c) return null;
  if (c === "transparent") return [0, 0, 0, 0];
  const rgbMatch = c.match(/^rgba?\(\s*([^)]+)\)$/i);
  if (rgbMatch) {
    const inner = rgbMatch[1].replace(/\//g, ",");
    const parts = inner
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 3) return null;
    const rgb = parts.slice(0, 3).map((p) => parseFloat(p));
    const a = parts.length >= 4 ? parseFloat(parts[3]) : 1;
    if (rgb.some((n) => !Number.isFinite(n)) || !Number.isFinite(a))
      return null;
    return [rgb[0], rgb[1], rgb[2], a];
  }
  if (c.startsWith("#")) {
    const hex = c.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b].some((n) => Number.isNaN(n))) return null;
      return [r, g, b, a];
    }
  }
  return null;
}

export const FLOAT_PLAIN_BG_LIGHT = "#F2F2F2";
export const FLOAT_PLAIN_BG_DARK = "#303030";
export const FLOAT_CARD_BG_VAR = "--vt-float-card-bg";

/**
 * Float card background override for an item row:
 * - Highlighted (.active) tab -> null (NO override): default material
 *   background in light mode (white), #626262 in dark mode (via CSS rule).
 * - Non-highlighted tab -> #F2F2F2 (light) / #303030 (dark).
 */
export function computeItemCardBackgroundOverride(
  isHighlighted: boolean,
  dark: boolean,
): string | null {
  if (isHighlighted) return null;
  return dark ? FLOAT_PLAIN_BG_DARK : FLOAT_PLAIN_BG_LIGHT;
}

/**
 * True when the source row's OWN background is already opaque and the exact
 * same color as the float card's target background. In that case fading the
 * card's background alpha from 0 would momentarily reveal the darker sidebar
 * gray through the card — a fake background color change. Keeping background
 * solid (alpha 1) while ONLY fading shadow/outline avoids that entirely.
 */
export function shouldKeepCardBackgroundSolid(
  sourceBackgroundColor: string,
  cardBackgroundColor: string,
): boolean {
  const s = parseCssColorRgba(sourceBackgroundColor);
  const t = parseCssColorRgba(cardBackgroundColor);
  if (!s || !t) return false;
  if (s[3] < 0.99 || t[3] < 0.99) return false;
  return (
    Math.abs(s[0] - t[0]) <= 1 &&
    Math.abs(s[1] - t[1]) <= 1 &&
    Math.abs(s[2] - t[2]) <= 1
  );
}

/**
 * Surface-only paint at fade factor k: text/children opacity never involved.
 * When `keepBackgroundSolid` is true, background keeps its full-strength color
 * and only box-shadow / outline alpha scale with `factor`.
 */
export function computeSurfacePaintAtAlpha(
  surface: CardSurfacePaint,
  factor: number,
  keepBackgroundSolid: boolean = false,
): CardSurfacePaint {
  return {
    backgroundColor: keepBackgroundSolid
      ? surface.backgroundColor
      : scaleCssColorAlpha(surface.backgroundColor, factor),
    boxShadow: scaleBoxShadowAlpha(surface.boxShadow, factor),
    outlineColor: scaleCssColorAlpha(surface.outlineColor, factor),
  };
}

/**
 * Entrance ease-out surface alpha factor shared by background, rounded corners
 * and shadow simultaneously (applied to surface paint, NEVER card opacity).
 */
export function computeEntranceSurfaceOpacity(
  elapsedMs: number,
  durationMs: number = FLOAT_ENTRANCE_EASE_OUT_MS,
): number {
  if (durationMs <= 0) return 1;
  return easeOutCubic(elapsedMs / durationMs);
}

/**
 * Pull-aside / lift offsets during entrance + settle:
 * - Pinned at (0, 0) for the entire entrance fade so shadow appearance never
 *   shifts the card's position relative to sourceRect.
 * - After the entrance completes, ease-out ramps to (FLOAT_PULL_ASIDE_PX,
 *   FLOAT_LIFT_Y_PX) over offsetRampMs.
 */
export function computeEntranceOffsets(
  elapsedMs: number,
  entranceMs: number = FLOAT_ENTRANCE_EASE_OUT_MS,
  offsetRampMs: number = FLOAT_OFFSET_EASE_OUT_MS,
): { offX: number; offY: number } {
  if (elapsedMs <= entranceMs) return { offX: 0, offY: 0 };
  const r = easeOutCubic((elapsedMs - entranceMs) / offsetRampMs);
  return {
    offX: FLOAT_PULL_ASIDE_PX * r,
    offY: FLOAT_LIFT_Y_PX * r,
  };
}

/** Eased flight position progress in [0, 1]; exactly 1 at durationMs. */
export function computeFlightProgress(
  elapsedMs: number,
  durationMs: number = FLOAT_FLIGHT_EASE_OUT_MS,
): number {
  if (durationMs <= 0) return 1;
  return easeOutCubic(elapsedMs / durationMs);
}

/** Position along the ease-out curve from origin to target. */
export function computeFlightPosition(
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  easedProgress: number,
): { x: number; y: number } {
  const e = clamp(easedProgress, 0, 1);
  return {
    x: startX + (targetX - startX) * e,
    y: startY + (targetY - startY) * e,
  };
}

/**
 * Rebase the curve origin when the live target rect changes mid-flight so the
 * card's current position never jumps and it still lands on the new target.
 */
export function rebaseFlightOrigin(
  posX: number,
  posY: number,
  nextTargetX: number,
  nextTargetY: number,
  easedProgress: number,
): { startX: number; startY: number } {
  const e = clamp(easedProgress, 0, 1);
  if (e >= 1) return { startX: posX, startY: posY };
  return {
    startX: (posX - nextTargetX * e) / (1 - e),
    startY: (posY - nextTargetY * e) / (1 - e),
  };
}

/**
 * Surface alpha factor during release flight: 1 until fadeStartRatio of the
 * flight duration, then ease-out down to 0 at arrival (durationMs). Applied
 * only to background/shadow/outline alpha — text stays opacity 1 throughout.
 */
export function computeFlightOpacity(
  elapsedMs: number,
  durationMs: number = FLOAT_FLIGHT_EASE_OUT_MS,
  fadeStartRatio: number = FLOAT_FLIGHT_FADE_START_RATIO,
): number {
  if (durationMs <= 0) return 0;
  const u = clamp(elapsedMs / durationMs, 0, 1);
  const ratio = clamp(fadeStartRatio, 0, 0.999);
  if (u <= ratio) return 1;
  const f = clamp((u - ratio) / (1 - ratio), 0, 1);
  return 1 - easeOutCubic(f);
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

export interface IntervalSummary {
  count: number;
  minMs: number;
  p50Ms: number;
  p90Ms: number;
  p95Ms: number;
  maxMs: number;
  meanMs: number;
  over30MsCount: number;
  over30MsRatio: number;
  buckets: Record<string, number>;
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return round2(sorted[idx]);
}

/** Aggregate event / rAF interval distribution (ms). */
export function summarizeIntervals(values: readonly number[]): IntervalSummary {
  const arr = values.filter((v) => Number.isFinite(v) && v >= 0);
  const sorted = [...arr].sort((a, b) => a - b);
  const buckets = {
    "0-8ms": 0,
    "8-16.7ms": 0,
    "16.7-30ms": 0,
    "30-50ms": 0,
    "50-100ms": 0,
    ">100ms": 0,
  };
  for (const v of arr) {
    if (v <= 8) buckets["0-8ms"]++;
    else if (v <= 16.7) buckets["8-16.7ms"]++;
    else if (v <= 30) buckets["16.7-30ms"]++;
    else if (v <= 50) buckets["30-50ms"]++;
    else if (v <= 100) buckets["50-100ms"]++;
    else buckets[">100ms"]++;
  }
  const sum = arr.reduce((a, b) => a + b, 0);
  const over30 = arr.filter((v) => v > 30).length;
  return {
    count: arr.length,
    minMs: sorted.length ? round2(sorted[0]) : 0,
    p50Ms: percentile(sorted, 50),
    p90Ms: percentile(sorted, 90),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted.length ? round2(sorted[sorted.length - 1]) : 0,
    meanMs: arr.length ? round2(sum / arr.length) : 0,
    over30MsCount: over30,
    over30MsRatio: arr.length ? round3(over30 / arr.length) : 0,
    buckets,
  };
}

type FinishOutcome = "land" | "cancel";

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
  /** Immutable cancel landing target measured after static slot pinning. */
  staticTargetRect: { left: number; top: number } | null;
  /** Live target row tracked during flight for periodic rect correction. */
  targetRow: HTMLElement | null;
  /** Full-strength card surface paint captured before any alpha fade. */
  surface: CardSurfacePaint | null;
  /** Last applied surface alpha factor in [0, 1] (card opacity stays 1). */
  surfaceAlpha: number;
  /** When source bg already equals card bg: never fade bg alpha, shadow only. */
  keepBackgroundSolid: boolean;
  /** Expanded category drag: tabs skirt that travels with the header and folds up. */
  categorySkirt?: CategoryDragItemsSkirt | null;
}

/**
 * For an EXPANDED category drag start: the real `.vertical-tabs-items` element
 * (carrying the original tab rows with all their listeners and CSS) travels in
 * a floating panel right underneath the floating header, sharing the
 * category's solid background color. It starts at the exact original screen
 * rect and folds up (accordion height -> 0, no text fade) over 300ms while the
 * header's chevron rotates to point right — leaving a single collapsed header
 * card for the rest of the drag.
 */
interface CategoryDragItemsSkirt {
  panel: HTMLElement;
  items: HTMLElement;
  savedItemsCssText: string;
  sourceWrapper: HTMLElement;
  bgColor: string;
  startHeight: number;
  headerHeight: number;
  startTimeMs: number;
  durationMs: number;
}

interface TargetEntry {
  rect: { left: number; top: number };
  row: HTMLElement | null;
}

interface MoveSample {
  t: number;
  x: number;
  y: number;
}

interface DragDebugData {
  dragSamples: MoveSample[];
  dragoverSamples: MoveSample[];
  rafIntervals: number[];
  lastRafMs: number;
  gapDetails: Array<{
    kind: string;
    gapMs: number;
    dx: number;
    dy: number;
    distPx: number;
  }>;
}

interface FloatDragState {
  kind: FloatKind;
  cards: FloatCardLayer[];
  canvas: HTMLCanvasElement | null;
  grabX: number;
  grabY: number;
  pointerX: number;
  pointerY: number;
  /** Progressive pull-aside / lift offsets (start at 0, converge in rAF). */
  offX: number;
  offY: number;
  sourceRect: FloatRect;
  dropTargetRect: FloatRect | null;
  /** insertBeforeCategoryId captured at category drop capture (undefined = none). */
  categoryInsertBefore: string | null | undefined;
  /** Library LAND anchor row tabId (null = end of list, undefined = not land). */
  libraryLandAnchorId: string | null | undefined;
  /** Original inline padding-bottom of the library list before preview. */
  librarySavedPaddingBottom: string;
  /** Active insertion line captured at drop release (before DOM re-render). */
  releaseLineSnapshot: LineExitSnapshot | null;
  finishing: boolean;
  flightLaunched: boolean;
  finishedAll: boolean;
  timers: number[];
  /** Shared requestAnimationFrame handle (follow loop, then flight loop). */
  rafId: number | null;
  lastTickMs: number;
  startedAtMs: number;
  targets: TargetEntry[];
  debug: DragDebugData | null;
  /** Restores inline styles of siblings compensated on cancel return. */
  returnLayoutRestores: Array<() => void>;
  onMove: (e: Event) => void;
  /** screenX - clientX / screenY - clientY of the inner window viewport origin. */
  screenOffsetX: number;
  screenOffsetY: number;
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

/**
 * Run `fn` once the active floating-card flight and DOM handoff have fully
 * completed (i.e. after the dragged row/card has arrived at its destination).
 * With no active float drag it runs immediately: callers are in a post-render
 * pass with nothing to wait for.
 */
export function runAfterFloatDrag(doc: Document, fn: () => void): void {
  if (!isFloatDragActive(doc)) {
    try {
      fn();
    } catch {
      // Ignore callback errors.
    }
    return;
  }
  let callbacks = (doc as any)[AFTER_FLOAT_DRAG_KEY] as
    | Array<() => void>
    | undefined;
  if (!callbacks) {
    callbacks = [];
    (doc as any)[AFTER_FLOAT_DRAG_KEY] = callbacks;
  }
  callbacks.push(fn);
}

function flushAfterFloatDrag(doc: Document): void {
  const callbacks = (doc as any)[AFTER_FLOAT_DRAG_KEY] as
    | Array<() => void>
    | undefined;
  if (!callbacks?.length) return;
  delete (doc as any)[AFTER_FLOAT_DRAG_KEY];
  for (const fn of callbacks) {
    try {
      fn();
    } catch {
      // Ignore callback errors; cleanup is already done.
    }
  }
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
/** True when the sidebar is a collapsed floating strip (manual-expand strip
 * or an unexpanded auto-expand strip) — rows there show icon/chevron only. */
function isCollapsedStripDrag(doc: Document): boolean {
  const sidebar = doc.getElementById(SIDEBAR_ID_LITERAL);
  if (!sidebar) return false;
  return (
    sidebar.classList.contains("vertical-tabs-sidebar-floating") &&
    !sidebar.classList.contains("vertical-tabs-sidebar-expanded") &&
    !sidebar.classList.contains("vertical-tabs-sidebar-minimal")
  );
}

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
  card
    .querySelectorAll(".vt-row-surface")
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
  if (layer > 0) card.classList.add("vt-drag-float-stack");
  if (isCollapsedStripDrag(doc)) card.classList.add("vt-float-strip-card");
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
  const win = doc.defaultView;
  if (wrapper) {
    const dark = isDarkMode(doc);
    const colorAttr = dark
      ? wrapper.dataset.vtColorDark
      : wrapper.dataset.vtColorLight;
    if (colorAttr) return colorAttr;
    const cs = win?.getComputedStyle(wrapper);
    const bg = cs?.backgroundColor || "";
    if (bg && bg !== "transparent" && !bg.endsWith(", 0)")) return bg;
  }
  // Uncolored category: its visual background IS the sidebar surface behind the
  // transparent header/wrapper — use that exact computed color (not a generic
  // item card color) so the floating card never changes color away from home.
  const sidebar = doc.getElementById(SIDEBAR_ID_LITERAL);
  if (sidebar && win?.getComputedStyle) {
    const sbg = win.getComputedStyle(sidebar)?.backgroundColor || "";
    if (sbg && sbg !== "transparent" && !sbg.endsWith(", 0)")) return sbg;
  }
  return isDarkMode(doc) ? "#2f2f2f" : "#f5f5f5";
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
  /** Source row's own computed background-color BEFORE float-card styling. */
  sourceBgColor: string;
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
  if ((kind === "item" || kind === "library") && sourceParent) {
    proxy = createXhtmlEl(doc, "div");
    proxy.className =
      kind === "library"
        ? "vertical-tabs-home-btn vt-drag-source-collapsed vt-library-source-collapsed"
        : "vertical-tabs-item vt-drag-source-collapsed";
    proxy.setAttribute(SOURCE_PROXY_ATTR, "1");
    const tabId = sourceRow.dataset.tabId;
    if (tabId) proxy.dataset.tabId = tabId;
    // Remember the real row's border-box height so multi-tab cancel can
    // compute the proxy's final slot during its height-restore measurement.
    proxy.dataset.vtSourceHeight = String(rect.height);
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
  let sourceBgColor = "";
  if (win?.getComputedStyle) {
    const cs = win.getComputedStyle(sourceRow);
    if (cs) {
      sourceBgColor =
        cs.getPropertyValue("background-color") || cs.backgroundColor || "";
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
  // Capture BEFORE removing classes. Highlighted tabs use the default card
  // background (null override); plain tabs use #F2F2F2/#303030; category
  // headers use their own background color (also stored in the CSS variable so
  // removing inline background-color at surface-alpha >= 1 keeps it).
  const cardBgOverride =
    kind === "item" || kind === "library"
      ? computeItemCardBackgroundOverride(
          sourceRow.classList.contains("active"),
          isDarkMode(doc),
        )
      : categoryBg || null;

  sourceRow.classList.remove(
    "dragging",
    "vt-drop-preview-shift",
    "drop-before",
    "drop-after",
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
    "vt-sidebar-row-hover",
    "vt-drag-float-stack",
  );
  sourceRow.style.removeProperty("--vt-drop-shift-y");
  sourceRow.style.removeProperty("--vt-ripple-delay");
  sourceRow.classList.add("vt-drag-float-card");
  if (kind === "category") sourceRow.classList.add("vt-drag-float-category");
  if (isCollapsedStripDrag(doc)) sourceRow.classList.add("vt-float-strip-card");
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
  if (cardBgOverride) {
    sourceRow.style.setProperty(FLOAT_CARD_BG_VAR, cardBgOverride);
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
    sourceBgColor,
  };
}

/** Read full-strength card surface colors AFTER float-card CSS is applied. */
function captureCardSurface(
  win: Window | null,
  el: HTMLElement,
): CardSurfacePaint {
  const cs = win?.getComputedStyle ? win.getComputedStyle(el) : null;
  return {
    backgroundColor: cs?.backgroundColor || "rgb(255, 255, 255)",
    boxShadow: cs?.boxShadow || "none",
    outlineColor: cs?.outlineColor || "rgba(0, 0, 0, 0.08)",
  };
}

/**
 * Apply surface alpha ONLY to background-color / box-shadow color / outline-color.
 * Card `opacity` and all inner text/icon elements stay strictly at opacity 1.
 * At alpha >= 1 inline overrides are removed so natural CSS paint is restored.
 */
function applyCardSurfaceAlpha(c: FloatCardLayer, alpha: number): void {
  const k = clamp(round3(alpha), 0, 1);
  c.surfaceAlpha = k;
  const el = c.el;
  el.style.opacity = "1";
  if (!c.surface || k >= 1) {
    el.style.removeProperty("background-color");
    el.style.removeProperty("box-shadow");
    el.style.removeProperty("outline-color");
    return;
  }
  const p = computeSurfacePaintAtAlpha(c.surface, k, c.keepBackgroundSolid);
  el.style.backgroundColor = p.backgroundColor;
  el.style.boxShadow = p.boxShadow;
  el.style.outlineColor = p.outlineColor;
}

/**
 * Create the collapsible items skirt for an expanded category drag start.
 * Moves the REAL `.vertical-tabs-items` (with its live tab rows) out of the
 * source wrapper into a viewport-fixed panel appended inside the sidebar root
 * (so every `#SIDEBAR_ID ...` row CSS rule keeps matching). `panel` is placed
 * immediately at `(card.posX, card.posY + headerHeight)` so frame 1 matches the
 * original expanded category pixel-for-pixel, then folds upward to 0.
 */
function createCategoryDragItemsSkirt(
  doc: Document,
  card: FloatCardLayer,
  nowMs: number,
): void {
  if (card.wasCategoryCollapsed || !card.categoryWrapper) return;
  const wrapper = card.categoryWrapper;
  const items = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (!items) return;
  const win = doc.defaultView;
  const startHeight = items.getBoundingClientRect().height;
  if (startHeight < 2) return;

  const cs = win?.getComputedStyle?.(items);
  const ptRaw = cs?.getPropertyValue("padding-top") || "2px";
  const pbRaw = cs?.getPropertyValue("padding-bottom") || "2px";
  // Record the exact outer flow height the source wrapper is about to lose
  // (header + items + margins) so startCategoryDragSource can keep rows below
  // at their pre-drag screen positions and glide them up over the same curve.
  const wcs = win?.getComputedStyle?.(wrapper);
  const mtPx = parseFloat(wcs?.getPropertyValue("margin-top") || "0") || 0;
  const mbPx = parseFloat(wcs?.getPropertyValue("margin-bottom") || "0") || 0;
  noteExpandedCategoryDragFlow(
    card.sourceRect.height + startHeight + mtPx + mbPx,
  );
  const savedItemsCssText = items.style.cssText;
  const bgColor =
    card.surface?.backgroundColor ||
    computeCategoryCardBackground(doc, wrapper);

  const panel = createXhtmlEl(doc, "div");
  panel.className = "vt-drag-category-items-skirt";
  panel.style.cssText = [
    "position: fixed",
    "left: 0px",
    "top: 0px",
    `width: ${round2(card.sourceRect.width)}px`,
    `height: ${round2(startHeight)}px`,
    "margin: 0px",
    "padding: 0px",
    "box-sizing: border-box",
    "overflow: hidden",
    "pointer-events: none",
    "transform-origin: 0 0",
    `z-index: ${BASE_Z_INDEX - 1}`,
    `background-color: ${bgColor}`,
    "border-bottom-left-radius: 4px",
    "border-bottom-right-radius: 4px",
    "transition: none",
    "opacity: 1",
    "outline: none",
    // With the new four-layer shadow enabled, the skirt paints no shadow of its
    // own (the header's four-layer shadow falls onto it without a seam). With
    // the pref off, keep legacy behaviour (skirt copies the header shadow).
    ...(isLayeredShadowEnabled() ? ["box-shadow: none"] : []),
  ].join("; ");

  // Move real items into the skirt BEFORE startCategoryDragSource collapses
  // the source wrapper (which then finds no items and opens the 1-header gap).
  panel.appendChild(items);
  items.style.height = "auto";
  items.style.setProperty("padding-top", ptRaw);
  items.style.setProperty("padding-bottom", pbRaw);
  items.style.opacity = "1";
  items.style.transition = "none";
  items.style.margin = "0px";
  items.style.boxSizing = "border-box";

  // Mount inside the sidebar element for `#SIDEBAR_ID` descendant selectors.
  // `#SIDEBAR_ID` has no transform/filter, so `position: fixed` positions in
  // viewport coordinates and is not clipped by its overflow:hidden.
  const host = doc.getElementById(SIDEBAR_ID_LITERAL) || doc.documentElement;
  if (!host) return;
  host.appendChild(panel);

  card.categorySkirt = {
    panel,
    items,
    savedItemsCssText,
    sourceWrapper: wrapper,
    bgColor,
    startHeight,
    headerHeight: card.sourceRect.height,
    startTimeMs: nowMs,
    durationMs: CATEGORY_SKIRT_COLLAPSE_MS,
  };
  stepCategorySkirt(card, nowMs);

  // Rotate chevron from down (90deg) to right (0deg) as the items fold up.
  // Inline transition overrides .vt-drag-float-category's `transition: none`.
  const chevron = card.el.querySelector<HTMLElement>(".vertical-tabs-chevron");
  if (chevron) {
    chevron.style.transition = "none";
    chevron.style.transform = "rotate(90deg)";
    void chevron.offsetHeight;
    chevron.style.transition = "transform 0.25s ease-out";
    chevron.style.transform = "rotate(0deg)";
  }
}

/** Per-frame skirt position + height sync with its floating header card. */
function stepCategorySkirt(
  card: FloatCardLayer,
  nowMs: number,
  surfaceAlpha = card.surfaceAlpha,
): void {
  const skirt = card.categorySkirt;
  if (!skirt) return;
  if (!skirt.panel.isConnected) {
    finishCategorySkirt(card);
    return;
  }
  const t = clamp((nowMs - skirt.startTimeMs) / skirt.durationMs, 0, 1);
  if (t >= 1) {
    finishCategorySkirt(card);
    return;
  }
  const k = easeOutCubic(t);
  const h = Math.max(0, skirt.startHeight * (1 - k));
  const x = card.posX;
  const y = card.posY + skirt.headerHeight * card.posScale;
  skirt.panel.style.transform = `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${round3(card.posScale)})`;
  skirt.panel.style.height = `${round2(h)}px`;
  skirt.panel.style.backgroundColor =
    card.surface?.backgroundColor || skirt.bgColor;
  if (isLayeredShadowEnabled()) {
    skirt.panel.style.boxShadow = "none";
  } else if (card.surface) {
    skirt.panel.style.boxShadow = scaleBoxShadowAlpha(
      card.surface.boxShadow,
      surfaceAlpha,
    );
  }
}

/**
 * Return the real `.vertical-tabs-items` element back into its source wrapper
 * with its original inline styles restored and remove the floating skirt.
 * Idempotent: safe to call at dragstart fold completion, release (if the user
 * drops/cancels within the 300ms fold window), and teardown.
 */
function finishCategorySkirt(card: FloatCardLayer): void {
  const skirt = card.categorySkirt;
  if (!skirt) return;
  card.categorySkirt = null;
  skirt.items.style.cssText = skirt.savedItemsCssText;
  if (skirt.sourceWrapper.isConnected) {
    skirt.sourceWrapper.appendChild(skirt.items);
  }
  skirt.panel.remove();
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

function createDragDebugData(): DragDebugData {
  return {
    dragSamples: [],
    dragoverSamples: [],
    rafIntervals: [],
    lastRafMs: 0,
    gapDetails: [],
  };
}

function recordMoveDebug(
  dbg: DragDebugData,
  type: string,
  x: number,
  y: number,
  nowMs: number,
): void {
  const arr = type === "drag" ? dbg.dragSamples : dbg.dragoverSamples;
  const prev = arr[arr.length - 1];
  arr.push({ t: nowMs, x, y });
  if (prev) {
    const gapMs = nowMs - prev.t;
    const dx = x - prev.x;
    const dy = y - prev.y;
    if (gapMs > 30 && dbg.gapDetails.length < 40) {
      dbg.gapDetails.push({
        kind: type,
        gapMs: round2(gapMs),
        dx: round2(dx),
        dy: round2(dy),
        distPx: round2(Math.hypot(dx, dy)),
      });
    }
  }
}

function summarizeMoveSamples(samples: readonly MoveSample[]) {
  const gaps: number[] = [];
  const steps: number[] = [];
  let zeroStepCount = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t;
    const dx = samples[i].x - samples[i - 1].x;
    const dy = samples[i].y - samples[i - 1].y;
    const dist = Math.hypot(dx, dy);
    gaps.push(dt);
    steps.push(dist);
    if (dist < 0.5) zeroStepCount++;
  }
  const sortedSteps = [...steps].sort((a, b) => a - b);
  const sumSteps = steps.reduce((a, b) => a + b, 0);
  return {
    eventCount: samples.length,
    intervals: summarizeIntervals(gaps),
    coordinateDelta: {
      stepCount: steps.length,
      zeroStepCount,
      zeroStepRatio: steps.length ? round3(zeroStepCount / steps.length) : 0,
      meanStepPx: steps.length ? round2(sumSteps / steps.length) : 0,
      p50StepPx: percentile(sortedSteps, 50),
      p95StepPx: percentile(sortedSteps, 95),
      maxStepPx: sortedSteps.length
        ? round2(sortedSteps[sortedSteps.length - 1])
        : 0,
      stepsOver30px: steps.filter((d) => d > 30).length,
      stepsOver60px: steps.filter((d) => d > 60).length,
    },
  };
}

export function buildDragDebugReport(
  dbg: DragDebugData,
  kind: string,
): Record<string, unknown> {
  return {
    kind,
    note: "Real native DnD if triggered by trusted mouse input; synthetic DragEvent otherwise. drag/dragover intervals are event-to-event ms.",
    drag: summarizeMoveSamples(dbg.dragSamples),
    dragover: summarizeMoveSamples(dbg.dragoverSamples),
    rafFrameIntervals: summarizeIntervals(dbg.rafIntervals),
    over30msGapSamples: dbg.gapDetails,
  };
}

function clearStateTimers(doc: Document, state: FloatDragState): void {
  const win = doc.defaultView;
  for (const t of state.timers) {
    win?.clearTimeout(t);
  }
  state.timers = [];
  if (state.rafId !== null) {
    win?.cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  for (const restore of state.returnLayoutRestores) {
    try {
      restore();
    } catch {
      // Ignore teardown restore errors.
    }
  }
  state.returnLayoutRestores = [];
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
  const hasScreenPointer =
    (event.screenX !== 0 || event.screenY !== 0) &&
    Number.isFinite(event.screenX) &&
    Number.isFinite(event.screenY);
  const clientX = hasPointer ? event.clientX : rect.left + rect.width / 2;
  const clientY = hasPointer ? event.clientY : rect.top + rect.height / 2;
  const grabX = clamp(clientX - rect.left, 0, rect.width);
  const grabY = clamp(clientY - rect.top, 0, rect.height);

  const nowMs = win?.performance?.now() ?? Date.now();
  const cards: FloatCardLayer[] = [];
  // ALWAYS build the floating follow cards — even under prefers-reduced-motion.
  // Native drag image is suppressed above with a transparent canvas; skipping
  // card creation under reduced motion would leave NO follow rectangle at all.
  {
    // Layer 0 is ALWAYS the original row/header node itself. Frame 0 starts at
    // exact sourceRect geometry with TEXT opacity 1 while ONLY the white rounded
    // surface + shadow ease-out fade in (position locked; text never fades).
    const topInfo = prepareOriginalRowCard(doc, sourceRow, kind, sourceRect);
    const topEl = topInfo.el;
    topEl.style.transition = "none";
    topEl.style.opacity = "1";
    topEl.style.transform = `translate3d(${round2(rect.left)}px, ${round2(rect.top)}px, 0) scale(1)`;
    const topCard: FloatCardLayer = {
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
      staticTargetRect: null,
      targetRow: null,
      surface: null,
      surfaceAlpha: 1,
      keepBackgroundSolid: false,
    };
    topCard.surface = captureCardSurface(win, topEl);
    // Category headers are colored on the WRAPPER while the header itself is
    // transparent (or shows a translucent hover tint on mousedown), so the
    // category card background must stay solid from frame 0 (only shadow and
    // outline ease out) — never fade from transparent sidebar color into its
    // own color. Items keep their exact-color check.
    topCard.keepBackgroundSolid =
      kind === "category"
        ? true
        : shouldKeepCardBackgroundSolid(
            topInfo.sourceBgColor,
            topCard.surface.backgroundColor,
          );
    applyCardSurfaceAlpha(topCard, reducedMotion ? 1 : 0);
    cards.push(topCard);
    if (kind === "category" && !reducedMotion) {
      createCategoryDragItemsSkirt(doc, topCard, nowMs);
    }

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

    // Deeper decorative stack cards — purely visual, never swapped in. The
    // first MAX_STACK_CARDS are visible during the drag; every remaining
    // selected tab gets a hidden "flight-only" clone so that, on release, it
    // also travels from the release position to its target slot (otherwise
    // the 4th+ rows would pop in at the destination after a drop).
    const sources = [
      sourceRow,
      ...stackSourceRows.filter((r) => r && r !== sourceRow),
    ];
    for (let layer = 1; layer < sources.length; layer++) {
      const src = sources[layer];
      const r = src.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const layerRect = toFloatRect(r);
      const layerSourceBg = win?.getComputedStyle
        ? win.getComputedStyle(src)?.backgroundColor || ""
        : "";
      const card = buildDecorativeClone(doc, src, layerRect, layer);
      const layerBgOverride =
        kind === "item" || kind === "library"
          ? computeItemCardBackgroundOverride(
              src.classList.contains("active"),
              isDarkMode(doc),
            )
          : null;
      if (layerBgOverride) {
        card.style.setProperty(FLOAT_CARD_BG_VAR, layerBgOverride);
      }
      card.style.transition = "none";
      card.style.opacity = "1";
      card.style.transform = `translate3d(${round2(r.left)}px, ${round2(r.top)}px, 0) scale(1)`;
      if (layer >= MAX_STACK_CARDS) {
        // Hidden behind the visible stack for the whole drag; shown only
        // when the release flight starts.
        card.style.visibility = "hidden";
      }
      (doc.documentElement || doc.body)?.appendChild(card);
      const layerCard: FloatCardLayer = {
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
        staticTargetRect: null,
        targetRow: null,
        surface: null,
        surfaceAlpha: 1,
        keepBackgroundSolid: false,
      };
      layerCard.surface = captureCardSurface(win, card);
      layerCard.keepBackgroundSolid = shouldKeepCardBackgroundSolid(
        layerSourceBg,
        layerCard.surface.backgroundColor,
      );
      // Deeper selected cards sit at their original slots on frame 0 while
      // the real rows vanish; keep their card surface solid immediately so
      // they don't flicker transparent before the first rAF tick.
      applyCardSurfaceAlpha(layerCard, 1);
      cards.push(layerCard);
    }
  }

  doc.documentElement?.classList.add(FLOAT_CURSOR_CLASS);

  const state: FloatDragState = {
    kind,
    cards,
    canvas,
    sourceRect,
    grabX,
    grabY,
    pointerX: clientX,
    pointerY: clientY,
    offX: 0,
    offY: 0,
    dropTargetRect: null,
    categoryInsertBefore: undefined,
    libraryLandAnchorId: undefined,
    librarySavedPaddingBottom: "",
    releaseLineSnapshot: null,
    finishing: false,
    flightLaunched: false,
    finishedAll: false,
    timers: [],
    rafId: null,
    lastTickMs: nowMs,
    // Lazily seeded on the FIRST rAF tick: Gecko can block/throttle the first
    // frame while a native drag initializes, and measuring the entrance/gather
    // animation against dragstart time would finish it before frame 0 paints
    // (making the extra cards jump straight to the cursor).
    startedAtMs: 0,
    targets: [],
    debug:
      win && (win as any).__VT_DRAG_DEBUG__ === true
        ? createDragDebugData()
        : null,
    returnLayoutRestores: [],
    screenOffsetX: (() => {
      const mozX = (win as any)?.mozInnerScreenX;
      if (typeof mozX === "number" && Number.isFinite(mozX)) return mozX;
      return hasScreenPointer && hasPointer ? event.screenX - clientX : 0;
    })(),
    screenOffsetY: (() => {
      const mozY = (win as any)?.mozInnerScreenY;
      if (typeof mozY === "number" && Number.isFinite(mozY)) return mozY;
      return hasScreenPointer && hasPointer ? event.screenY - clientY : 0;
    })(),
    onMove: (ev: Event) => {
      const e = ev as DragEvent;
      if (state.finishing) return;
      try {
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      } catch {
        // Ignore protected-mode DataTransfer errors.
      }
      if (!win) return;
      const now = win.performance?.now() ?? Date.now();

      // Single coordinate source for BOTH `drag` and `dragover`: screenX/Y.
      // In Gecko, `clientX/clientY` on drag events (and on dragover events
      // retargeted around an <iframe>/<browser>) switch reference frame or
      // report 0 once the cursor crosses into the reader's PDF iframe, whereas
      // screenX/screenY always carry the OS cursor's screen position. Mixing
      // sub-document client coords or raw clientX/Y caused the card to jump.
      const hasScreen =
        typeof e.screenX === "number" &&
        typeof e.screenY === "number" &&
        Number.isFinite(e.screenX) &&
        Number.isFinite(e.screenY) &&
        (e.screenX !== 0 || e.screenY !== 0);
      if (!hasScreen) return;

      const cx = e.screenX - state.screenOffsetX;
      const cy = e.screenY - state.screenOffsetY;
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
      state.pointerX = cx;
      state.pointerY = cy;
      if (state.debug) {
        recordMoveDebug(
          state.debug,
          e.type === "drag" ? "drag" : "dragover",
          cx,
          cy,
          now,
        );
      }
      // Direct event-driven pose update: keeps the card following 1:1 and its
      // surface painted even when Gecko's modal drag loop throttles rAF (as can
      // happen in freshly opened main windows). Never let an error escape here.
      try {
        applyFollowFrame(now);
      } catch {
        // Ignore per-frame pose errors; next drag/dragover retries.
      }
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
        const gapInsert = getCategoryGapInsertBefore(doc);
        state.categoryInsertBefore = gapInsert;
        const landing = getCategoryGapLandingRect(doc, sourceRect.left);
        if (landing) {
          state.dropTargetRect = {
            left: landing.left,
            top: landing.top,
            width: sourceRect.width,
            height: sourceRect.height,
          };
        } else {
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

  const applyFollowFrame = (now: number): void => {
    if (state.finishing || (doc as any)[STATE_KEY] !== state) return;
    state.lastTickMs = now;
    if (state.startedAtMs <= 0) state.startedAtMs = now;
    const elapsed = Math.max(0, now - state.startedAtMs);

    // Pointer position is NEVER low-pass filtered (1:1 hand tracking).
    // Under reducedMotion offsets stay (0,0) and surface stays fully opaque —
    // only position follows the pointer, no entrance/fade motion.
    const { offX, offY } = reducedMotion
      ? { offX: 0, offY: 0 }
      : computeEntranceOffsets(elapsed);
    state.offX = offX;
    state.offY = offY;
    const surfaceAlpha = reducedMotion
      ? 1
      : computeEntranceSurfaceOpacity(elapsed);
    const basePose = computeFloatCardPose(
      state.pointerX,
      state.pointerY,
      state.grabX,
      state.grabY,
      FLOAT_CARD_SCALE,
      state.offX,
      state.offY,
    );
    for (const c of state.cards) {
      if (!c.el.isConnected) continue;
      // Extra flight-only layers share the deepest visible stack pose so
      // they stay hidden behind it during the drag and start their release
      // flight from the release position.
      const poseLayer = Math.min(c.layer, MAX_STACK_CARDS - 1);
      const target = computeStackedCardPose(basePose, poseLayer);
      let x = target.x;
      let y = target.y;
      // Deeper selected rows visibly travel from their original slots into
      // the pointer stack instead of remaining/fading at the origin. Each
      // deeper layer starts slightly later so they fan in selection order.
      if (c.layer > 0 && !reducedMotion) {
        const delay = Math.min(90, (c.layer - 1) * 30);
        const gather = easeOutCubic(
          Math.min(1, Math.max(0, elapsed - delay) / STACK_GATHER_MS),
        );
        if (gather < 1) {
          x = c.sourceRect.left + (target.x - c.sourceRect.left) * gather;
          y = c.sourceRect.top + (target.y - c.sourceRect.top) * gather;
        }
      }
      c.posX = x;
      c.posY = y;
      c.posScale = target.scale;
      c.el.style.transform = `translate3d(${round2(x)}px, ${round2(y)}px, 0) scale(${round3(target.scale)})`;
      applyCardSurfaceAlpha(c, c.layer > 0 || reducedMotion ? 1 : surfaceAlpha);
      if (c.categorySkirt) {
        stepCategorySkirt(
          c,
          now,
          c.layer > 0 || reducedMotion ? 1 : surfaceAlpha,
        );
      }
    }
  };

  (doc as any)[STATE_KEY] = state;
  doc.addEventListener("drag", state.onMove, true);
  doc.addEventListener("dragover", state.onMove, true);
  doc.addEventListener("dragover", state.onBubbleDragOver, false);
  doc.addEventListener("drop", state.onCaptureDrop, true);

  // Initial paint immediately (don't leave top card at surfaceAlpha 0 waiting
  // for a rAF that a modal drag loop might delay).
  applyFollowFrame(nowMs);

  if (cards.length && win) {
    const tick = (ts?: number) => {
      if (state.finishing || (doc as any)[STATE_KEY] !== state) return;
      const now = ts ?? win.performance?.now() ?? Date.now();
      if (state.debug) {
        if (state.debug.lastRafMs > 0) {
          state.debug.rafIntervals.push(now - state.debug.lastRafMs);
        }
        state.debug.lastRafMs = now;
      }
      try {
        applyFollowFrame(now);
      } catch {
        // Keep the rAF chain alive even if one frame's paint fails.
      }
      state.rafId = win.requestAnimationFrame(tick);
    };
    state.rafId = win.requestAnimationFrame(tick);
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
    "vt-drag-return-slot",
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
    items.style.removeProperty("padding");
    items.style.removeProperty("padding-top");
    items.style.removeProperty("padding-bottom");
    items.style.removeProperty("opacity");
    items.style.removeProperty("transition");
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
  if (chev) {
    chev.style.removeProperty("transform");
    chev.style.removeProperty("transition");
  }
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

function restoreElNaturalInlineStyle(
  c: FloatCardLayer,
  el: HTMLElement,
  isCategory: boolean,
): void {
  el.classList.remove(
    "vt-drag-float-card",
    "vt-drag-float-category",
    "vt-float-strip-card",
    "vt-drag-float-stack",
  );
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
        cls !== "vt-float-strip-card" &&
        cls !== "vt-drag-float-stack" &&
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
  smoothExpandCategory = false,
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
      // Previously expanded category dropped into a one-header-tall gap: keep
      // the header stationary and smoothly unfold its items area below it
      // instead of popping siblings down in a single frame at handoff. Runs
      // synchronously before paint, so the 0px start state is never flashed.
      if (smoothExpandCategory && !c.wasCategoryCollapsed) {
        const items = wrapper.querySelector(
          ":scope > .vertical-tabs-items",
        ) as HTMLElement | null;
        if (items) {
          cancelCategoryCollapseAnimation(wrapper, { reset: true });
          wrapper.classList.add("collapsed");
          items.style.height = "0px";
          // Commit the 0px start height before measuring inside the animated
          // toggle so startHeight is guaranteed to be 0.
          void items.offsetHeight;
          toggleCategoryCollapseAnimated(doc, wrapper);
        }
      }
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
  if (Math.max(Math.abs(dx), Math.abs(dy)) > HANDOFF_FLIP_TOLERANCE_PX) {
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
 * On cancel / invalid drop, grow the return placeholder from its current
 * height (usually 0) to the original row's full height via a CSS height +
 * margin transition starting on the release frame — never popping a full-size
 * box into flow in a single frame. Because `proxy` grows smoothly in normal
 * flow, following rows are pushed down smoothly by layout itself (and any
 * sibling preview unshift transitions glide concurrently), so no sibling
 * FLIP freeze is needed. `staticTargetRect` locks the final border-box slot
 * for the return flight so the landing target never drifts mid-flight.
 */
function pinStaticReturnSlot(
  doc: Document,
  c: FloatCardLayer,
  _state: FloatDragState,
): void {
  const proxy = c.proxy;
  if (!proxy || !proxy.isConnected || !proxy.parentNode) return;
  const win = doc.defaultView;
  const parentEl = proxy.parentElement;
  if (!parentEl) return;

  // Measure current (pre-class-removal) computed box before touching anything.
  const cs0 = win ? win.getComputedStyle(proxy) : null;
  const startH = cs0 ? parseFloat(cs0.height) || 0 : 0;
  const startMT = cs0 ? parseFloat(cs0.marginTop) || 0 : 0;
  const startMB = cs0 ? parseFloat(cs0.marginBottom) || 0 : 0;

  let mTop = 4;
  let mBottom = 4;
  let mLeftPx = 4;
  let mRightPx = 4;
  const sampleSib = Array.from(parentEl.children).find(
    (el) =>
      el !== proxy &&
      (el as HTMLElement).classList?.contains("vertical-tabs-item") &&
      !(el as HTMLElement).classList.contains("vt-drag-source-collapsed") &&
      !(el as HTMLElement).hasAttribute(SOURCE_PROXY_ATTR),
  ) as HTMLElement | undefined;
  const cs = sampleSib && win ? win.getComputedStyle(sampleSib) : null;
  if (cs) {
    const t = parseFloat(cs.marginTop);
    const b = parseFloat(cs.marginBottom);
    const l = parseFloat(cs.marginLeft);
    const r = parseFloat(cs.marginRight);
    if (Number.isFinite(t)) mTop = t;
    if (Number.isFinite(b)) mBottom = b;
    if (Number.isFinite(l)) mLeftPx = l;
    if (Number.isFinite(r)) mRightPx = r;
  }

  const targetH = computeReturnSlotTargetHeight(c.sourceRect.height);
  proxy.classList.remove(
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
    "vt-drop-preview-shift",
  );
  proxy.classList.add(RETURN_SLOT_CLASS);
  proxy.style.removeProperty("--vt-drop-shift-y");
  proxy.style.removeProperty("--vt-ripple-delay");
  proxy.style.setProperty("box-sizing", "border-box", "important");
  proxy.style.setProperty("min-height", "0px", "important");
  proxy.style.setProperty("padding-top", "0px", "important");
  proxy.style.setProperty("padding-bottom", "0px", "important");
  proxy.style.setProperty("margin-left", `${mLeftPx}px`, "important");
  proxy.style.setProperty("margin-right", `${mRightPx}px`, "important");
  proxy.style.setProperty("margin-top", `${startMT}px`, "important");
  proxy.style.setProperty("margin-bottom", `${startMB}px`, "important");
  proxy.style.setProperty("opacity", "0", "important");
  proxy.style.setProperty("overflow", "hidden", "important");
  proxy.style.setProperty("pointer-events", "none", "important");
  proxy.style.setProperty("transition", "none", "important");
  proxy.style.setProperty("transform", "none", "important");
  proxy.style.setProperty("height", `${startH}px`, "important");

  // Commit the exact pre-release footprint BEFORE starting the transition.
  void proxy.offsetHeight;
  const prStart = proxy.getBoundingClientRect();
  c.staticTargetRect = {
    left: prStart.left,
    top: prStart.top + (mTop - startMT),
  };

  proxy.style.setProperty(
    "transition",
    "height 0.25s cubic-bezier(0.22, 1, 0.36, 1), margin-top 0.25s cubic-bezier(0.22, 1, 0.36, 1), margin-bottom 0.25s cubic-bezier(0.22, 1, 0.36, 1)",
    "important",
  );
  proxy.style.setProperty("margin-top", `${mTop}px`, "important");
  proxy.style.setProperty("margin-bottom", `${mBottom}px`, "important");
  proxy.style.setProperty("height", `${targetH}px`, "important");

  // Strip any leftover preview-shift class without touching inline transforms,
  // letting the rows' own transform transitions finish smoothly.
  for (const child of Array.from(parentEl.children)) {
    const el = child as HTMLElement;
    if (el === proxy || !el.classList?.contains("vt-drop-preview-shift")) {
      continue;
    }
    el.classList.remove("vt-drop-preview-shift");
    el.style.removeProperty("--vt-drop-shift-y");
    el.style.removeProperty("--vt-ripple-delay");
  }
}

/**
 * On a valid category drop: convert the drag-time transform gap into a REAL
 * stationary placeholder box in the NEW DOM position synchronously, BEFORE the
 * 280ms return flight even starts.
 *
 * Why: the persisted drop re-render is async (saveData -> data-changed -> rAF
 * -> loadData). Waiting for it used to let siblings lose the gap early and let
 * the header fall back into its OLD wrapper. Moving the source wrapper DOM node
 * to the gap's exact `insertBefore` slot and pinning it to one header height
 * (with margins restored and `opacity: 0`) occupies that exact space in flow:
 * every other child's natural position now equals its shifted visual position
 * to the pixel, so removing the gap transforms causes zero movement. The gap
 * placeholder therefore stays open underneath the flying header until handoff.
 */
/**
 * Shared placeholder pinning used by BOTH category land and category cancel
 * (counterpart of item's `pinStaticReturnSlot`).
 *
 * Crucial details:
 * 1. The header child is NOT inside the wrapper while it is flying, so we must
 *    NEVER measure the wrapper's "natural height" directly from DOM (for a
 *    collapsed category that measures 0px!). Instead we pin an exact
 *    one-header-tall box (`c.sourceRect.height`) with the wrapper's natural
 *    margins and `.collapsed` items height 0 — a real blank flow slot that
 *    holds its space until the header arrives and slots into it.
 * 2. All sibling transforms are frozen (`transition: none !important`) BEFORE
 *    removing `vt-drop-preview-shift`. Otherwise removing the shift class at
 *    the same time as restoring flow height makes CSS animate
 *    `transform: 38px -> 0` from an ALREADY-shifted layout box, jumping rows
 *    twice on the release frame.
 * 3. Siblings are FLIP-precompensated to their exact pre-release visual `top`
 *    on frame 1 (zero jump), then released to glide to natural positions over
 *    240ms while the placeholder box itself stays completely stationary.
 */
function pinCategorySlotBox(
  doc: Document,
  c: FloatCardLayer,
  state: FloatDragState,
): void {
  const wrapper = c.categoryWrapper;
  if (!wrapper || !wrapper.isConnected) return;
  const container = wrapper.parentElement as HTMLElement | null;
  if (!container) return;
  const win = doc.defaultView;

  type SiblingSnap = {
    el: HTMLElement;
    beforeTop: number;
    savedTransition: string;
    savedTransitionPriority: string;
    savedTransform: string;
    savedTransformPriority: string;
  };
  const siblings: SiblingSnap[] = [];
  for (const child of Array.from(container.children)) {
    const el = child as HTMLElement;
    if (
      el === wrapper ||
      !el.classList ||
      el.classList.contains("vertical-tabs-category-gap-indicator")
    ) {
      continue;
    }
    siblings.push({
      el,
      beforeTop: el.getBoundingClientRect().top,
      savedTransition: el.style.getPropertyValue("transition"),
      savedTransitionPriority: el.style.getPropertyPriority("transition"),
      savedTransform: el.style.getPropertyValue("transform"),
      savedTransformPriority: el.style.getPropertyPriority("transform"),
    });
  }

  // Freeze sibling transitions first so removing shift classes cannot start
  // a CSS transform animation on top of the layout change.
  for (const s of siblings) {
    s.el.style.setProperty("transition", "none", "important");
  }
  clearCategoryGapPreview(doc, false);
  for (const child of Array.from(container.children)) {
    const el = child as HTMLElement;
    if (!el.classList) continue;
    el.classList.remove("vt-drop-preview-shift");
    el.style.removeProperty("--vt-drop-shift-y");
  }

  // Restore wrapper's natural inline styles/margins, then pin an exact
  // header-sized invisible placeholder box (collapsed items at 0 height).
  cancelCategoryCollapseAnimation(wrapper, { reset: true });
  wrapper.classList.remove(
    "vt-catdrag-source",
    "vt-height-animating",
    "vt-drop-preview-shift",
    "vt-category-preview",
    "vt-drag-return-slot",
    "drag-over",
  );
  wrapper.style.cssText = c.savedWrapperCssText;
  const cs = win?.getComputedStyle?.(wrapper);
  const mtRaw = cs?.getPropertyValue("margin-top") || "";
  const mbRaw = cs?.getPropertyValue("margin-bottom") || "";
  const mt = parseFloat(mtRaw);
  const mb = parseFloat(mbRaw);
  wrapper.classList.add("collapsed", "vt-drag-return-slot");
  wrapper.style.setProperty("box-sizing", "border-box", "important");
  wrapper.style.setProperty(
    "height",
    `${round2(c.sourceRect.height)}px`,
    "important",
  );
  wrapper.style.setProperty("min-height", "0px", "important");
  wrapper.style.setProperty(
    "max-height",
    `${round2(c.sourceRect.height)}px`,
    "important",
  );
  wrapper.style.setProperty(
    "margin-top",
    `${Number.isFinite(mt) ? mt : 0}px`,
    "important",
  );
  wrapper.style.setProperty(
    "margin-bottom",
    `${Number.isFinite(mb) ? mb : 2}px`,
    "important",
  );
  wrapper.style.setProperty("flex-shrink", "0", "important");
  wrapper.style.setProperty("overflow", "hidden", "important");
  wrapper.style.setProperty("opacity", "0", "important");
  wrapper.style.setProperty("transition", "none", "important");
  wrapper.style.setProperty("transform", "none", "important");
  wrapper.style.setProperty("pointer-events", "none", "important");
  const items = wrapper.querySelector(
    ":scope > .vertical-tabs-items",
  ) as HTMLElement | null;
  if (items) {
    items.style.setProperty("height", "0px", "important");
    items.style.setProperty("padding", "0px", "important");
    items.style.setProperty("opacity", "0", "important");
    items.style.setProperty("transition", "none", "important");
  }

  // Measure post-pin natural layout positions with all sibling transforms 0.
  for (const s of siblings) {
    s.el.style.setProperty("transform", "none", "important");
  }
  void container.offsetHeight;

  const compensated: typeof siblings = [];
  for (const s of siblings) {
    const layoutTop = s.el.getBoundingClientRect().top;
    const offsetY = s.beforeTop - layoutTop;
    if (Math.abs(offsetY) > 0.05) {
      s.el.style.setProperty(
        "transform",
        `translate3d(0px, ${round2(offsetY)}px, 0)`,
        "important",
      );
      compensated.push(s);
    }
  }

  // Commit all precompensation offsets at once before any paint happens.
  void container.offsetHeight;

  const restoreAll = () => {
    for (const s of siblings) {
      if (!s.el.isConnected) continue;
      if (s.savedTransition) {
        s.el.style.setProperty(
          "transition",
          s.savedTransition,
          s.savedTransitionPriority,
        );
      } else {
        s.el.style.removeProperty("transition");
      }
      if (s.savedTransform) {
        s.el.style.setProperty(
          "transform",
          s.savedTransform,
          s.savedTransformPriority,
        );
      } else {
        s.el.style.removeProperty("transform");
      }
    }
  };
  state.returnLayoutRestores.push(restoreAll);

  for (const s of compensated) {
    s.el.style.setProperty(
      "transition",
      "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)",
      "important",
    );
    s.el.style.setProperty(
      "transform",
      "translate3d(0px, 0px, 0)",
      "important",
    );
  }

  const cleanupTimer = win?.setTimeout(() => {
    restoreAll();
    const idx = state.returnLayoutRestores.indexOf(restoreAll);
    if (idx >= 0) state.returnLayoutRestores.splice(idx, 1);
  }, 260);
  if (cleanupTimer !== undefined) state.timers.push(cleanupTimer);

  // Stationary header landing slot: wrapper border-box top-left == header's
  // future border-box top-left (wrapper has 0 padding/border).
  const pr = wrapper.getBoundingClientRect();
  c.staticTargetRect = { left: pr.left, top: pr.top };
  state.dropTargetRect = {
    left: pr.left,
    top: pr.top,
    width: c.sourceRect.width,
    height: c.sourceRect.height,
  };
}

/**
 * On a valid category drop: convert the drag-time transform gap into a REAL
 * stationary placeholder box in the NEW DOM position synchronously, BEFORE the
 * 280ms return flight even starts. Renders are held for the flight duration
 * (see finishFloatDrag) so nothing rebuilds this placeholder underneath the
 * flying header.
 */
function prepareCategoryLandingSlot(
  doc: Document,
  c: FloatCardLayer,
  state: FloatDragState,
): void {
  const wrapper = c.categoryWrapper;
  if (!wrapper || !wrapper.isConnected) return;
  const container = wrapper.parentElement as HTMLElement | null;
  if (!container) return;

  const insertBeforeId =
    state.categoryInsertBefore !== undefined
      ? state.categoryInsertBefore
      : getCategoryGapInsertBefore(doc);

  // 1. Synchronously move the source wrapper DOM node into its post-reorder
  //    position (matching reorderCategories in dataStore).
  if (insertBeforeId !== undefined) {
    if (insertBeforeId) {
      const ref = container.querySelector(
        `:scope > .vertical-tabs-category[data-category-id="${CSS.escape(insertBeforeId)}"]`,
      ) as HTMLElement | null;
      if (ref && ref !== wrapper) container.insertBefore(wrapper, ref);
    } else {
      const children = Array.from(container.children) as HTMLElement[];
      const anchor =
        children.find(
          (el) =>
            el !== wrapper &&
            (el.classList.contains("vertical-tabs-separator") ||
              el.classList.contains("vertical-tabs-drop-zone")),
        ) ||
        children.find(
          (el) =>
            el !== wrapper &&
            el.classList.contains("vertical-tabs-category-gap-indicator"),
        ) ||
        null;
      container.insertBefore(wrapper, anchor);
    }
  }

  // 2. Pin the wrapper at that slot as an exact one-header-tall blank
  //    placeholder, keeping every sibling at its pre-release screen position
  //    and gliding to natural geometry over 240ms. staticTargetRect also
  //    pins the flight target so no render/move can retarget it mid-flight.
  pinCategorySlotBox(doc, c, state);
}

/**
 * Category cancel / invalid-drop counterpart of item's `pinStaticReturnSlot`:
 * pin a stationary one-header blank placeholder at the ORIGINAL DOM slot on
 * the release frame (`staticTargetRect` locks the return flight target), and
 * FLIP-precompensate surrounding rows so they glide smoothly to natural
 * geometry while the header flies back into the placeholder.
 */
function pinCategoryReturnSlot(
  doc: Document,
  c: FloatCardLayer,
  state: FloatDragState,
): void {
  pinCategorySlotBox(doc, c, state);
}

/**
 * Record the exact `insertBeforeCategoryId` dispatched by a category drop so
 * `prepareCategoryLandingSlot` moves the placeholder wrapper to the exact same
 * slot as `reorderCategories` in dataStore (even when `fallbackInsertBefore`
 * was used because no gap state was active).
 */
export function setCategoryFloatDropInsertBefore(
  doc: Document,
  insertBeforeId: string | null,
): void {
  const state = getState(doc);
  if (!state || state.finishing || state.kind !== "category") return;
  state.categoryInsertBefore = insertBeforeId;
}

/**
 * Pin an invisible one-row library placeholder box on the release frame:
 * - LAND: convert the preview gap into a stationary full-height slot at the
 *   target DOM slot IMMEDIATELY. `padding-bottom` is swapped to its saved value
 *   with the list's transition FROZEN in the same reflow that gives `proxy`
 *   flow height — otherwise the 0.2s `padding-bottom` transition leaves a
 *   second one-row blank area at the bottom of the list for ~200ms after
 *   release (the transient extra bottom placeholder). Siblings are FLIP
 *   precompensated so none of them move on frame 1, then glide over 240ms.
 * - CANCEL: grow `proxy` at its original DOM slot from its current height to
 *   full row height via a CSS transition starting on release, while
 *   `padding-bottom` eases back with its normal CSS transition — a gradual
 *   height appearance with no sudden layout jump and no double reservation.
 */
function pinLibrarySlotBox(
  doc: Document,
  c: FloatCardLayer,
  state: FloatDragState,
  isLand: boolean,
): void {
  const proxy = c.proxy;
  if (!proxy || !proxy.isConnected || !proxy.parentElement) return;
  const list = proxy.parentElement as HTMLElement;
  const win = doc.defaultView;
  // Scroll-free preview mode reserves the bottom gap with a sibling spacer
  // outside the scroll container (see libraryTabDrop.ts). When present, the
  // release must animate/swap that spacer instead of list padding so the list
  // never gains a scrollbar or drag-autoscroll range.
  const spacer =
    (list.parentElement?.querySelector(
      `:scope > .${LIBRARY_DROP_SPACER_CLASS}`,
    ) as HTMLElement | null) ?? null;
  let spacerCleaned = false;
  const cleanupSpacerMode = () => {
    if (spacerCleaned) return;
    spacerCleaned = true;
    // Keep the persistent spacer node mounted for the next preview session.
    // If it is still expanded, a newer drag already owns it: leave both the
    // gap and its scroll-free override untouched.
    const currentHeight = spacer
      ? parseFloat(win?.getComputedStyle(spacer)?.height || "0") || 0
      : 0;
    if (currentHeight >= 0.5) return;
    if (spacer) {
      spacer.style.removeProperty("transition");
      spacer.style.height = "0px";
    }
    if (list.isConnected) {
      list.classList.remove(LIBRARY_SCROLL_FREE_CLASS);
    }
  };

  // Measure pre-reset computed box BEFORE removing the collapsed classes.
  const cs0 = win ? win.getComputedStyle(proxy) : null;
  const startH = cs0 ? parseFloat(cs0.height) || 0 : 0;
  const startMT = cs0 ? parseFloat(cs0.marginTop) || 0 : 0;
  const startMB = cs0 ? parseFloat(cs0.marginBottom) || 0 : 0;

  const rows = Array.from(
    list.querySelectorAll(
      `:scope > .vertical-tabs-home-btn:not([${SOURCE_PROXY_ATTR}])`,
    ),
  ) as HTMLElement[];
  const sample =
    rows.find((el) => !el.classList.contains("vt-drag-source-collapsed")) ??
    rows[0] ??
    null;
  const cs = sample && win ? win.getComputedStyle(sample) : null;
  const mt = cs ? parseFloat(cs.marginTop) || 4 : 4;
  const mb = cs ? parseFloat(cs.marginBottom) || 4 : 4;
  const ml = cs?.marginLeft || "4px";
  const mr = cs?.marginRight || "4px";
  const targetH = round2(c.sourceRect.height);

  // Common proxy reset (keeps height/margins on inline `!important` styles),
  // immediately pinning the initial box footprint so NO layout read below can
  // ever observe a transient un-collapsed / natural-margin intermediate box.
  proxy.classList.remove(
    "vt-drag-source-collapsed",
    "vt-library-source-collapsed",
    "vt-drop-preview-shift",
    "drag-over",
  );
  proxy.classList.add(RETURN_SLOT_CLASS);
  proxy.style.removeProperty("--vt-drop-shift-y");
  proxy.style.removeProperty("--vt-ripple-delay");
  proxy.style.setProperty("box-sizing", "border-box", "important");
  proxy.style.setProperty("min-height", "0px", "important");
  proxy.style.setProperty("padding-top", "0px", "important");
  proxy.style.setProperty("padding-bottom", "0px", "important");
  proxy.style.setProperty("border-width", "0px", "important");
  proxy.style.setProperty("background", "transparent", "important");
  proxy.style.setProperty("box-shadow", "none", "important");
  proxy.style.setProperty("outline", "none", "important");
  proxy.style.setProperty("overflow", "hidden", "important");
  proxy.style.setProperty("margin-left", ml, "important");
  proxy.style.setProperty("margin-right", mr, "important");
  proxy.style.setProperty("margin-top", `${startMT}px`, "important");
  proxy.style.setProperty("margin-bottom", `${startMB}px`, "important");
  proxy.style.setProperty("opacity", "0", "important");
  proxy.style.setProperty("visibility", "visible", "important");
  proxy.style.setProperty("transition", "none", "important");
  proxy.style.setProperty("transform", "none", "important");
  proxy.style.setProperty("height", `${startH}px`, "important");
  proxy.style.setProperty("pointer-events", "none", "important");

  // Commit pre-release footprint and read its exact border-box origin.
  void proxy.offsetHeight;
  const prStart = proxy.getBoundingClientRect();

  if (!isLand) {
    // CANCEL: smooth height growth from current computed box, no layout pop.
    c.staticTargetRect = {
      left: prStart.left,
      top: prStart.top + (mt - startMT),
    };
    state.dropTargetRect = {
      left: prStart.left,
      top: c.staticTargetRect.top,
      width: c.sourceRect.width,
      height: c.sourceRect.height,
    };

    // Restore bottom reservation with its normal CSS ease-out transition so it
    // shrinks concurrently with the placeholder height growth (never both
    // fully open at once). In scroll-free mode the reservation is the external
    // spacer, never list padding (no scrollbar / autoscroll).
    if (spacer) {
      spacer.style.removeProperty("transition");
      spacer.style.height = "0px";
    } else if (state.librarySavedPaddingBottom) {
      list.style.paddingBottom = state.librarySavedPaddingBottom;
    } else {
      list.style.removeProperty("padding-bottom");
    }

    proxy.style.setProperty(
      "transition",
      "height 0.25s cubic-bezier(0.22, 1, 0.36, 1), margin-top 0.25s cubic-bezier(0.22, 1, 0.36, 1), margin-bottom 0.25s cubic-bezier(0.22, 1, 0.36, 1)",
      "important",
    );
    proxy.style.setProperty("margin-top", `${mt}px`, "important");
    proxy.style.setProperty("margin-bottom", `${mb}px`, "important");
    proxy.style.setProperty("height", `${targetH}px`, "important");

    for (const row of Array.from<HTMLElement>(
      list.querySelectorAll(":scope > .vt-drop-preview-shift"),
    )) {
      row.classList.remove("vt-drop-preview-shift");
      (row as HTMLElement).style.removeProperty("--vt-drop-shift-y");
      (row as HTMLElement).style.removeProperty("--vt-ripple-delay");
    }
    if (spacer) {
      const cleanupTimer = win?.setTimeout(cleanupSpacerMode, 280);
      if (cleanupTimer !== undefined) state.timers.push(cleanupTimer);
      state.returnLayoutRestores.push(cleanupSpacerMode);
    }
    return;
  }

  // LAND: stationary one-row box + atomic padding-bottom swap + sibling FLIP.
  const siblings = rows
    .filter((el) => el !== proxy)
    .map((el) => ({
      el,
      beforeTop: el.getBoundingClientRect().top,
      savedTransition: el.style.getPropertyValue("transition"),
      savedTransitionPriority: el.style.getPropertyPriority("transition"),
      savedTransform: el.style.getPropertyValue("transform"),
      savedTransformPriority: el.style.getPropertyPriority("transform"),
    }));

  const anchorId = state.libraryLandAnchorId;
  let anchor: HTMLElement | null = null;
  if (anchorId) {
    anchor = siblings.find((s) => s.el.dataset.tabId === anchorId)?.el ?? null;
  }
  if (anchor) {
    list.insertBefore(proxy, anchor);
  } else {
    list.appendChild(proxy);
  }

  const savedListTransition = list.style.getPropertyValue("transition");
  const savedListTransitionPriority =
    list.style.getPropertyPriority("transition");
  const savedSpacerTransition = spacer
    ? {
        value: spacer.style.getPropertyValue("transition"),
        priority: spacer.style.getPropertyPriority("transition"),
      }
    : null;
  list.style.setProperty("transition", "none", "important");
  if (spacer) {
    // Collapse the external reservation in the same atomic commit as the
    // pinned proxy + cleared preview shifts, so total height stays constant.
    spacer.style.setProperty("transition", "none", "important");
    spacer.style.height = "0px";
    list.style.removeProperty("padding-bottom");
  } else if (state.librarySavedPaddingBottom) {
    list.style.paddingBottom = state.librarySavedPaddingBottom;
  } else {
    list.style.removeProperty("padding-bottom");
  }

  proxy.style.setProperty("margin-top", `${mt}px`, "important");
  proxy.style.setProperty("margin-bottom", `${mb}px`, "important");
  proxy.style.setProperty("transition", "none", "important");
  proxy.style.setProperty("height", `${targetH}px`, "important");

  for (const s of siblings) {
    s.el.classList.remove("vt-drop-preview-shift");
    s.el.style.removeProperty("--vt-drop-shift-y");
    s.el.style.removeProperty("--vt-ripple-delay");
    s.el.style.setProperty("transition", "none", "important");
    s.el.style.setProperty("transform", "none", "important");
  }
  void list.offsetHeight;

  if (savedListTransition) {
    list.style.setProperty(
      "transition",
      savedListTransition,
      savedListTransitionPriority,
    );
  } else {
    list.style.removeProperty("transition");
  }
  if (spacer) {
    if (savedSpacerTransition?.value) {
      spacer.style.setProperty(
        "transition",
        savedSpacerTransition.value,
        savedSpacerTransition.priority,
      );
    } else {
      spacer.style.removeProperty("transition");
    }
  }

  const compensated: typeof siblings = [];
  for (const s of siblings) {
    const layoutTop = s.el.getBoundingClientRect().top;
    const offsetY = s.beforeTop - layoutTop;
    if (Math.abs(offsetY) > 0.05) {
      s.el.style.setProperty(
        "transform",
        `translate3d(0px, ${round2(offsetY)}px, 0)`,
        "important",
      );
      compensated.push(s);
    }
  }

  void list.offsetHeight;

  const restoreAll = () => {
    for (const s of siblings) {
      if (!s.el.isConnected) continue;
      if (s.savedTransition) {
        s.el.style.setProperty(
          "transition",
          s.savedTransition,
          s.savedTransitionPriority,
        );
      } else {
        s.el.style.removeProperty("transition");
      }
      if (s.savedTransform) {
        s.el.style.setProperty(
          "transform",
          s.savedTransform,
          s.savedTransformPriority,
        );
      } else {
        s.el.style.removeProperty("transform");
      }
    }
  };
  state.returnLayoutRestores.push(restoreAll);

  for (const s of compensated) {
    s.el.style.setProperty(
      "transition",
      "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)",
      "important",
    );
    s.el.style.setProperty(
      "transform",
      "translate3d(0px, 0px, 0)",
      "important",
    );
  }

  const cleanupTimer = win?.setTimeout(() => {
    restoreAll();
    const idx = state.returnLayoutRestores.indexOf(restoreAll);
    if (idx >= 0) state.returnLayoutRestores.splice(idx, 1);
  }, 260);
  if (cleanupTimer !== undefined) state.timers.push(cleanupTimer);

  if (spacer) {
    const spacerCleanupTimer = win?.setTimeout(cleanupSpacerMode, 260);
    if (spacerCleanupTimer !== undefined) {
      state.timers.push(spacerCleanupTimer);
    }
    state.returnLayoutRestores.push(cleanupSpacerMode);
  }

  const pr = proxy.getBoundingClientRect();
  state.dropTargetRect = {
    left: pr.left,
    top: pr.top,
    width: c.sourceRect.width,
    height: c.sourceRect.height,
  };
}

/**
 * Record the library land anchor (row tabId to insert before, or null for end)
 * and the list's original inline padding-bottom before pinning the slot.
 */
export function setLibraryFloatDropTarget(
  doc: Document,
  anchorTabId: string | null | undefined,
  savedPaddingBottom: string,
): void {
  const state = getState(doc);
  if (!state || state.finishing || state.kind !== "library") return;
  state.libraryLandAnchorId = anchorTabId;
  state.librarySavedPaddingBottom = savedPaddingBottom;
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
  // The category gap indicator is a real DOM child (not a pseudo-element):
  // remove it now that the contracting exit clone carries its exit visual, so
  // it never lingers at full opacity underneath the flight.
  if (state.kind === "category") {
    doc
      .querySelectorAll(".vertical-tabs-category-gap-indicator")
      .forEach((el: Element) => el.remove());
  }
  // Item LAND: render the committed (new-order) data SYNCHRONOUSLY right now,
  // BEFORE pinning the render hold and while isFloatDragActive(doc) is still
  // true (STATE_KEY still set). Fresh real rows now exist at their exact final
  // slots; release cascades are skipped underneath the flying card and a
  // previously-collapsed drop target is kept open via the built-in
  // expandCategoryForDropFlight/collapseCategoryAfterDropFlight path.
  if (state.kind === "item" && outcome === "land") {
    try {
      (doc as any).__verticalTabsRenderSyncNow?.();
    } catch {
      // Fall back to existing preview geometry if synchronous render fails.
    }
  }
  state.finishing = true;
  // If the user releases within the items-fold window, return the real items
  // to the source wrapper right away so slot pinning / cancel / handoff see
  // the complete wrapper contents and release stays exactly as before.
  if (state.kind === "category") {
    for (const c of state.cards) finishCategorySkirt(c);
  }
  // Hold sidebar DOM rebuilds across the whole category return/landing flight:
  // `endCategoryDragSourceStateOnly` in dragend clears getCategoryDragSource()
  // (which otherwise unlocks isDragRenderLocked), so without this hold a parked
  // render or async saveData's data-changed rebuilds innerHTML mid-flight and
  // destroys the stationary placeholder before the header arrives.
  if (state.kind === "category" || state.kind === "item") {
    setCategoryHandoffRenderHold(doc, true);
  }

  detachListeners(doc, state);
  const win = doc.defaultView;
  if (win && state.rafId !== null) {
    win.cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  state.canvas?.remove();
  doc.documentElement?.classList.remove(FLOAT_CURSOR_CLASS);

  // Category LAND: synchronously place the source wrapper at its new DOM
  // position as a stationary 1-header placeholder so the target gap survives
  // until the header arrives (independent of async save/load render timing).
  // Category CANCEL: pin an IMMUTABLE return placeholder at the ORIGINAL slot
  // with sibling FLIP precompensation (same feel as item invalid-drop cancel).
  if (state.kind === "category" && outcome === "land") {
    for (const c of state.cards) {
      if (c.isOriginalNode) prepareCategoryLandingSlot(doc, c, state);
    }
  }
  if (state.kind === "category" && outcome === "cancel") {
    for (const c of state.cards) {
      if (c.isOriginalNode) pinCategoryReturnSlot(doc, c, state);
    }
  }
  // Cancel return: pin an IMMUTABLE final-height slot + precompensate sibling
  // rows (zero visual jump, zero moving target, no 90ms correction timer).
  if (state.kind === "item" && outcome === "cancel") {
    const multiTargets = takeMultiCancelTargets(doc);
    for (const c of state.cards) {
      if (c.isOriginalNode) pinStaticReturnSlot(doc, c, state);
      // Multi-tab cancel: EVERY selected row restores its height placeholder at
      // release and every card (grabbed row + clones, including the 4th+ hidden
      // flight layers) flies back to its own final original slot. The rects
      // were captured before the restore animation started; without them the
      // collapsed rows all share the same top and cards would land wrong.
      const pinned = multiTargets?.[c.tabId];
      if (pinned) c.staticTargetRect = { left: pinned.left, top: pinned.top };
    }
  }
  // Library land AND cancel both pin a stationary blank placeholder on the
  // release frame so it stays put until the flying card arrives.
  if (state.kind === "library") {
    for (const c of state.cards) {
      if (c.isOriginalNode)
        pinLibrarySlotBox(doc, c, state, outcome === "land");
    }
  }

  // Keep STATE_KEY set until handoff is 100% complete so isFloatDragActive(doc)
  // suppresses legacy release animations for every render during flight.
  const cleanupAll = () => {
    if (state.finishedAll) return;
    state.finishedAll = true;
    doc.removeEventListener("vertical-tabs:rendered", onRenderedDuringFlight);
    clearStateTimers(doc, state);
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
    if (state.kind === "category" || state.kind === "item") {
      // Release the render hold BEFORE onComplete.
      setCategoryHandoffRenderHold(doc, false);
      if (outcome === "land") {
        // The DOM already landed in the new order (item LAND rendered it
        // synchronously at release; category LAND moved the pinned wrapper to
        // its exact post-reorder DOM slot). Swallow the deferred render parked
        // during flight so onComplete's flushDeferredRender does NOT rebuild
        // innerHTML one frame later — which used to make item rows pop back to
        // their old slot or instantly wipe the just-started category unfold
        // animation. Any later persist data-changed render still runs normally.
        takeDeferredRender(doc);
      }
    }
    if (state.debug && win) {
      const report = buildDragDebugReport(state.debug, state.kind);
      (win as any).__vtDragDebugReport = report;
      try {
        win.console?.info(
          "[vt-drag-debug] drag/dragover interval & delta report",
          report,
        );
      } catch {
        // Ignore console errors.
      }
    }
    if (onComplete) {
      try {
        onComplete();
      } catch {
        // Ignore callback errors; cleanup is already done.
      }
    }
    // Deferred post-flight work (e.g. folding a collapsed category only
    // AFTER the dropped tab has landed inside it). Runs with the float state
    // cleared so callers see the settled DOM.
    flushAfterFloatDrag(doc);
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

  const hiddenRows = new Set<HTMLElement>();

  const computeTargetFor = (c: FloatCardLayer): TargetEntry => {
    // Pinned placeholder slot (category land/cancel or item cancel): fixed
    // static target, never moves during the flight.
    if (c.staticTargetRect) {
      return {
        rect: { ...c.staticTargetRect },
        row: null,
      };
    }
    // Library land: the pinned proxy box itself is the stationary placeholder
    // and the exact landing target (tracks any native-order sync adjustment).
    if (
      state.kind === "library" &&
      outcome === "land" &&
      c.proxy?.isConnected
    ) {
      const pr = c.proxy.getBoundingClientRect();
      return { rect: { left: pr.left, top: pr.top }, row: null };
    }
    const realRow = findRealRowForTab(doc, state.kind, c.tabId);
    if (realRow) {
      normalizeTargetRowForMeasurement(realRow);
      const r = realRow.getBoundingClientRect();
      return {
        rect: { left: r.left, top: r.top },
        row: realRow,
      };
    }
    // Before any mid-flight render rebuilds DOM, the stationary landing
    // placeholder wrapper itself (in its new DOM position) is the exact live
    // target box — it occupies the future header's position in flow.
    if (
      state.kind === "category" &&
      outcome === "land" &&
      c.categoryWrapper?.isConnected
    ) {
      const wr = c.categoryWrapper.getBoundingClientRect();
      return {
        rect: { left: wr.left, top: wr.top },
        row: null,
      };
    }
    if (outcome === "land" && state.dropTargetRect) {
      const base = state.dropTargetRect;
      return { rect: { left: base.left, top: base.top }, row: null };
    }
    if (state.kind === "category" && c.categoryWrapper?.isConnected) {
      if (outcome === "cancel") {
        normalizeSourceCategoryWrapper(c.categoryWrapper, c);
      }
      const wr = c.categoryWrapper.getBoundingClientRect();
      return {
        rect: { left: wr.left, top: wr.top },
        row: null,
      };
    }
    return {
      rect: { left: c.sourceRect.left, top: c.sourceRect.top },
      row: null,
    };
  };

  const initialTargetRectFor = (
    c: FloatCardLayer,
  ): { left: number; top: number } => {
    if (c.staticTargetRect) {
      return { ...c.staticTargetRect };
    }
    if (state.kind === "library" && outcome === "land") {
      return computeTargetFor(c).rect;
    }
    if (outcome === "land" && state.dropTargetRect) {
      return { left: state.dropTargetRect.left, top: state.dropTargetRect.top };
    }
    return computeTargetFor(c).rect;
  };

  /**
   * Update spring targets + hide target rows ONLY. Never writes card
   * style.transform or CSS transition — velocity continuity is untouched.
   */
  const refreshTargets = (updateRects = true) => {
    if (state.finishedAll) return;
    for (const row of hiddenRows) {
      if (!row.isConnected) hiddenRows.delete(row);
    }
    for (const c of liveCards) {
      const prev = state.targets[c.layer];
      const t = computeTargetFor(c);
      const nextRow = t.row || (prev?.row?.isConnected ? prev.row : null);
      const rect = c.staticTargetRect
        ? { ...c.staticTargetRect }
        : updateRects
          ? nextRow && !t.row
            ? (() => {
                const rr = nextRow.getBoundingClientRect();
                return { left: rr.left, top: rr.top };
              })()
            : t.rect
          : prev?.rect
            ? { ...prev.rect }
            : initialTargetRectFor(c);
      state.targets[c.layer] = {
        rect,
        row: nextRow,
      };
      c.targetRow = nextRow;
      if (nextRow && nextRow.isConnected) {
        nextRow.style.visibility = "hidden";
        nextRow.setAttribute(HIDDEN_ROW_ATTR, "1");
        hiddenRows.add(nextRow);
      }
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
      // Category slots are pinned directly on the wrapper itself (no separate
      // proxy row): hand the header straight back into that pinned wrapper.
      const preferProxy =
        c.proxy?.isConnected &&
        (outcome === "cancel" || state.kind === "library");
      const latestTarget =
        preferProxy || c.staticTargetRect
          ? null
          : findRealRowForTab(doc, state.kind, c.tabId);
      const finalRow =
        latestTarget ||
        (!preferProxy &&
        !c.staticTargetRect &&
        state.targets[c.layer]?.row &&
        state.targets[c.layer].row!.isConnected
          ? state.targets[c.layer].row
          : null);
      placeOriginalRowBack(
        doc,
        c,
        finalRow,
        state.kind,
        state.kind === "category",
      );
      return;
    }

    // Decorative stack clone: remove it and reveal its real row.
    const targetRow = findRealRowForTab(doc, state.kind, c.tabId);
    if (targetRow && targetRow.hasAttribute(HIDDEN_ROW_ATTR)) {
      targetRow.style.removeProperty("visibility");
      targetRow.removeAttribute(HIDDEN_ROW_ATTR);
      hiddenRows.delete(targetRow);
    }
    c.el.remove();
  };

  const finishAllLayers = () => {
    for (const c of liveCards) finishLayer(c);
    cleanupAll();
  };

  // Synchronous immediate launch — no waiting for vertical-tabs:rendered and
  // no launch timers. Position follows cubic ease-out; near arrival ONLY the
  // surface (bg/shadow/outline alpha) fades out with ease-out down to 0 on the
  // exact arrival frame while text/icons remain opacity 1 the whole flight.
  const flightTracks = new Map<
    number,
    {
      startX: number;
      startY: number;
      targetX: number;
      targetY: number;
      baseSurfaceAlpha: number;
    }
  >();

  const launchFlight = () => {
    if (state.flightLaunched || state.finishedAll || !win) return;
    state.flightLaunched = true;
    doc.addEventListener("vertical-tabs:rendered", onRenderedDuringFlight);

    // Seed targets with dropTargetRect / staticTargetRect (preserve first-frame
    // rect while still finding & hiding real target rows underneath).
    for (const c of liveCards) {
      state.targets[c.layer] = {
        rect: initialTargetRectFor(c),
        row: null,
      };
    }
    refreshTargets(false);

    for (const c of liveCards) {
      if (!c.el.isConnected) continue;
      const card = c.el;
      const target = state.targets[c.layer]?.rect || {
        left: c.posX,
        top: c.posY,
      };
      card.style.pointerEvents = "none";
      card.style.transition = "none";
      card.style.opacity = "1";
      if (c.layer >= MAX_STACK_CARDS) {
        // Reveal hidden flight-only layers at the release position so every
        // selected tab (including the 4th+) visibly flies to its target.
        card.style.visibility = "visible";
      }
      c.posScale = 1;
      card.style.transform = `translate3d(${round2(c.posX)}px, ${round2(c.posY)}px, 0) scale(1)`;
      c.flightStarted = true;
      flightTracks.set(c.layer, {
        startX: c.posX,
        startY: c.posY,
        targetX: target.left,
        targetY: target.top,
        baseSurfaceAlpha: c.surfaceAlpha,
      });
    }

    const flightStartMs = win.performance?.now() ?? Date.now();
    state.lastTickMs = flightStartMs;

    const flightTick = (ts?: number) => {
      if (state.finishedAll || (doc as any)[STATE_KEY] !== state) return;
      const now = ts ?? win.performance?.now() ?? Date.now();
      state.lastTickMs = now;
      if (state.debug) {
        if (state.debug.lastRafMs > 0) {
          state.debug.rafIntervals.push(now - state.debug.lastRafMs);
        }
        state.debug.lastRafMs = now;
      }

      const elapsed = Math.max(0, now - flightStartMs);
      const eased = computeFlightProgress(elapsed);
      const surfaceFadeFactor = computeFlightOpacity(elapsed);

      // Periodic target correction from the live target row's natural rect:
      // only updates state.targets (rebased below with zero position jump).
      if (outcome === "land") {
        let needRefresh = false;
        for (const c of liveCards) {
          if (c.completed) continue;
          if (state.kind === "library" && c.proxy && c.proxy.isConnected) {
            const r = c.proxy.getBoundingClientRect();
            state.targets[c.layer].rect = { left: r.left, top: r.top };
          } else if (c.targetRow && c.targetRow.isConnected) {
            const r = c.targetRow.getBoundingClientRect();
            state.targets[c.layer].rect = { left: r.left, top: r.top };
          } else {
            needRefresh = true;
          }
        }
        if (needRefresh) refreshTargets(true);
      }

      for (const c of liveCards) {
        if (c.completed) continue;
        let track = flightTracks.get(c.layer);
        if (!track) {
          track = {
            startX: c.posX,
            startY: c.posY,
            targetX: c.posX,
            targetY: c.posY,
            baseSurfaceAlpha: c.surfaceAlpha,
          };
          flightTracks.set(c.layer, track);
        }
        const target = state.targets[c.layer]?.rect || {
          left: track.targetX,
          top: track.targetY,
        };
        if (
          eased < 1 &&
          (Math.abs(target.left - track.targetX) > 0.05 ||
            Math.abs(target.top - track.targetY) > 0.05)
        ) {
          const curPos = computeFlightPosition(
            track.startX,
            track.startY,
            track.targetX,
            track.targetY,
            eased,
          );
          const rebased = rebaseFlightOrigin(
            curPos.x,
            curPos.y,
            target.left,
            target.top,
            eased,
          );
          track.startX = rebased.startX;
          track.startY = rebased.startY;
        }
        track.targetX = target.left;
        track.targetY = target.top;

        const pos = computeFlightPosition(
          track.startX,
          track.startY,
          track.targetX,
          track.targetY,
          eased,
        );
        c.posX = pos.x;
        c.posY = pos.y;
        if (c.el.isConnected) {
          c.el.style.transform = `translate3d(${round2(c.posX)}px, ${round2(c.posY)}px, 0) scale(1)`;
          applyCardSurfaceAlpha(c, track.baseSurfaceAlpha * surfaceFadeFactor);
        }
      }

      // At elapsed >= duration the curve is at the exact target and surface
      // alpha is exactly 0 (text opacity 1); handoff inside THIS rAF turn.
      if (elapsed >= FLOAT_FLIGHT_EASE_OUT_MS) {
        finishAllLayers();
        return;
      }
      state.rafId = win.requestAnimationFrame(flightTick);
    };

    const safetyTimer = win.setTimeout(finishAllLayers, HANDOFF_SAFETY_MS);
    if (safetyTimer !== undefined) state.timers.push(safetyTimer);
    state.rafId = win.requestAnimationFrame(flightTick);
  };

  function onRenderedDuringFlight() {
    // Fresh render replaced sidebar DOM — re-resolve flight targets & hide new
    // target rows. Never touches card style.transform or CSS transition.
    refreshTargets(true);
  }

  launchFlight();
}

/** Immediate teardown (init / destroy / plugin disable). */
export function removeFloatDragImmediate(doc: Document): void {
  setCategoryHandoffRenderHold(doc, false);
  delete (doc as any)[AFTER_FLOAT_DRAG_KEY];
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
      finishCategorySkirt(c);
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

/**
 * Build an unmounted card template for a drag that may cross into ANOTHER main
 * window. Must be called in the SOURCE window's dragstart CAPTURE phase, before
 * `startFloatDrag` turns `sourceRow` into the floating node (so rect and
 * computed styles reflect the pristine sidebar row). The returned element is
 * never attached to the source DOM; the target window mounts its own copy via
 * `targetDoc.importNode(template, true)` (HTML5 DnD events only fire in the
 * source document, and a fixed node in the source DOM would be clipped at the
 * OS window boundary once the cursor enters the target window).
 */
export function createCrossWindowCardTemplate(
  doc: Document,
  sourceRow: HTMLElement,
  kind: FloatKind,
  layer = 0,
): {
  template: HTMLElement;
  width: number;
  height: number;
  grabRectLeft: number;
  grabRectTop: number;
} {
  const rect = sourceRow.getBoundingClientRect();
  const card = buildDecorativeClone(doc, sourceRow, rect, layer);
  const wrapper =
    kind === "category"
      ? (sourceRow.closest(".vertical-tabs-category") as HTMLElement | null)
      : null;
  const bgOverride =
    kind === "category"
      ? computeCategoryCardBackground(doc, wrapper)
      : computeItemCardBackgroundOverride(
          sourceRow.classList.contains("active"),
          isDarkMode(doc),
        );
  if (kind === "category") {
    card.classList.add("vt-drag-float-category");
  }
  if (bgOverride) card.style.setProperty(FLOAT_CARD_BG_VAR, bgOverride);
  card.style.left = "0px";
  card.style.top = "0px";
  card.style.position = "fixed";
  card.style.opacity = "1";
  card.style.visibility = "visible";
  card.style.transition = "none";
  card.style.transform = "none";
  card.style.pointerEvents = "none";
  return {
    template: card,
    width: rect.width,
    height: rect.height,
    grabRectLeft: rect.left,
    grabRectTop: rect.top,
  };
}

/**
 * Temporarily hide / re-show window A's active native float cards (and an
 * expanded category's items skirt) without tearing down its float state.
 *
 * Used while an HTML5 drag has moved into ANOTHER main window B: A's native
 * float card would otherwise freeze at its last position inside A and remain
 * visible there alongside B's own following card. Hiding via CSS `visibility`
 * keeps the drag source node connected and laid out so Gecko still delivers
 * `drag` / `dragend` to it, and A's local cancel-flight can resume seamlessly.
 */
export function setFloatDragCardHidden(doc: Document, hidden: boolean): void {
  const state = getState(doc);
  if (!state || state.finishing) return;
  for (const c of state.cards) {
    if (c.el.isConnected) {
      if (hidden) {
        c.el.style.visibility = "hidden";
      } else if (c.layer < MAX_STACK_CARDS) {
        c.el.style.visibility = "visible";
      }
    }
    const skirtPanel = c.categorySkirt?.panel;
    if (skirtPanel && skirtPanel.isConnected) {
      skirtPanel.style.visibility = hidden ? "hidden" : "visible";
    }
  }
}

export interface CrossWindowCardFlightLayer {
  card: HTMLElement;
  startX: number;
  startY: number;
  fallbackRect: { left: number; top: number; width?: number };
  resolveTargetRow?: () => HTMLElement | null;
}

export interface CrossWindowCardFlightOptions {
  /** Current card border-box top-left in target window client coordinates. */
  startX: number;
  startY: number;
  /** Stationary slot rect computed from the active preview at drop release. */
  fallbackRect: { left: number; top: number; width?: number };
  kind: FloatKind;
  /**
   * Optional live lookup of the freshly inserted/moved target row in B. Once
   * present, its live rect drives the flight (smoothly rebased) and the row is
   * hidden underneath the flying card until arrival — identical to local land.
   */
  resolveTargetRow?: () => HTMLElement | null;
  /** Extra stack layers (multi-select item drag) flying alongside the top card. */
  additionalLayers?: CrossWindowCardFlightLayer[];
  /**
   * Resolves once target B's tab transfer + layout commit have rendered the real
   * rows. Until BOTH the flight has arrived AND this promise has settled, the
   * card PARKS at the target slot (never vanishes early into an empty slot).
   */
  commitReady?: Promise<void>;
  /** Runs exactly once after clone cards are removed and target rows restored. */
  onFinish?: () => void;
}

/**
 * Fly target window cross-window clone cards (1 top card + optional multi-drag
 * stack layers) from the release point into their destination slots using the
 * local release-flight curve (`FLOAT_FLIGHT_EASE_OUT_MS` cubic ease-out) while
 * keeping the card surface solid so the card visibly moves into the slot:
 * 1. Card flies from its current cursor position to the target slot rect (or
 *    the live target row once commit renders it).
 * 2. On arrival it PARKS at that slot if async tab transfer / persistence is
 *    still running — it is NEVER removed early while the real row is missing.
 * 3. Once BOTH flight and commit are done, in ONE pre-paint turn: real rows are
 *    unhidden and clone cards are removed (zero blank frame, zero double text).
 * Runs even when `prefers-reduced-motion` is set: cross-window release landing
 * is the primary visual handoff and must not collapse into an instant vanish.
 *
 * Returns an immediate-finish handle (safe to call multiple times): removes
 * all clone cards, restores every hidden target row and calls `onFinish`.
 */
export function flyCrossWindowCardToTarget(
  doc: Document,
  card: HTMLElement,
  options: CrossWindowCardFlightOptions,
): () => void {
  const win = doc.defaultView;

  const layerInputs: CrossWindowCardFlightLayer[] = [
    {
      card,
      startX: options.startX,
      startY: options.startY,
      fallbackRect: options.fallbackRect,
      resolveTargetRow: options.resolveTargetRow,
    },
    ...(options.additionalLayers || []),
  ];

  const surfaces = new Map<HTMLElement, CardSurfacePaint | null>();
  for (const l of layerInputs) {
    surfaces.set(
      l.card,
      win && l.card ? captureCardSurface(win, l.card) : null,
    );
  }

  const hiddenRows = new Set<HTMLElement>();
  let done = false;
  let flightDone = false;
  let commitDone = !options.commitReady;
  let rafId: number | null = null;
  let safetyTimer: number | undefined;

  const unhideRow = (row: HTMLElement) => {
    if (row.hasAttribute(HIDDEN_ROW_ATTR)) {
      row.style.removeProperty("visibility");
      row.removeAttribute(HIDDEN_ROW_ATTR);
    }
  };

  const finishNow = (force: boolean) => {
    if (done) return;
    if (!force && (!flightDone || !commitDone)) return;
    done = true;
    if (win) {
      if (rafId !== null) win.cancelAnimationFrame(rafId);
      rafId = null;
      if (safetyTimer !== undefined) win.clearTimeout(safetyTimer);
      safetyTimer = undefined;
    }
    for (const row of hiddenRows) unhideRow(row);
    hiddenRows.clear();
    unhideMarkedRows(doc);
    for (const l of layerInputs) l.card?.remove();
    try {
      options.onFinish?.();
    } catch {
      // Finish callback must never leave cleanup half-done.
    }
  };

  const finishHandle = () => finishNow(true);

  if (!win || !card?.isConnected) {
    finishNow(true);
    return finishHandle;
  }

  const startWidthByCard = new Map<HTMLElement, number>();
  for (const l of layerInputs) {
    const inlineW = Number.parseFloat(l.card?.style.width || "");
    const measuredW =
      l.card?.offsetWidth || l.card?.getBoundingClientRect().width || 0;
    startWidthByCard.set(l.card, inlineW > 0 ? inlineW : measuredW || 1);
  }

  const layers = layerInputs
    .filter((l) => l.card)
    .map((l) => {
      const startWidth = startWidthByCard.get(l.card) || 1;
      const targetWidth =
        l.fallbackRect.width && l.fallbackRect.width > 0
          ? l.fallbackRect.width
          : startWidth;
      return {
        ...l,
        track: {
          startX: l.startX,
          startY: l.startY,
          targetX: l.fallbackRect.left,
          targetY: l.fallbackRect.top,
          startWidth,
          targetWidth,
        },
      };
    });

  for (const l of layers) {
    l.card.style.pointerEvents = "none";
    l.card.style.transition = "none";
    l.card.style.opacity = "1";
    l.card.style.visibility = "visible";
    // Keep title/icon contents clipped inside the rounded rect as its width
    // smoothly adapts from source A's sidebar width to target B's width.
    l.card.style.overflow = "hidden";
  }

  /** Measure live target rows, hide them under the card and drop stale ones. */
  const resolveLayerTargets = (): Map<
    HTMLElement,
    { left: number; top: number; width: number }
  > => {
    const targets = new Map<
      HTMLElement,
      { left: number; top: number; width: number }
    >();
    const activeRows = new Set<HTMLElement>();
    for (const l of layers) {
      const fallbackW =
        l.fallbackRect.width && l.fallbackRect.width > 0
          ? l.fallbackRect.width
          : (startWidthByCard.get(l.card) ?? 1);
      let target = {
        left: l.fallbackRect.left,
        top: l.fallbackRect.top,
        width: fallbackW,
      };
      const row = l.resolveTargetRow?.() ?? null;
      if (row && row.isConnected && row !== l.card) {
        normalizeTargetRowForMeasurement(row);
        const r = row.getBoundingClientRect();
        target = {
          left: r.left,
          top: r.top,
          width: r.width > 0 ? r.width : fallbackW,
        };
        activeRows.add(row);
      }
      targets.set(l.card, target);
    }
    for (const row of Array.from(hiddenRows)) {
      if (!activeRows.has(row) || !row.isConnected) {
        unhideRow(row);
        hiddenRows.delete(row);
      }
    }
    for (const row of activeRows) {
      if (!row.hasAttribute(HIDDEN_ROW_ATTR)) {
        row.style.visibility = "hidden";
        row.setAttribute(HIDDEN_ROW_ATTR, "1");
      }
      hiddenRows.add(row);
    }
    return targets;
  };

  if (options.commitReady) {
    void options.commitReady.then(
      () => {
        commitDone = true;
        finishNow(false);
      },
      () => {
        commitDone = true;
        finishNow(false);
      },
    );
  }

  const flightStartMs = win.performance?.now() ?? Date.now();

  const flightTick = (ts?: number) => {
    if (done) return;
    const now = ts ?? win.performance?.now() ?? Date.now();
    const elapsed = Math.max(0, now - flightStartMs);
    const eased = computeFlightProgress(elapsed);
    const surfaceFadeFactor = computeFlightOpacity(elapsed);
    const targets = resolveLayerTargets();

    for (const l of layers) {
      const target = targets.get(l.card) ?? {
        left: l.fallbackRect.left,
        top: l.fallbackRect.top,
        width: l.track.targetWidth,
      };
      const track = l.track;
      let pos: { x: number; y: number };
      let width = track.targetWidth;

      if (elapsed < FLOAT_FLIGHT_EASE_OUT_MS) {
        if (
          Math.abs(target.left - track.targetX) > 0.05 ||
          Math.abs(target.top - track.targetY) > 0.05
        ) {
          const curPos = computeFlightPosition(
            track.startX,
            track.startY,
            track.targetX,
            track.targetY,
            eased,
          );
          const rebased = rebaseFlightOrigin(
            curPos.x,
            curPos.y,
            target.left,
            target.top,
            eased,
          );
          track.startX = rebased.startX;
          track.startY = rebased.startY;
        }
        track.targetX = target.left;
        track.targetY = target.top;
        pos = computeFlightPosition(
          track.startX,
          track.startY,
          track.targetX,
          track.targetY,
          eased,
        );

        // Smooth width adaptation with the same rebasing rule so the card's
        // current width never jumps when the live target row first appears.
        if (Math.abs(target.width - track.targetWidth) > 0.05) {
          const curW =
            track.startWidth + (track.targetWidth - track.startWidth) * eased;
          track.startWidth =
            eased < 0.999 ? (curW - target.width * eased) / (1 - eased) : curW;
        }
        track.targetWidth = target.width;
        width =
          track.startWidth + (track.targetWidth - track.startWidth) * eased;
      } else {
        // Arrived but commit still pending: PARK cleanly at the live target slot.
        flightDone = true;
        track.targetX = target.left;
        track.targetY = target.top;
        track.startWidth = target.width;
        track.targetWidth = target.width;
        pos = { x: target.left, y: target.top };
        width = target.width;
      }

      if (l.card.isConnected) {
        l.card.style.transform = `translate3d(${round2(pos.x)}px, ${round2(pos.y)}px, 0) scale(1)`;
        l.card.style.width = `${round2(Math.max(1, width))}px`;
        l.card.style.opacity = "1";
        const surface = surfaces.get(l.card);
        if (surface) {
          const p = computeSurfacePaintAtAlpha(
            surface,
            elapsed < FLOAT_FLIGHT_EASE_OUT_MS ? surfaceFadeFactor : 1,
            true,
          );
          l.card.style.backgroundColor = p.backgroundColor;
          l.card.style.boxShadow = p.boxShadow;
          l.card.style.outlineColor = p.outlineColor;
        }
      }
    }

    if (elapsed >= FLOAT_FLIGHT_EASE_OUT_MS) {
      flightDone = true;
      finishNow(false);
      if (done) return;
    }
    rafId = win.requestAnimationFrame(flightTick);
  };

  // Generous backstop: commit transfers must never cut the card off mid-landing,
  // only a truly stalled commit force-finishes the handoff cleanly.
  safetyTimer = win.setTimeout(() => finishNow(true), 5000);
  rafId = win.requestAnimationFrame(flightTick);
  return finishHandle;
}

/** Synchronous DOM reveal for a freshly committed category in target B. */
export type CrossWindowCategoryRevealFn = () => HTMLElement | null;

export interface CrossWindowCategoryHandoffOptions {
  startX: number;
  startY: number;
  /** Stationary one-header slot rect (and B's header width) in B. */
  fallbackRect: { left: number; top: number; width?: number };
  /** Whether the moved category was expanded before the drag (unfold items). */
  expandOnLand: boolean;
  /**
   * Transfers tabs + persists B's layout WITHOUT rebuilding B's DOM, then
   * resolves with a synchronous `reveal` callback that inserts the real
   * category wrapper at its final slot and returns it. `prepareTarget` runs
   * CONCURRENTLY with the 280ms card flight.
   */
  prepareTarget: () => Promise<CrossWindowCategoryRevealFn | null>;
  /** Invoked only if commit never settles within the safety window. */
  onFallback?: () => void;
}

/**
 * Cross-window whole-category landing, mirroring local `finishFloatDrag`
 * category handoff:
 * 1. Clone card flies from release point to the stationary gap slot on the exact
 *    local curve (background stays solid like the real header; only shadow and
 *    outline fade near arrival).
 * 2. If async tab transfer / persistence is still in flight when the card
 *    arrives, the card PARKS cleanly at the slot (never vanishes early).
 * 3. Once BOTH flight and commit are done, in ONE synchronous pre-paint turn:
 *    `reveal()` renders the real wrapper at that exact slot, the clone card is
 *    removed (zero blank frame, zero double text), any tiny pixel remainder is
 *    FLIP-corrected, and (for previously expanded categories) items smoothly
 *    unfold from 0 height via `toggleCategoryCollapseAnimated` just like a
 *    normal same-window drop.
 */
export function startCrossWindowCategoryHandoff(
  doc: Document,
  card: HTMLElement,
  options: CrossWindowCategoryHandoffOptions,
): { cancel: () => void } {
  const win = doc.defaultView;
  const surface: CardSurfacePaint | null = win
    ? captureCardSurface(win, card)
    : null;

  let done = false;
  let rafId: number | null = null;
  let safetyTimer: number | undefined;
  let flightDone = false;
  let commitDone = false;
  let revealFn: CrossWindowCategoryRevealFn | null = null;
  let lastX = options.startX;
  let lastY = options.startY;

  const clearTimers = () => {
    if (win) {
      if (rafId !== null) win.cancelAnimationFrame(rafId);
      rafId = null;
      if (safetyTimer !== undefined) win.clearTimeout(safetyTimer);
      safetyTimer = undefined;
    }
  };

  const applyUnfold = (
    wrapper: HTMLElement,
    cardVisual: { left: number; top: number },
  ) => {
    cleanFreshCategoryWrapperForLanding(wrapper);
    let items = wrapper.querySelector(
      ":scope > .vertical-tabs-items",
    ) as HTMLElement | null;
    if (options.expandOnLand && items) {
      // Exact local `placeOriginalRowBack` start state: commit collapsed items
      // at height 0 BEFORE first paint so siblings below stay at their gap
      // positions and the header never jumps.
      cancelCategoryCollapseAnimation(wrapper, { reset: true });
      wrapper.classList.add("collapsed");
      items.style.height = "0px";
    }
    card.remove();

    const header = wrapper.querySelector(
      ":scope > .vertical-tabs-category-header",
    ) as HTMLElement | null;
    if (header && win) {
      const naturalRect = header.getBoundingClientRect();
      const { dx, dy } = computeFlipDelta(cardVisual, naturalRect);
      if (Math.max(Math.abs(dx), Math.abs(dy)) > HANDOFF_FLIP_TOLERANCE_PX) {
        header.style.transition = "none";
        header.style.transformOrigin = "0 0";
        header.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        void header.offsetHeight;
        header.style.transition =
          "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)";
        header.style.transform = "none";
        win.setTimeout(() => {
          if (!header.isConnected) return;
          header.style.removeProperty("transition");
          header.style.removeProperty("transform");
          header.style.removeProperty("transform-origin");
        }, 240);
      }
    }

    // Start smooth items unfold on the now-live wrapper (synchronously, before
    // next paint, so 0px -> natural height animates on a single clean timeline).
    items = wrapper.querySelector(
      ":scope > .vertical-tabs-items",
    ) as HTMLElement | null;
    if (options.expandOnLand && items) {
      toggleCategoryCollapseAnimated(doc, wrapper);
    }
  };

  const finishHandoff = (force: boolean) => {
    if (done) return;
    if (!force && (!flightDone || !commitDone)) return;
    done = true;
    clearTimers();
    const cardVisual = card.isConnected
      ? (() => {
          const r = card.getBoundingClientRect();
          return { left: r.left, top: r.top };
        })()
      : { left: lastX, top: lastY };

    if (!revealFn) {
      // Commit failed or timed out: never leave a ghost card behind.
      card.remove();
      options.onFallback?.();
      return;
    }
    let wrapper: HTMLElement | null = null;
    try {
      wrapper = revealFn();
    } catch {
      wrapper = null;
    }
    if (wrapper && wrapper.isConnected) {
      applyUnfold(wrapper, cardVisual);
    } else {
      card.remove();
      options.onFallback?.();
    }
  };

  const cancel = () => {
    if (done) return;
    done = true;
    clearTimers();
    card.remove();
  };

  // Kick off async transfer + commit immediately (concurrently with flight).
  Promise.resolve()
    .then(() => options.prepareTarget())
    .then(
      (fn) => {
        if (done) return;
        revealFn = fn;
        commitDone = true;
        finishHandoff(false);
      },
      () => {
        if (done) return;
        revealFn = null;
        commitDone = true;
        finishHandoff(false);
      },
    );

  if (!win || !card.isConnected) {
    flightDone = true;
    finishHandoff(false);
    return { cancel };
  }

  card.style.pointerEvents = "none";
  card.style.transition = "none";
  card.style.opacity = "1";
  card.style.visibility = "visible";
  card.style.overflow = "hidden";

  const inlineCardW = Number.parseFloat(card.style.width);
  const startCardW =
    inlineCardW > 0
      ? inlineCardW
      : card.offsetWidth || card.getBoundingClientRect().width || 1;
  const targetCardW =
    options.fallbackRect.width && options.fallbackRect.width > 0
      ? options.fallbackRect.width
      : startCardW;

  safetyTimer = win.setTimeout(() => {
    finishHandoff(true);
  }, 4500);

  const flightStartMs = win.performance?.now() ?? Date.now();
  const track = {
    startX: options.startX,
    startY: options.startY,
    targetX: options.fallbackRect.left,
    targetY: options.fallbackRect.top,
  };

  const flightTick = (ts?: number) => {
    if (done || flightDone) return;
    const now = ts ?? win.performance?.now() ?? Date.now();
    const elapsed = Math.max(0, now - flightStartMs);
    const eased = computeFlightProgress(elapsed);
    const surfaceFadeFactor = computeFlightOpacity(elapsed);

    const pos = computeFlightPosition(
      track.startX,
      track.startY,
      track.targetX,
      track.targetY,
      eased,
    );
    lastX = pos.x;
    lastY = pos.y;

    if (card.isConnected) {
      card.style.transform = `translate3d(${round2(pos.x)}px, ${round2(pos.y)}px, 0) scale(1)`;
      card.style.width = `${round2(startCardW + (targetCardW - startCardW) * eased)}px`;
      if (surface) {
        const p = computeSurfacePaintAtAlpha(surface, surfaceFadeFactor, true);
        card.style.backgroundColor = p.backgroundColor;
        card.style.boxShadow = p.boxShadow;
        card.style.outlineColor = p.outlineColor;
      }
    }

    if (elapsed >= FLOAT_FLIGHT_EASE_OUT_MS) {
      // Park cleanly at the exact slot (solid header card, text at opacity 1)
      // until `prepareTarget` has finished; NEVER remove card early.
      lastX = track.targetX;
      lastY = track.targetY;
      if (card.isConnected) {
        card.style.transform = `translate3d(${round2(lastX)}px, ${round2(lastY)}px, 0) scale(1)`;
        card.style.width = `${round2(targetCardW)}px`;
        if (surface) {
          card.style.backgroundColor = surface.backgroundColor;
          card.style.boxShadow = "none";
          card.style.outlineColor = "transparent";
        }
      }
      flightDone = true;
      finishHandoff(false);
      return;
    }
    rafId = win.requestAnimationFrame(flightTick);
  };

  rafId = win.requestAnimationFrame(flightTick);
  return { cancel };
}
