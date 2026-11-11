/**
 * Entrance animation for the quick-create-category flow.
 *
 * Confirming the new-category dialog triggers a data-changed re-render that
 * rebuilds the categories DOM, so the new top category would normally just
 * pop in. The dispatching side marks the new category's id on the document;
 * the render post-processing then replays a slide-down + fade-in on the
 * freshly rendered wrapper (height 0 -> natural, opacity 0 -> 1), so the new
 * category fades in while the content below moves down smoothly.
 *
 * The mark/consume machinery lives in ./oneShotMark.ts.
 */

import { createDocMark } from "./oneShotMark";

const ENTRANCE_CLASS = "vt-new-category-entrance";
const ENTRANCE_ANIMATION_MS = 300;

const entranceMark = createDocMark<string>({
  key: "__vtNewCategoryEntranceId",
  staleMs: 2000,
});

const entranceTimeouts = new WeakMap<HTMLElement, number>();

/** Mark the category that should play the entrance on the next re-render. */
export function markNewCategoryEntrance(
  doc: Document,
  categoryId: string,
): void {
  entranceMark.mark(doc, categoryId);
}

/** Take the pending entrance category id (once). */
export function consumeNewCategoryEntrance(doc: Document): string | null {
  return entranceMark.consume(doc) || null;
}

/**
 * Play the slide-down + fade-in on the freshly rendered category wrapper.
 * Must run synchronously right after renderCategories, before the next paint.
 * The `.vt-new-category-entrance` class provides overflow:hidden and the
 * height/opacity transition (higher specificity than the base category rule);
 * inline styles carry the animated values.
 */
export function playNewCategoryEntrance(
  doc: Document,
  container: Element,
  categoryId: string,
): void {
  const el = container.querySelector(
    `.vertical-tabs-category[data-category-id="${CSS.escape(categoryId)}"]`,
  ) as HTMLElement | null;
  if (!el) return;
  const win = doc.defaultView;

  const previous = entranceTimeouts.get(el);
  if (previous !== undefined && win) {
    win.clearTimeout(previous);
    entranceTimeouts.delete(el);
  }

  // Measure the natural height BEFORE pinning 0, then commit the collapsed
  // start state with a reflow so the transition has concrete endpoints.
  const naturalHeight = el.getBoundingClientRect().height;
  el.classList.add(ENTRANCE_CLASS);
  el.style.height = "0px";
  el.style.opacity = "0";
  void el.offsetHeight;
  el.style.height = `${naturalHeight}px`;
  el.style.opacity = "1";

  if (win) {
    const timeout = win.setTimeout(() => {
      entranceTimeouts.delete(el);
      // Hand the steady state back to CSS (auto height, full opacity).
      el.style.height = "";
      el.style.opacity = "";
      el.classList.remove(ENTRANCE_CLASS);
    }, ENTRANCE_ANIMATION_MS);
    entranceTimeouts.set(el, timeout);
  }
}
