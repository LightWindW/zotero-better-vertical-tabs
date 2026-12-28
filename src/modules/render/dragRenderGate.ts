/**
 * Render gate: freeze the row DOM while a drag is in progress.
 *
 * Every re-render rebuilds the rows from persisted data — the fresh rows carry
 * no `vt-drag-source-collapsed` class and no `dragging` class, so a render that
 * lands mid-drag makes the row being dragged pop back at its original position
 * and wipes all drag previews. This was reproducible on the FIRST drag after
 * Zotero starts, when a render coalesced into a rAF (startup restore / reader
 * events) fired after dragstart.
 *
 * Renders that arrive during a drag are parked behind this flag and replayed by
 * the drag's `dragend` handler.
 */

import { getDraggedTabId } from "../drag/itemDragState";
import { getCategoryDragSource } from "../drag/categoryDragSource";

const DEFERRED_KEY = "__vtDeferredRenderWhileDragging";
const CATEGORY_HANDOFF_HOLD_KEY = "__vtCategoryHandoffRenderHold";

/**
 * Hold sidebar DOM rebuilds across a category float-card's return/landing
 * flight (280ms), mirroring item cancel (which only replays deferred renders
 * in finishFloatDrag's onComplete). Releasing the hold must be paired with
 * flushDeferredRender so any render parked during the flight replays once.
 */
export function setCategoryHandoffRenderHold(
  doc: Document,
  hold: boolean,
): void {
  if (hold) (doc as any)[CATEGORY_HANDOFF_HOLD_KEY] = true;
  else delete (doc as any)[CATEGORY_HANDOFF_HOLD_KEY];
}

/** True while an item drag or a category-reorder drag is in progress. */
export function isDragRenderLocked(doc: Document): boolean {
  return (
    !!(doc as any)[CATEGORY_HANDOFF_HOLD_KEY] ||
    !!getDraggedTabId(doc) ||
    !!getCategoryDragSource(doc)
  );
}

/** Park a render that must wait for the current drag to end. */
export function markRenderDeferred(doc: Document): void {
  (doc as any)[DEFERRED_KEY] = true;
}

/** Take the parked flag (one-shot). */
export function takeDeferredRender(doc: Document): boolean {
  const deferred = !!(doc as any)[DEFERRED_KEY];
  delete (doc as any)[DEFERRED_KEY];
  return deferred;
}
