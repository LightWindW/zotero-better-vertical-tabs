import {
  MAX_PANEL_WIDTH,
  STYLE_ID,
  SIDEBAR_ID,
  WRAPPER_ID,
  SPLITTER_ID,
} from "./tokens";
import { layoutStyles } from "./layout";
import { categoriesStyles } from "./categories";
import { itemsStyles } from "./items";
import { homeStyles } from "./home";
import { collapsedStyles } from "./collapsed";
import { menusStyles } from "./menus";
import { overlaysStyles } from "./overlays";
import { hitAreaStyles } from "./hitArea";
import { shadowStyles, installShadowDebugHelper } from "./shadowTokens";
import {
  LAYERED_SHADOW_ROOT_CLASS,
  syncLayeredShadowClass,
} from "../shadowPref";

const ALL_STYLES = [
  layoutStyles,
  categoriesStyles,
  itemsStyles,
  homeStyles,
  collapsedStyles,
  menusStyles,
  overlaysStyles,
  hitAreaStyles,
  shadowStyles,
].join("\n");

const shadowDebugDisposers = new WeakMap<Document, () => void>();

export function injectStyles(doc: Document): void {
  syncLayeredShadowClass(doc);
  // Inert dev-only helper (off by default); re-bind once per document so hot
  // reload never stacks duplicate debug closures.
  if (!shadowDebugDisposers.has(doc)) {
    shadowDebugDisposers.set(doc, installShadowDebugHelper(doc));
  }
  const existing = doc.getElementById(STYLE_ID) as HTMLElement | null;
  if (existing) {
    // Refresh content in place (e.g. hot reload where the old stylesheet node
    // survived teardown) so new rules never run against stale CSS text.
    const css = getStyles();
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.id = STYLE_ID;
  style.textContent = getStyles();
  doc.documentElement?.appendChild(style);
}

export function removeStyles(doc: Document): void {
  const disposeDebug = shadowDebugDisposers.get(doc);
  if (disposeDebug) {
    disposeDebug();
    shadowDebugDisposers.delete(doc);
  }
  const style = doc.getElementById(STYLE_ID);
  if (style) style.remove();
  doc.documentElement?.classList?.remove(LAYERED_SHADOW_ROOT_CLASS);
}

export function getStyles(): string {
  // The trailing two spaces reproduce the original single-template output
  // byte-for-byte (split verification compares the generated CSS exactly).
  return `\n${ALL_STYLES}\n  `;
}

export { MAX_PANEL_WIDTH, SIDEBAR_ID, WRAPPER_ID, SPLITTER_ID };
