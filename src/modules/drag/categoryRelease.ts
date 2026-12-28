/**
 * Category reorder release animation.
 *
 * The reorder dispatch triggers a data-changed re-render that rebuilds the
 * categories DOM, so the moved category would normally just pop in at its
 * new position. The drop handler marks the moved category (and whether it
 * was collapsed before the drag); the render post-processing then replays
 * the release on the fresh wrapper:
 *
 * - Was collapsed: the header simply fades in at the gap position (the
 *   persisted state is collapsed, so that is also the final state).
 * - Was expanded: the wrapper first commits the collapsed visual (so the
 *   list geometry matches the pre-drop gap and nothing jumps), the header
 *   fades in, then the standard expand animation opens the items area.
 *
 * Geometry note: in the pre-drop DOM the wrappers below the gap were
 * shifted down by exactly one header height; in the fresh DOM the moved
 * category occupies that gap, so every sibling keeps its visual position —
 * the only change is the moved category appearing.
 *
 * The mark/consume machinery lives in ../render/oneShotMark.ts.
 */

import { toggleCategoryCollapseAnimated } from "../render/categoryCollapse";
import { createDocMark } from "../render/oneShotMark";
import {
  resetCategoryGapPreview,
  spawnGapIndicatorFadeOut,
} from "./categoryGapPreview";
import { isFloatDragActive } from "./floatDragCard";

const ANIMATION_TIMER_KEY = "__vtCategoryReleaseAnimationTimer";
const HEADER_FADE_MS = 300;

export interface CategoryReleaseInfo {
  categoryId: string;
  wasCollapsed: boolean;
}

const releaseMark = createDocMark<CategoryReleaseInfo>({
  key: "__vtCategoryRelease",
  staleMs: 2000,
});

/** Cancel the pending header-fade timer (a later release supersedes it). */
function clearAnimationTimer(doc: Document): void {
  const win = doc.defaultView;
  const existing = (doc as any)[ANIMATION_TIMER_KEY] as number | undefined;
  if (existing !== undefined && win) {
    win.clearTimeout(existing);
  }
  delete (doc as any)[ANIMATION_TIMER_KEY];
}

/**
 * Drop a pending (not yet consumed) release mark and any running release timer
 * without touching DOM. Used after a float-card category handoff so a render
 * arriving AFTER the 280ms flight never replays a fade-in / expand under the
 * already-landed header.
 */
export function clearCategoryRelease(doc: Document): void {
  clearAnimationTimer(doc);
  releaseMark.clear(doc);
}

export function markCategoryRelease(
  doc: Document,
  info: CategoryReleaseInfo,
): void {
  releaseMark.mark(doc, info);
}

export function consumeCategoryRelease(
  doc: Document,
): CategoryReleaseInfo | null {
  return releaseMark.consume(doc);
}

/**
 * Play the release animation on the freshly rendered category wrapper.
 * Must run synchronously right after renderCategories, before the next paint.
 */
export function playCategoryRelease(
  doc: Document,
  container: Element,
  info: CategoryReleaseInfo,
): void {
  const el = container.querySelector(
    `.vertical-tabs-category[data-category-id="${CSS.escape(info.categoryId)}"]`,
  ) as HTMLElement | null;

  // Float card handoff already flies the original header onto its exact new
  // slot and plays the centered line-collapse exit from its release position —
  // suppress the opacity fade-in / collapse-expand release underneath and only
  // drop stale gap bookkeeping (do NOT spawn a second bar over the collapsing one).
  if (isFloatDragActive(doc)) {
    resetCategoryGapPreview(doc);
    // If the fresh DOM was rebuilt mid-flight for a previously expanded
    // category, hold its fresh wrapper at the same one-header placeholder
    // geometry as the pre-render slot so siblings below do not pop open under
    // the flying header; the float handoff unfolds items smoothly on arrival.
    if (el && !info.wasCollapsed) {
      el.classList.add("collapsed");
      const items = el.querySelector(
        ":scope > .vertical-tabs-items",
      ) as HTMLElement | null;
      if (items) {
        items.style.height = "0px";
        items.style.removeProperty("opacity");
      }
    }
    return;
  }
  if (!el) return;

  // Green-bar handoff: the drop left the gap visible in the old DOM (whose
  // shifted geometry matches this fresh DOM); spawn the bar at the moved
  // category's position and let it dissolve as the category fades in.
  const layoutTop = el.offsetTop;
  resetCategoryGapPreview(doc);
  spawnGapIndicatorFadeOut(doc, container, layoutTop);

  if (!info.wasCollapsed) {
    // Commit the collapsed visual as the FIRST style so the list below keeps
    // its pre-drop (gap) position; expanding later pushes it down smoothly.
    el.classList.add("collapsed");
  }
  el.style.opacity = "0";
  void el.offsetHeight;

  // Fade the header in at the gap position.
  el.style.transition = "opacity 0.3s ease";
  el.style.opacity = "1";

  clearAnimationTimer(doc);
  const win = doc.defaultView;
  if (win) {
    (doc as any)[ANIMATION_TIMER_KEY] = win.setTimeout(() => {
      delete (doc as any)[ANIMATION_TIMER_KEY];
      if (!el.isConnected) return;
      el.style.transition = "";
      el.style.opacity = "";
      if (!info.wasCollapsed) {
        // Then smoothly expand to the persisted (expanded) state.
        toggleCategoryCollapseAnimated(doc, el);
      }
    }, HEADER_FADE_MS);
  }
}

/**
 * Window-teardown cleanup: drop the release mark, its stale timer and any
 * pending header-fade timer so a closed window cannot keep them alive.
 */
export function destroyCategoryRelease(doc: Document): void {
  clearCategoryRelease(doc);
}
