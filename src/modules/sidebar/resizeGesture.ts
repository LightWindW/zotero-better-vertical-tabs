export type ResizeGesturePhase = "open" | "closed";

export type ResizeGestureAction =
  | { type: "resize"; phase: "open"; width: number }
  | { type: "hold"; phase: ResizeGesturePhase; width: number }
  | { type: "collapse"; phase: "closed"; width: number }
  | { type: "expand"; phase: "open"; width: number };

export function resolveResizeGesture(
  phase: ResizeGesturePhase,
  requestedWidth: number,
  minWidth: number,
  maxWidth: number,
  collapsedWidth: number,
): ResizeGestureAction {
  const width = Math.max(minWidth, Math.min(maxWidth, requestedWidth));
  if (phase === "open") {
    if (requestedWidth >= minWidth) return { type: "resize", phase, width };
    if (minWidth - requestedWidth > minWidth / 2) {
      return { type: "collapse", phase: "closed", width: minWidth };
    }
    return { type: "hold", phase, width: minWidth };
  }

  if (requestedWidth >= minWidth)
    return { type: "expand", phase: "open", width };
  return { type: "hold", phase, width: collapsedWidth };
}

/** Dragging a collapsed edge outward promotes the sidebar to pinned mode. */
export function resolveCollapsedPinGesture(
  dragDistance: number,
  minWidth: number,
  maxWidth: number,
  collapsedWidth: number,
): ResizeGestureAction {
  const threshold = minWidth / 2;
  if (dragDistance <= threshold) {
    return { type: "hold", phase: "closed", width: collapsedWidth };
  }
  const width = Math.max(
    minWidth,
    Math.min(maxWidth, minWidth + dragDistance - threshold),
  );
  return { type: "expand", phase: "open", width };
}
