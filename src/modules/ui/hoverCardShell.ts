/**
 * Shared hover card shell.
 *
 * ONE card element (#vertical-tabs-hover-card) is driven by both the item
 * hover card (hoverCard.ts) and the category hover card
 * (categoryHoverCard.ts). Because both render into the same element,
 * switching hover between a tab row and a category header MORPHS the card —
 * left/top/width/height transitions animate it to the new target while the
 * content is swapped in place — instead of two separate cards fading out
 * and in at unrelated spots.
 *
 * Morph discipline (immediate move + progressive two-stage content swap):
 * a switch starts gliding `left`/`top` toward the new target in the very same
 * frame with size locked (height excluded from transition), and renders the
 * new content into an offscreen staging card. Renderers build title/metadata
 * synchronously BEFORE their first `await` (preview image load/decode), so we
 * immediately CLONE that synchronous text into the visible card — content
 * follows the pointer on every row during a fast sweep instead of staying on
 * the previous tab until one row is hovered long enough for its image. Once
 * the full offscreen render (including figures) finishes, its final size and
 * anchor position are applied without restarting an unchanged glide: equal
 * height stays locked and never animates; a genuinely different height morphs
 * from current rendered geometry. Results from superseded hovers are dropped.
 *
 * Owner tracking ("item" | "category") lets each module act only when it
 * owns the card: render-invalidation retargets/hides only its own card, and
 * one module's hover-end never hides the other's card.
 *
 * The card is box-sizing: border-box — offset sizes include padding+border,
 * so pinning them back as style sizes is exact (with content-box the card
 * would grow by padding+border on every pin).
 */

import { getPopupColors, getPopupStyleSheet } from "../render/popupStyleUtils";
import { isDarkMode } from "../render/colorUtils";
import { createEl } from "../render/dom";
import { resolveLiveCardTarget } from "./cardTargetResolver";
import {
  buildCardSizeTransition,
  resolveCardMotionPlan,
} from "./hoverCardMotion";

export const HOVER_CARD_ID = "vertical-tabs-hover-card";
export type HoverCardOwner = "item" | "category" | "library";

/** Card horizontal padding (12px × 2) — inner width = clientWidth minus it. */
export const CARD_PADDING_X = 24;

/**
 * Class on the metadata field labels rendered by hoverCard.ts's createField().
 * applyCardTheme() recolors these labels on dark-mode/blur changes; selecting
 * by class (instead of an inline-style substring such as "font-weight: 600")
 * keeps the card title — which shares that inline style — out of it.
 */
export const CARD_FIELD_LABEL_CLASS = "vt-hover-card-field-label";

let _owner: HoverCardOwner | null = null;
let _currentTarget: HTMLElement | null = null;
let _hideTimer: ReturnType<typeof setTimeout> | null = null;
let _displayNoneTimer: ReturnType<typeof setTimeout> | null = null;
let _showSequence = 0;

/** Grace period between opacity 0 and display:none so the fade-out plays. */
const FADE_OUT_SETTLE_MS = 160;

export function getCardOwner(): HoverCardOwner | null {
  return _owner;
}

export function getCardTarget(): HTMLElement | null {
  return _currentTarget;
}

/** Retarget without re-rendering (row was rebuilt for the same content). */
export function setCardTarget(target: HTMLElement | null): void {
  _currentTarget = target;
}

function getCardInner(card: HTMLElement): HTMLElement {
  return card.firstElementChild as HTMLElement;
}

export function getCardEl(doc: Document): HTMLElement {
  const existing = doc.getElementById(HOVER_CARD_ID) as HTMLElement | null;
  if (existing) {
    if (!existing.dataset.vtCardTransition) {
      existing.dataset.vtCardTransition = existing.style.transition;
    }
    return existing;
  }

  const card = createEl(doc, "div");
  card.id = HOVER_CARD_ID;
  card.style.cssText = `
    position: fixed;
    display: none;
    opacity: 0;
    z-index: 100001;
    box-sizing: border-box;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    ${getPopupStyleSheet(doc, {
      kind: "hover",
      extra:
        "padding: 12px; max-width: 340px; pointer-events: none; overflow: hidden; transition: opacity 0.12s ease-out, left 0.15s ease-out, top 0.15s ease-out, width 0.2s ease-out, height 0.2s ease-out;",
    })}
  `;
  const inner = createEl(doc, "div");
  card.appendChild(inner);
  card.dataset.vtCardTransition = card.style.transition;
  doc.documentElement?.appendChild(card);
  return card;
}

/**
 * Re-apply popup colors (background/border/shadow/blur + muted labels) —
 * called by the dark-mode and blur-pref watchers and on every show.
 */
export function applyCardTheme(doc: Document): void {
  const card = doc.getElementById(HOVER_CARD_ID) as HTMLElement | null;
  if (!card) return;
  const colors = getPopupColors(doc, "hover");
  card.style.background = colors.background;
  card.style.color = colors.text;
  card.style.border = colors.border;
  card.style.boxShadow = colors.shadow;
  card.style.backdropFilter =
    colors.backdropFilter === "none" ? "" : colors.backdropFilter;

  const dark = isDarkMode(doc);
  const labels = card.querySelectorAll<HTMLElement>(
    `.${CARD_FIELD_LABEL_CLASS}`,
  );
  labels.forEach((label: HTMLElement) => {
    label.style.color = dark ? "#aaa" : "var(--material-text-muted, #666)";
  });
}

export function isCardShown(doc: Document): boolean {
  const card = doc.getElementById(HOVER_CARD_ID) as HTMLElement | null;
  return card?.style.display === "block";
}

export interface CardShowOptions {
  /** Fixed content width (item card: 320) or "auto" (category: measured). */
  width: number | "auto";
  /** Cap for auto width (px). */
  maxWidth?: number;
  /** Cursor Y — used for the first show; switches center on the row rect. */
  mouseY?: number;
  /** Align this content element's top with the target row's top. */
  titleSelector?: string;
  /** Align the outer top with the row when no title anchor is present. */
  alignTop?: boolean;
}

function cancelHide(): void {
  if (_hideTimer) {
    clearTimeout(_hideTimer);
    _hideTimer = null;
  }
  if (_displayNoneTimer) {
    clearTimeout(_displayNoneTimer);
    _displayNoneTimer = null;
  }
}

interface CardTargetSize {
  width: number;
  height: number;
}

function prepareRenderWidth(card: HTMLElement, opts: CardShowOptions): void {
  card.style.maxWidth = opts.maxWidth ? `${opts.maxWidth}px` : "";
  if (opts.width === "auto") return;
  card.style.width = `${opts.width}px`;
  const inner = getCardInner(card);
  if (inner) inner.style.width = `${card.clientWidth - CARD_PADDING_X}px`;
}

/**
 * Measure a staging card's FINAL size for the new content, with transitions off.
 * Pins the inner wrapper to the final content width (text laid out as it
 * will finally appear) and reads the natural card height at that width.
 * Leaves the staging card AT the target width with height unpinned.
 */
function measureTargetSize(
  card: HTMLElement,
  opts: CardShowOptions,
): CardTargetSize {
  const inner = getCardInner(card);
  card.style.maxWidth = opts.maxWidth ? `${opts.maxWidth}px` : "";
  // Unfix the previous inner width so an auto measurement reflects the NEW
  // content, not the previous card's content width.
  if (inner) inner.style.width = "";
  let targetWidth: number;
  if (opts.width === "auto") {
    card.style.width = "";
    targetWidth = card.offsetWidth;
  } else {
    targetWidth = opts.width;
  }
  card.style.width = `${targetWidth}px`;
  if (inner) inner.style.width = `${card.clientWidth - CARD_PADDING_X}px`;
  card.style.height = "";
  const targetHeight = card.offsetHeight;
  return { width: targetWidth, height: targetHeight };
}

function positionCard(
  card: HTMLElement,
  target: HTMLElement,
  size: CardTargetSize,
  opts: CardShowOptions,
  useMouseY: boolean,
): { left: number; top: number } {
  const rect = target.getBoundingClientRect();
  const win = target.ownerDocument?.defaultView;
  const winWidth = win?.innerWidth ?? 800;
  const winHeight = win?.innerHeight ?? 600;

  let left = rect.right + 8;
  if (left + size.width > winWidth) {
    left = Math.max(8, rect.left - size.width - 8);
  }
  let top: number;
  const title = opts.titleSelector
    ? card.querySelector<HTMLElement>(opts.titleSelector)
    : null;
  if (title) {
    const titleOffset =
      title.getBoundingClientRect().top - card.getBoundingClientRect().top;
    top = rect.top - titleOffset;
  } else if (!opts.alignTop && useMouseY && opts.mouseY != null) {
    top = opts.mouseY - size.height / 2;
  } else {
    top = rect.top;
  }
  top = Math.max(8, Math.min(top, winHeight - size.height - 8));

  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
  return { left, top };
}

const DEFAULT_CARD_TRANSITION =
  "opacity 0.12s ease-out, left 0.15s ease-out, top 0.15s ease-out, width 0.2s ease-out, height 0.2s ease-out";

/** Canonical full transition (never the temporary size-locked subset). */
function getBaseCardTransition(card: HTMLElement): string {
  if (!card.dataset.vtCardTransition) {
    card.dataset.vtCardTransition =
      card.style.transition && card.style.transition !== "none"
        ? card.style.transition
        : DEFAULT_CARD_TRANSITION;
  }
  return card.dataset.vtCardTransition;
}

/**
 * Offscreen card mirror used to render and measure the NEXT content without
 * disturbing the visible card before the move. Same parent, border, padding,
 * box-sizing and font metrics → identical text wrapping, inner width and
 * title-anchor offset as the real card.
 */
function createStagingCard(
  doc: Document,
  card: HTMLElement,
): { shell: HTMLElement; inner: HTMLElement } {
  const shell = createEl(doc, "div");
  shell.style.cssText = `
    position: fixed;
    left: -10000px;
    top: 0;
    visibility: hidden;
    opacity: 0;
    pointer-events: none;
    display: block;
    box-sizing: border-box;
    overflow: hidden;
    margin: 0;
    box-shadow: none;
    transition: none;
  `;
  shell.style.fontFamily = card.style.fontFamily;
  shell.style.fontSize = card.style.fontSize;
  shell.style.padding = card.style.padding || "12px";
  shell.style.border = card.style.border;
  shell.style.borderRadius = card.style.borderRadius;
  shell.style.background = card.style.background;
  shell.style.color = card.style.color;
  shell.style.backdropFilter = card.style.backdropFilter;
  (shell.style as any).webkitBackdropFilter = (
    card.style as any
  ).webkitBackdropFilter;

  const inner = createEl(doc, "div");
  shell.appendChild(inner);
  doc.documentElement?.appendChild(shell);
  return { shell, inner };
}

function syncCardAppearance(
  card: HTMLElement,
  stagingShell: HTMLElement,
): void {
  card.style.background = stagingShell.style.background;
  card.style.color = stagingShell.style.color;
  card.style.border = stagingShell.style.border;
  card.style.backdropFilter = stagingShell.style.backdropFilter;
  (card.style as any).webkitBackdropFilter = (
    stagingShell.style as any
  ).webkitBackdropFilter;
}

/** Atomically adopt the already-rendered staging nodes (keeps loaded <img>). */
function adoptStagingContent(
  card: HTMLElement,
  stagingInner: HTMLElement,
): void {
  const inner = getCardInner(card);
  if (!inner) return;
  inner.style.width = stagingInner.style.width;
  inner.replaceChildren();
  while (stagingInner.firstChild) {
    inner.appendChild(stagingInner.firstChild);
  }
}

/**
 * Early content preview for a visible switch: CLONE (never move) the nodes
 * the renderer has appended synchronously so far, leaving stagingInner intact
 * for its async figure/image continuation.
 */
function previewClonedContent(
  card: HTMLElement,
  stagingInner: HTMLElement,
): void {
  const inner = getCardInner(card);
  if (!inner) return;
  inner.style.width = stagingInner.style.width;
  inner.replaceChildren();
  for (const node of Array.from(stagingInner.childNodes)) {
    if (node) inner.appendChild(node.cloneNode(true));
  }
}

/**
 * Show the shared card for `owner`, rendering content into its inner
 * wrapper. First show: pre-rendered/measured offscreen, sized and positioned
 * invisibly (transitions disabled) then faded in.
 * Switch while visible: starts gliding toward the new target IMMEDIATELY in
 * the same frame (size locked, height excluded from transition), clones the
 * renderer's synchronously built text into the visible card right away (so
 * rapid sweeps never show stale content), then finishes with the full
 * offscreen render (figures included): position refined without restarting
 * an unchanged glide, size morphing only if final size actually differs.
 */
export async function showCard(
  doc: Document,
  owner: HoverCardOwner,
  target: HTMLElement,
  opts: CardShowOptions,
  render: (cardContent: HTMLElement) => void | Promise<void>,
): Promise<void> {
  // The caller may have captured the row before a re-render replaced it (the
  // common case right after a drag-drop re-render). Never position a card
  // against a detached/zero-rect element — that pinned it to the top-left.
  const liveTarget = resolveLiveCardTarget(target);
  if (!liveTarget) {
    if (getCardOwner() === owner) hideCard(doc, owner, 0);
    return;
  }
  const showSequence = ++_showSequence;
  const card = getCardEl(doc);
  // Cancel any pending fade-out/display-none — a show during the fade-out
  // window must win, otherwise the card stays invisible at opacity 0.
  cancelHide();
  const isSwitch = card.style.display === "block";
  _owner = owner;
  _currentTarget = liveTarget;
  applyCardTheme(doc);

  const baseTransition = getBaseCardTransition(card);
  let switchStartSize: CardTargetSize | null = null;
  if (isSwitch) {
    // Immediate follow: pin inline size and transition ONLY position/opacity
    // so height cannot drift while async content (e.g. figure PNG read/decode)
    // renders offscreen. Inline width/height were pinned by the last show.
    const curRect = card.getBoundingClientRect();
    if (!card.style.width) card.style.width = `${curRect.width}px`;
    if (!card.style.height) card.style.height = `${curRect.height}px`;
    switchStartSize = { width: curRect.width, height: curRect.height };
    card.style.transition = buildCardSizeTransition(baseTransition, {
      includeWidth: false,
      includeHeight: false,
    });
    positionCard(card, liveTarget, switchStartSize, opts, false);
  }

  const staging = createStagingCard(doc, card);
  let size: CardTargetSize | null = null;
  let toPosition = { left: 0, top: 0 };
  try {
    // Pin the final content width before rendering so text/image layout reads
    // inside render() match the final appearance from the start.
    prepareRenderWidth(staging.shell, opts);
    // Calling an async renderer runs its body synchronously up to the first
    // `await` — for item cards that already builds title + metadata (figure
    // read/decode is what awaits afterwards). Catch sync throws cleanly.
    const renderPromise = (() => {
      try {
        return Promise.resolve(render(staging.inner));
      } catch (error) {
        return Promise.reject(error);
      }
    })();

    if (
      isSwitch &&
      switchStartSize &&
      staging.inner.childElementCount > 0 &&
      showSequence === _showSequence
    ) {
      previewClonedContent(card, staging.inner);
      // Re-align to the new text title anchor with the SAME locked size; the
      // active position-only transition glides smoothly to this refinement.
      positionCard(card, liveTarget, switchStartSize, opts, false);
    }

    await renderPromise;
    if (showSequence !== _showSequence) return;
    size = measureTargetSize(staging.shell, opts);
    // Calculate the target position while the staging card has its final
    // size. This matters for figure cards because their title anchor is at
    // the bottom of the image and its offset changes with the card height.
    toPosition = positionCard(staging.shell, liveTarget, size, opts, !isSwitch);
  } finally {
    staging.shell.remove();
  }
  if (!size || showSequence !== _showSequence) return;

  if (isSwitch) {
    const fromRect = card.getBoundingClientRect();
    const plan = resolveCardMotionPlan(
      { width: fromRect.width, height: fromRect.height },
      size,
      baseTransition,
    );
    if (!plan.animateWidth && !plan.animateHeight) {
      // Pure move: keep the in-flight position transition running (do NOT
      // flip transition to "none") and only update the final position target.
      card.style.transition = plan.transition;
      syncCardAppearance(card, staging.shell);
      adoptStagingContent(card, staging.inner);
      card.style.width = `${size.width}px`;
      card.style.height = `${size.height}px`;
      card.style.left = `${toPosition.left}px`;
      card.style.top = `${toPosition.top}px`;
      card.style.opacity = "1";
      return;
    }
    // Size actually changed: morph from current visual geometry to target
    // (height still stays locked whenever plan.animateHeight is false).
    card.style.transition = "none";
    syncCardAppearance(card, staging.shell);
    adoptStagingContent(card, staging.inner);
    card.style.left = `${fromRect.left}px`;
    card.style.top = `${fromRect.top}px`;
    card.style.width = plan.animateWidth
      ? `${fromRect.width}px`
      : `${size.width}px`;
    card.style.height = plan.animateHeight
      ? `${fromRect.height}px`
      : `${size.height}px`;
    void card.offsetWidth;
    card.style.transition = plan.transition;
    card.style.width = `${size.width}px`;
    card.style.height = `${size.height}px`;
    card.style.left = `${toPosition.left}px`;
    card.style.top = `${toPosition.top}px`;
    // Restore opacity in case the card was mid fade-out.
    card.style.opacity = "1";
    return;
  }

  card.style.transition = "none";
  card.style.display = "block";
  card.style.opacity = "0";
  syncCardAppearance(card, staging.shell);
  adoptStagingContent(card, staging.inner);
  card.style.width = `${size.width}px`;
  card.style.height = `${size.height}px`;
  card.style.left = `${toPosition.left}px`;
  card.style.top = `${toPosition.top}px`;
  void card.offsetWidth;
  card.style.transition = baseTransition;
  card.style.opacity = "1";
}

/** Delayed fade-out. `owner` guards: a module can only hide its own card. */
export function hideCard(
  doc: Document,
  owner: HoverCardOwner | null,
  delayMs: number,
): void {
  if (owner && _owner && _owner !== owner) return;
  _showSequence++;
  cancelHide();
  _hideTimer = setTimeout(() => {
    _hideTimer = null;
    const card = doc.getElementById(HOVER_CARD_ID) as HTMLElement | null;
    if (!card) {
      _owner = null;
      _currentTarget = null;
      return;
    }
    if (card.style.transition === "none") {
      card.style.transition = card.dataset.vtCardTransition || "";
    }
    card.style.opacity = "0";
    // Let the opacity transition actually play before removing the card
    // from layout — setting display:none in the same frame kills the fade.
    _displayNoneTimer = setTimeout(() => {
      _displayNoneTimer = null;
      if (card.style.opacity === "0") {
        card.style.display = "none";
        // Release the rendered content: the figure <img> keeps its data URL
        // and decoded bitmap alive for as long as the card holds it. The card
        // is rebuilt by showCard() on the next show, and showCard() cancels
        // this timer before rendering, so a card that is being re-shown is
        // never cleared here. Only the inner wrapper's children are dropped —
        // the wrapper itself must stay (getCardInner).
        const inner = getCardInner(card);
        if (inner) inner.replaceChildren();
      }
      _owner = null;
      _currentTarget = null;
    }, FADE_OUT_SETTLE_MS);
  }, delayMs);
}

/** Immediate hide (dismiss on click/right-click/drag, dead target, destroy). */
export function hideCardNow(doc: Document, owner: HoverCardOwner | null): void {
  if (owner && _owner && _owner !== owner) return;
  _showSequence++;
  cancelHide();
  const card = doc.getElementById(HOVER_CARD_ID) as HTMLElement | null;
  if (card) {
    if (card.style.transition === "none") {
      card.style.transition = card.dataset.vtCardTransition || "";
    }
    card.style.opacity = "0";
    card.style.display = "none";
  }
  _owner = null;
  _currentTarget = null;
}

/** Remove the element and clear all state (full teardown). */
export function destroyCardEl(doc: Document): void {
  _showSequence++;
  cancelHide();
  _owner = null;
  _currentTarget = null;
  doc.getElementById(HOVER_CARD_ID)?.remove();
}
