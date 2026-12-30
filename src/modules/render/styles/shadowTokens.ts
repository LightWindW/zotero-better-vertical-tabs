/**
 * Central shadow tokens & stacks (four-layer progressive blur system).
 *
 * Single source of truth for every drag / tooltip shadow stack and easing curve
 * in this plugin — do not scatter magic `box-shadow` strings across components.
 *
 * Tiers mapped by z-axis role (shadow1.0 / layered-shadow):
 * - `SHADOW_LG` (skill `shadow-lg`): lifted elements — the top drag card and
 *   hover Tooltips (popovers). Four true Gaussian blurs (every `blur > 0`), no
 *   hard `0 0 0 1px` border layer in light mode; negative spread on outer
 *   layers lifts the card off the list instead of pasting a gray band down.
 * - `SHADOW_SM` (skill `shadow-sm`): deeper stacked drag cards (`layer >= 1`).
 *   Deeper cards in a multi-selection deck must NOT each cast a full popover
 *   ambient cushion — overlapping four-layer stacks compound into a dirty
 *   black pool. Giving backing cards the compact small-control stack keeps the
 *   top card clearly on top and the deck edges clean.
 * - `SHADOW_MD` (skill `shadow-md`): exported for panel-tier consumers.
 *
 * Why drag cards keep shadow on the element itself (not `::before`/`::after`):
 * `.vt-drag-float-card` must keep `overflow: hidden` so its title/icon contents
 * stay clipped inside the rounded rect while cross-window handoffs morph card
 * width. An outer `box-shadow` painted on an `inset: 0` pseudo-element would be
 * completely clipped away by that `overflow: hidden`. The card itself is
 * `position: fixed` on `document.documentElement` (no ancestor clips it) and
 * moves via `transform: translate3d(...)` (compositor-only — box-shadow is NOT
 * repainted while following the pointer).
 */

/** `cubic-bezier(0.22, 1, 0.36, 1)` — skill standard ease-out curve. */
export const SHADOW_EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
/** Skill hover-lift duration (ms). */
export const SHADOW_HOVER_LIFT_MS = 280;
/** Skill active-press settle duration (ms). */
export const SHADOW_ACTIVE_PRESS_MS = 120;
/** Skill theme cross-fade duration (ms). */
export const SHADOW_THEME_FADE_MS = 300;

/** Four-layer skill `shadow-sm` companion: compact stack for backing cards. */
export const SHADOW_SM =
  "0 1px 2px 0 rgba(15, 23, 42, 0.05), 0 2px 4px 0 rgba(15, 23, 42, 0.04), 0 4px 8px -1px rgba(15, 23, 42, 0.04)";

/** Skill `shadow-md` (resting cards / panels). */
export const SHADOW_MD =
  "0 1px 2px 0 rgba(15, 23, 42, 0.052), 0 3px 6px 0 rgba(15, 23, 42, 0.052), 0 8px 16px 0 rgba(15, 23, 42, 0.052), 0 24px 48px 0 rgba(15, 23, 42, 0.052)";

/** Skill `shadow-lg` (dropdowns / popovers / lifted surfaces). */
export const SHADOW_LG =
  "0 2px 4px 0 rgba(15, 23, 42, 0.025), 0 8px 16px -2px rgba(15, 23, 42, 0.055), 0 20px 40px -6px rgba(15, 23, 42, 0.075), 0 40px 80px -12px rgba(15, 23, 42, 0.095)";

/** Skill dark four-layer depth (black alone vanishes without surface steps). */
export const SHADOW_DARK_DEPTH =
  "0 1px 2px rgba(0, 0, 0, 0.38), 0 3px 6px rgba(0, 0, 0, 0.38), 0 8px 16px rgba(0, 0, 0, 0.44), 0 24px 48px rgba(0, 0, 0, 0.52)";

/** Dark micro-hairline and top specular inner rim from the skill. */
export const SHADOW_DARK_HAIRLINE_COLOR = "rgba(255, 255, 255, 0.07)";
export const SHADOW_DARK_TOP_RIM = "inset 0 1px 0 0 rgba(255, 255, 255, 0.12)";

/** Legacy drag-card outline kept unchanged (user: borders must match pre-shadow). */
export const DRAG_LIGHT_OUTLINE_COLOR = "rgba(0, 0, 0, 0.08)";
export const DRAG_DARK_OUTLINE_COLOR = "rgba(255, 255, 255, 0.1)";

/** Legacy drag-card shadow, used ONLY by the dev split before/after preview. */
export const LEGACY_DRAG_CARD_SHADOW =
  "0 14px 32px rgba(0, 0, 0, 0.24), 0 2px 8px rgba(0, 0, 0, 0.12)";

/** Zero shadow used when a debug layer slot is toggled off or not applicable. */
const ZERO_SHADOW = "0 0 0 0 rgba(0, 0, 0, 0)";

export type ShadowLayerName = "contact" | "transition" | "key" | "ambient";

const SHADOW_LAYER_NAMES: readonly ShadowLayerName[] = [
  "contact",
  "transition",
  "key",
  "ambient",
];

/** Split a comma-separated shadow list on top-level commas only. */
export function splitShadowLayers(stack: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of stack) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Build a `box-shadow` value whose four progressive layers are individually
 * overridable via `--vt-sh-contact|transition|key|ambient` CSS variables (with
 * full-strength fallbacks). A 3-layer stack (`SHADOW_SM`) leaves the `ambient`
 * slot as an invisible zero shadow. Optional 5th `rim` slot carries the dark
 * specular inner rim without disturbing the four named layers.
 */
export function buildLayeredBoxShadow(
  stack: string,
  rim: string = ZERO_SHADOW,
): string {
  const layers = splitShadowLayers(stack);
  const slots = [
    layers[0] || ZERO_SHADOW,
    layers[1] || ZERO_SHADOW,
    layers[2] || ZERO_SHADOW,
    layers[3] || ZERO_SHADOW,
  ];
  return [
    `var(--vt-sh-contact, ${slots[0]})`,
    `var(--vt-sh-transition, ${slots[1]})`,
    `var(--vt-sh-key, ${slots[2]})`,
    `var(--vt-sh-ambient, ${slots[3]})`,
    `var(--vt-sh-rim, ${rim})`,
  ].join(", ");
}

/** Hover Tooltip (`kind === "hover"`) shadow stack for current theme. */
export function getHoverTooltipShadow(dark: boolean): string {
  return dark
    ? buildLayeredBoxShadow(SHADOW_DARK_DEPTH, SHADOW_DARK_TOP_RIM)
    : buildLayeredBoxShadow(SHADOW_LG);
}

/** Drag top-card (`layer === 0`) shadow for current theme. */
export function getDragTopCardShadow(dark: boolean): string {
  return dark
    ? buildLayeredBoxShadow(SHADOW_DARK_DEPTH, SHADOW_DARK_TOP_RIM)
    : buildLayeredBoxShadow(SHADOW_LG);
}

/** Deep stack-card (`layer >= 1`) shadow — compact stack, never compounds. */
function getDragStackCardShadowCss(): string {
  return buildLayeredBoxShadow(SHADOW_SM);
}

/** Deep stack-card dark shadow — softer depth + subtle rim. */
function getDragStackCardShadowDarkCss(): string {
  return buildLayeredBoxShadow(
    "0 1px 2px rgba(0, 0, 0, 0.3), 0 2px 5px rgba(0, 0, 0, 0.28), 0 5px 10px rgba(0, 0, 0, 0.24), 0 12px 24px rgba(0, 0, 0, 0.2)",
    "inset 0 1px 0 0 rgba(255, 255, 255, 0.08)",
  );
}

/**
 * Styles for drag floating surfaces. Append LAST in `ALL_STYLES` (unscoped for
 * float cards living on `document.documentElement`; IDs not required).
 * Never adds `transition: box-shadow` on drag cards — their position is
 * rAF-driven and their shadow must not be interpolated every frame.
 */
export const shadowStyles = `
    .vt-drag-float-card {
      outline: 1px solid ${DRAG_LIGHT_OUTLINE_COLOR};
      outline-offset: 0;
      transition: none;
    }

    /* New four-layer stack is opt-in via pref applyLayeredShadow (default off).
       Without :root.vt-layered-shadow, items.ts legacy box-shadow stays active. */
    :root.vt-layered-shadow .vt-drag-float-card {
      box-shadow: ${getDragTopCardShadow(false)};
    }

    :root.vt-layered-shadow .vt-drag-float-card.vt-drag-float-stack {
      box-shadow: ${getDragStackCardShadowCss()};
    }

    @media (prefers-color-scheme: dark) {
      .vt-drag-float-card {
        outline-color: ${DRAG_DARK_OUTLINE_COLOR};
      }

      :root.vt-layered-shadow .vt-drag-float-card {
        box-shadow: ${getDragTopCardShadow(true)};
      }

      :root.vt-layered-shadow .vt-drag-float-card.vt-drag-float-stack {
        box-shadow: ${getDragStackCardShadowDarkCss()};
      }
    }

    /* Reduced motion: shadow transitions are never essential to state clarity. */
    @media (prefers-reduced-motion: reduce) {
      .vt-drag-float-card,
      .vt-drag-float-card.vt-drag-float-stack {
        transition: none;
      }
    }
  `;

// ──────────────────────────────────────────────────────────────────────────
// Dev-only shadow debug helper (OFF by default; no UI injected unless called)
// ──────────────────────────────────────────────────────────────────────────

const DEBUG_VAR_FOR_LAYER: Record<ShadowLayerName, string> = {
  contact: "--vt-sh-contact",
  transition: "--vt-sh-transition",
  key: "--vt-sh-key",
  ambient: "--vt-sh-ambient",
};

const debugCleanups = new WeakMap<Document, Set<() => void>>();

function trackDebugCleanup(doc: Document, cleanup: () => void): void {
  let set = debugCleanups.get(doc);
  if (!set) {
    set = new Set();
    debugCleanups.set(doc, set);
  }
  set.add(cleanup);
}

/**
 * Toggle one of the four progressive shadow layers (`contact`, `transition`,
 * `key`, `ambient`) across all layered cards in `doc`. Pass `enabled = false`
 * to disable just that layer; `true` restores it.
 */
export function setShadowDebugLayer(
  doc: Document,
  layer: ShadowLayerName,
  enabled: boolean,
): void {
  const root = doc.documentElement as HTMLElement | null;
  if (!root?.style) return;
  const varName = DEBUG_VAR_FOR_LAYER[layer];
  if (!varName) return;
  if (enabled) root.style.removeProperty(varName);
  else root.style.setProperty(varName, ZERO_SHADOW);
}

/**
 * Dev-only split before/after comparison on a card:
 * Left half keeps the legacy heavy 2-layer shadow; right half renders the new
 * four-layer progressive stack. Non-interactive overlay (`pointer-events:none`),
 * off by default. Returns a disposer (also auto-removed after 30s).
 */
export function showShadowSplitPreview(
  doc: Document,
  target?: HTMLElement | null,
  durationMs = 30_000,
): () => void {
  const win = doc.defaultView;
  const root = doc.documentElement;
  if (!win || !root) return () => {};

  // Pick the visible Tooltip card, a live sidebar row, or a generic sample rect.
  const anchor =
    target ||
    (doc.getElementById("vertical-tabs-hover-card") as HTMLElement | null) ||
    (doc.querySelector(".vertical-tabs-item") as HTMLElement | null) ||
    null;
  const rect = anchor
    ? anchor.getBoundingClientRect()
    : ({ left: 80, top: 120, width: 260, height: 48 } as DOMRect);

  const host = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  const dark = doc.defaultView?.matchMedia?.(
    "(prefers-color-scheme: dark)",
  )?.matches;
  host.setAttribute("data-vt-shadow-debug-preview", "1");
  host.style.cssText = [
    "position: fixed",
    `left: ${Math.round(rect.left - 36)}px`,
    `top: ${Math.round(rect.top - 70)}px`,
    `width: ${Math.round(rect.width + 72)}px`,
    `height: ${Math.round(rect.height + 150)}px`,
    "z-index: 2147483647",
    "pointer-events: none",
    "background: transparent",
    "font: 12px sans-serif",
    `color: ${dark ? "#eee" : "#222"}`,
  ].join("; ");

  const makeSample = (shadow: string, label: string, isNew: boolean) => {
    const wrap = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    wrap.style.cssText = [
      "position: absolute",
      "left: 36px",
      "top: 48px",
      `width: ${Math.round(rect.width)}px`,
      `height: ${Math.round(rect.height)}px`,
      `border-radius: 7px`,
      `background: ${dark ? "#626262" : "#ffffff"}`,
      `box-shadow: ${shadow}`,
      `outline: 1px solid ${dark ? DRAG_DARK_OUTLINE_COLOR : DRAG_LIGHT_OUTLINE_COLOR}`,
      isNew ? "clip-path: inset(0 0 0 50%)" : "clip-path: inset(0 50% 0 0)",
      "pointer-events: none",
    ].join("; ");
    wrap.textContent = label;
    return wrap;
  };

  const before = makeSample(LEGACY_DRAG_CARD_SHADOW, "", false);
  const after = makeSample(getDragTopCardShadow(!!dark), "", true);
  host.appendChild(before);
  host.appendChild(after);

  const divider = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  divider.style.cssText = [
    "position: absolute",
    `left: ${Math.round(36 + rect.width / 2)}px`,
    "top: 44px",
    `height: ${Math.round(rect.height + 8)}px`,
    "width: 1px",
    "background: rgba(80, 140, 255, 0.8)",
  ].join("; ");
  host.appendChild(divider);

  const label = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  label.style.cssText =
    "position: absolute; left: 36px; top: 22px; white-space: nowrap;";
  label.textContent = "◀ Before（旧双层） | After（新四层）▶";
  host.appendChild(label);

  root.appendChild(host);
  let removed = false;
  let timer: number | undefined;
  const dispose = () => {
    if (removed) return;
    removed = true;
    if (timer !== undefined) win.clearTimeout(timer);
    host.remove();
  };
  if (durationMs > 0) timer = win.setTimeout(dispose, durationMs);
  trackDebugCleanup(doc, dispose);
  return dispose;
}

/** Remove every active shadow debug override / preview in `doc`. */
export function resetShadowDebug(doc: Document): void {
  const root = doc.documentElement as HTMLElement | null;
  if (root?.style) {
    for (const varName of Object.values(DEBUG_VAR_FOR_LAYER)) {
      root.style.removeProperty(varName);
    }
  }
  const set = debugCleanups.get(doc);
  if (set) {
    for (const fn of Array.from(set)) fn();
    set.clear();
  }
  doc
    .querySelectorAll("[data-vt-shadow-debug-preview]")
    .forEach((el: Element) => el.remove());
}

/**
 * Install the inert global handle `window.__vtShadowDebug` (dev-only convenience
 * for Browser Toolbox console use). Off by default — installs nothing visual.
 * Returns a disposer called by `removeStyles`.
 */
export function installShadowDebugHelper(doc: Document): () => void {
  const win = doc.defaultView as
    | (Window & {
        __vtShadowDebug?: Record<string, unknown>;
      })
    | null;
  if (!win) return () => {};
  const api = {
    layers: [...SHADOW_LAYER_NAMES],
    toggleLayer: (layer: ShadowLayerName, enabled = true) =>
      setShadowDebugLayer(doc, layer, enabled),
    previewSplit: (target?: HTMLElement | null) =>
      showShadowSplitPreview(doc, target),
    reset: () => resetShadowDebug(doc),
  };
  win.__vtShadowDebug = api;
  return () => {
    resetShadowDebug(doc);
    if (win.__vtShadowDebug === api) delete win.__vtShadowDebug;
  };
}
