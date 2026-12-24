/**
 * Shared XHTML element factory (replaces the per-module `createEl` copies).
 */

export const XHTML_NS = "http://www.w3.org/1999/xhtml";

/**
 * Create an XHTML element. The optional `className` keeps the third-argument
 * helper (sidebar/libraryTabsSection) source-compatible with the shared one.
 */
export function createEl(
  doc: Document,
  tag: string,
  className?: string,
): HTMLElement {
  const el = doc.createElementNS(XHTML_NS, tag) as HTMLElement;
  if (className !== undefined) el.className = className;
  return el;
}
