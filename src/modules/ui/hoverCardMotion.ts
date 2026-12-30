/**
 * Pure transition-plan helpers for the shared hover card.
 *
 * Decided BEFORE the visible card starts moving: when the target card's size
 * matches its current size (within subpixel/rounding tolerance), only position
 * properties (`left`/`top`) — and opacity — are transitioned, never size.
 */

export interface CardSize {
  width: number;
  height: number;
}

/** Heights are pinned to integer px; tolerate ≤1px rounding noise as equal. */
export const SAME_SIZE_TOLERANCE_PX = 1;

export interface CardMotionPlan {
  animateWidth: boolean;
  animateHeight: boolean;
  transition: string;
}

/** Split a transition shorthand list on top-level commas only. */
function splitTransitionList(transition: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < transition.length; i++) {
    const ch = transition[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(transition.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(transition.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * Build a transition list that omits size transitions we don't want.
 * Handles `all ...` shorthands by expanding them into explicit position/
 * opacity (+ width when wanted) rules with the same timing tokens.
 */
export function buildCardSizeTransition(
  baseTransition: string,
  opts: { includeWidth: boolean; includeHeight: boolean },
): string {
  const out: string[] = [];
  for (const part of splitTransitionList(baseTransition)) {
    const tokens = part.split(/\s+/);
    const prop = tokens[0];
    const timing = tokens.slice(1).join(" ") || "0.15s ease-out";
    if (prop === "height") {
      if (opts.includeHeight) out.push(part);
      continue;
    }
    if (prop === "width") {
      if (opts.includeWidth) out.push(part);
      continue;
    }
    if (prop === "all") {
      out.push(`left ${timing}`, `top ${timing}`, `opacity ${timing}`);
      if (opts.includeWidth) out.push(`width ${timing}`);
      continue;
    }
    out.push(part);
  }
  return out.length
    ? out.join(", ")
    : "left 0.15s ease-out, top 0.15s ease-out";
}

/**
 * Compare current rendered size against the pre-measured target size BEFORE
 * moving. Equal height → height is locked and excluded from the transition.
 */
export function resolveCardMotionPlan(
  current: CardSize,
  target: CardSize,
  baseTransition: string,
): CardMotionPlan {
  const animateWidth =
    Math.abs(current.width - target.width) > SAME_SIZE_TOLERANCE_PX;
  const animateHeight =
    Math.abs(current.height - target.height) > SAME_SIZE_TOLERANCE_PX;
  return {
    animateWidth,
    animateHeight,
    transition: buildCardSizeTransition(baseTransition, {
      includeWidth: animateWidth,
      includeHeight: animateHeight,
    }),
  };
}
