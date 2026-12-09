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

const ALL_STYLES = [
  layoutStyles,
  categoriesStyles,
  itemsStyles,
  homeStyles,
  collapsedStyles,
  menusStyles,
  overlaysStyles,
].join("\n");

export function injectStyles(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.id = STYLE_ID;
  style.textContent = getStyles();
  doc.documentElement?.appendChild(style);
}

export function removeStyles(doc: Document): void {
  const style = doc.getElementById(STYLE_ID);
  if (style) style.remove();
}

export function getStyles(): string {
  // The trailing two spaces reproduce the original single-template output
  // byte-for-byte (split verification compares the generated CSS exactly).
  return `\n${ALL_STYLES}\n  `;
}

export { MAX_PANEL_WIDTH, SIDEBAR_ID, WRAPPER_ID, SPLITTER_ID };
