/**
 * Library-tab hover card for the collapsed sidebar strip.
 *
 * When VT is a collapsed floating strip (`.vertical-tabs-sidebar-floating`
 * without `.vertical-tabs-sidebar-expanded`), library-tab rows render as
 * icons only — and the library block intentionally does NOT auto-expand the
 * sidebar on hover. Hovering a library-tab row therefore shows the shared
 * hover card (`hoverCardShell`) with the tab's name, in BOTH auto-expand and
 * manual-expand modes. Width follows the manual-mode category hover card:
 * auto-sized to content, capped at `CARD_MAX_WIDTH` with ellipsis.
 */

import { createEl } from "../render/dom";
import { SIDEBAR_ID } from "../render/styles";
import {
  getCardOwner,
  getCardTarget,
  hideCard,
  hideCardNow,
  isCardShown,
  showCard,
} from "./hoverCardShell";

const SHOW_DELAY_MS = 150;
const HIDE_DELAY_MS = 150;
/** Same width rule as the manual-mode category hover card. */
const CARD_MAX_WIDTH = 280;

const LIBRARY_ROW_SELECTOR =
  ".vertical-tabs-library-tabs > .vertical-tabs-home-btn[data-tab-id]";

let _showTimeout: ReturnType<typeof setTimeout> | null = null;
let _pendingRow: HTMLElement | null = null;
let _hoveredRow: HTMLElement | null = null;
let _dismissedRow: HTMLElement | null = null;
let _sidebarObserver: MutationObserver | null = null;

function clearShowTimeout(): void {
  if (_showTimeout) {
    clearTimeout(_showTimeout);
    _showTimeout = null;
  }
  _pendingRow = null;
}

function shouldShow(doc: Document): boolean {
  const sidebar = doc.getElementById(SIDEBAR_ID);
  if (!sidebar?.classList.contains("vertical-tabs-sidebar-floating")) {
    return false;
  }
  if (sidebar.classList.contains("vertical-tabs-sidebar-expanded")) {
    return false;
  }
  if (sidebar.classList.contains("vertical-tabs-sidebar-minimal")) {
    return false;
  }
  if (
    sidebar.classList.contains("vertical-tabs-sidebar-resize-handle-hover")
  ) {
    return false;
  }
  if (sidebar.classList.contains("vt-hover-locked")) {
    return false;
  }
  return true;
}

function findLibraryRow(node: EventTarget | null): HTMLElement | null {
  if (!node || (node as Node).nodeType !== 1) return null;
  const row = (node as Element).closest(
    LIBRARY_ROW_SELECTOR,
  ) as HTMLElement | null;
  if (!row) return null;
  if (
    row.hasAttribute("data-vt-source-proxy") ||
    row.classList.contains("vt-library-row-closing") ||
    row.classList.contains("vt-library-source-collapsed")
  ) {
    return null;
  }
  return row;
}

function readRowTitle(row: HTMLElement): string {
  const titleEl = row.querySelector(".vertical-tabs-home-btn-title");
  return (
    titleEl?.textContent?.trim() ||
    row.title?.trim() ||
    row.dataset.tabId ||
    ""
  );
}

function showLibraryCard(doc: Document, target: HTMLElement): void {
  const doShow = () => {
    if (!target.isConnected || _dismissedRow === target || !shouldShow(doc)) {
      return;
    }
    const title = readRowTitle(target);
    void showCard(
      doc,
      "library",
      target,
      { width: "auto", maxWidth: CARD_MAX_WIDTH },
      (card) => {
        card.innerHTML = "";
        const titleEl = createEl(doc, "div");
        titleEl.style.cssText =
          "font-weight: 600; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;";
        titleEl.textContent = title;
        card.appendChild(titleEl);
      },
    );
  };

  if (isCardShown(doc)) {
    clearShowTimeout();
    doShow();
    return;
  }
  clearShowTimeout();
  _pendingRow = target;
  _showTimeout = setTimeout(() => {
    _showTimeout = null;
    _pendingRow = null;
    doShow();
  }, SHOW_DELAY_MS);
}

function isShowActiveFor(doc: Document, row: HTMLElement): boolean {
  return (
    (_showTimeout !== null && _pendingRow === row) ||
    (isCardShown(doc) &&
      getCardOwner() === "library" &&
      getCardTarget() === row)
  );
}

/**
 * Shared pointer tracking for `mouseover` and `mousemove`. Driving off
 * `mousemove` as well as `mouseover` guarantees that slowly crossing the
 * right-edge resize strip (which suppresses the card on entry) still starts
 * the show timer on the next mouse-move pixel once the cursor is past the
 * strip — even if the mouse never changes target element again.
 */
function handlePointerMove(doc: Document, event: MouseEvent): void {
  const row = findLibraryRow(event.target);
  if (row !== _hoveredRow) {
    _hoveredRow = row;
    if (_dismissedRow && row !== _dismissedRow) _dismissedRow = null;
    if (!row) {
      clearShowTimeout();
      hideCard(doc, "library", HIDE_DELAY_MS);
      return;
    }
    // Entered a different row: drop any stale timeout belonging to another row.
    if (_pendingRow && _pendingRow !== row) clearShowTimeout();
  }
  if (!row) return;
  if (!shouldShow(doc)) {
    if (_showTimeout !== null) clearShowTimeout();
    return;
  }
  if (_dismissedRow === row) return;
  if (isShowActiveFor(doc, row)) return;
  showLibraryCard(doc, row);
}

function handleHoverEnd(doc: Document): void {
  _hoveredRow = null;
  _dismissedRow = null;
  clearShowTimeout();
  hideCard(doc, "library", HIDE_DELAY_MS);
}

function handleMouseOut(doc: Document, event: MouseEvent): void {
  if (!_hoveredRow) return;
  const related = event.relatedTarget as Node | null;
  if (related && _hoveredRow.contains(related)) return;
  handleHoverEnd(doc);
}

function handleDismiss(event: Event): void {
  const target = event.target as Node | null;
  const doc =
    target?.ownerDocument ?? ((event.target as Document | null) || null);
  if (!doc || typeof doc.getElementById !== "function") return;
  if (event.type === "vertical-tabs:resize-start") {
    // Crossing the resize strip suppresses/hides any visible card, but must
    // NOT permanently dismiss the hovered row — once the pointer leaves the
    // strip, pointer tracking resumes automatically.
    clearShowTimeout();
    hideCard(doc, "library", 0);
    return;
  }
  const onLibraryRow = findLibraryRow(target);
  if (!onLibraryRow) return;
  clearShowTimeout();
  _hoveredRow = onLibraryRow;
  if (event.type === "dragstart") {
    _dismissedRow = null;
    _hoveredRow = null;
    hideCard(doc, "library", 0);
  } else {
    // Click / contextmenu: stay suppressed until the pointer leaves this row.
    _dismissedRow = onLibraryRow;
    hideCardNow(doc, "library");
  }
}

function handleRendered(event: Event): void {
  const node = event.target as Node;
  const doc = node?.ownerDocument ?? (node as Document | null);
  if (!doc) return;
  if (_hoveredRow && !_hoveredRow.isConnected) _hoveredRow = null;
  if (_dismissedRow && !_dismissedRow.isConnected) _dismissedRow = null;
  if (getCardOwner() !== "library") return;
  const currentTarget = getCardTarget();
  if (!currentTarget || !currentTarget.isConnected || !shouldShow(doc)) {
    hideCardNow(doc, "library");
  }
}

const DOC_LISTENERS_KEY = "__vtLibraryHoverCardListeners";

export function initLibraryHoverCard(doc: Document): void {
  const onMove = (e: Event) => handlePointerMove(doc, e as MouseEvent);
  const onOut = (e: Event) => handleMouseOut(doc, e as MouseEvent);
  const listeners: Array<[string, EventListener, boolean?]> = [
    ["mouseover", onMove],
    ["mousemove", onMove],
    ["mouseout", onOut],
    ["click", handleDismiss],
    ["contextmenu", handleDismiss, true],
    ["dragstart", handleDismiss, true],
    ["vertical-tabs:resize-start", handleDismiss],
    ["vertical-tabs:rendered", handleRendered],
  ];
  for (const [type, fn, capture] of listeners) {
    doc.addEventListener(type, fn, capture);
  }
  (doc as any)[DOC_LISTENERS_KEY] = listeners;

  // Auto-expand / collapse or mode switches can change sidebar classes while
  // the cursor stays over the same library row (no mouseout fires). Hide the
  // card as soon as the row's titles become visible again.
  const win = doc.defaultView;
  const sidebar = doc.getElementById(SIDEBAR_ID);
  if (win?.MutationObserver && sidebar) {
    const observer = new win.MutationObserver(() => {
      if (!shouldShow(doc)) {
        clearShowTimeout();
        if (getCardOwner() === "library") hideCard(doc, "library", 0);
        return;
      }
      // Resize-edge class just cleared (e.g. pointer moved left off the
      // right-edge strip): if the cursor is still resting on a library row
      // and no card/timeout is active for it yet, start its card now.
      if (
        _hoveredRow &&
        _hoveredRow.isConnected &&
        _dismissedRow !== _hoveredRow &&
        _hoveredRow.matches(":hover") &&
        !isShowActiveFor(doc, _hoveredRow)
      ) {
        showLibraryCard(doc, _hoveredRow);
      }
    });
    _sidebarObserver = observer;
    observer.observe(sidebar, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }
}

export function destroyLibraryHoverCard(doc: Document): void {
  const fns = (doc as any)[DOC_LISTENERS_KEY] as
    | Array<[string, EventListener, boolean?]>
    | undefined;
  if (fns) {
    for (const [type, fn, capture] of fns) {
      doc.removeEventListener(type, fn, capture);
    }
    delete (doc as any)[DOC_LISTENERS_KEY];
  }
  _sidebarObserver?.disconnect();
  _sidebarObserver = null;
  _hoveredRow = null;
  _dismissedRow = null;
  clearShowTimeout();
  hideCardNow(doc, "library");
}
