/**
 * Drop outline fade-out.
 *
 * While dragging over a category wrapper or the uncategorized drop-zone, the
 * target shows a floating dashed frame (`::after` overlay) via the `.drag-over`
 * class. On drop, the data change re-renders the whole categories DOM: the
 * outlined element is destroyed and the frame vanishes instantly instead of
 * transitioning.
 *
 * This module records the drop target at drop time. The render post-processing
 * then replays the fade-out on the freshly rendered element by briefly
 * re-adding `.drag-over` with `--vt-drop-outline-transition: none` (so it appears
 * instantly, never fades in) and removing it again, letting the `::after`
 * `opacity 0.2s ease` transition play the fade-out. No timers or inline
 * styles are left behind; dark mode colors come from the existing CSS rules.
 *
 * The mark/consume machinery lives in ../render/oneShotMark.ts.
 */

import { createDocMark } from "../render/oneShotMark";

export type DropOutlineFadeTarget =
  | { type: "category"; categoryId: string }
  | { type: "drop-zone" };

const fadeMark = createDocMark<DropOutlineFadeTarget>({
  key: "__vtDropOutlineFadeTarget",
  staleMs: 2000,
});

/**
 * Record the drop target whose dashed outline should fade out after the next
 * re-render. A null target (element/type without a dashed outline) is ignored.
 * A later mark overwrites an earlier one.
 */
export function markDropOutlineFade(
  doc: Document,
  target: DropOutlineFadeTarget | null,
): void {
  if (!target) return;
  fadeMark.mark(doc, target);
}

/** Take the pending fade target (once), clearing any stale-timeout. */
export function consumeDropOutlineFade(
  doc: Document,
): DropOutlineFadeTarget | null {
  return fadeMark.consume(doc);
}

/** Drop a pending mark without consuming it (drop aborted / render never came). */
export function clearDropOutlineFade(doc: Document): void {
  fadeMark.clear(doc);
}

/**
 * Map a DOM element (category wrapper or drop-zone) to a fade target.
 * Returns null for anything else.
 */
export function dropOutlineFadeTargetForElement(
  el: Element | null,
): DropOutlineFadeTarget | null {
  if (!el) return null;
  if (el.classList.contains("vertical-tabs-category")) {
    const categoryId = (el as HTMLElement).dataset.categoryId;
    return categoryId ? { type: "category", categoryId } : null;
  }
  if (el.classList.contains("vertical-tabs-drop-zone")) {
    return { type: "drop-zone" };
  }
  return null;
}

/**
 * Replay the dashed-outline fade-out on the freshly rendered target element.
 * Must run synchronously right after renderCategories, before the next paint.
 *
 * The dashed frame is rendered by the floating `::after` pseudo-element; its
 * transition is controlled by `--vt-drop-outline-transition`. Pinning that
 * variable to `none` guarantees the frame appears instantly (no fade-in even
 * if the new element's style was already committed during rendering). Removing
 * the pin and the class after a reflow lets `opacity 0.2s ease` fade it out.
 */
export function playDropOutlineFade(
  container: Element,
  target: DropOutlineFadeTarget,
): void {
  const el =
    target.type === "category"
      ? container.querySelector(
          `.vertical-tabs-category[data-category-id="${CSS.escape(target.categoryId)}"]`,
        )
      : container.querySelector(".vertical-tabs-drop-zone");
  if (!el) return;
  const htmlEl = el as HTMLElement;
  htmlEl.style.setProperty("--vt-drop-outline-transition", "none");
  htmlEl.classList.add("drag-over");
  // Force a reflow so the dashed frame is committed with no transition.
  void htmlEl.offsetHeight;
  htmlEl.style.removeProperty("--vt-drop-outline-transition");
  htmlEl.classList.remove("drag-over");
}
