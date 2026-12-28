/**
 * Shared sidebar DOM accessors / creators.
 *
 * Extracted from `sidebar.ts` during the wave-5 split so that both
 * `sidebar.ts` and `animation.ts` can share the same element lookups without a
 * module cycle (`animation.ts` must not import `sidebar.ts`). No per-doc state
 * and no animation logic lives here.
 */
import {
  MAX_PANEL_WIDTH,
  SIDEBAR_ID,
  SPLITTER_ID,
  WRAPPER_ID,
} from "../render/styles";
import { clearWidthObserver } from "./state";
import {
  clearContextPaneOffset,
  observeContextPaneOffset,
} from "./contextPaneLayout";
import {
  clearItemPaneAutoCollapse,
  observeItemPaneAutoCollapse,
} from "./itemPaneCollapse";

/** Default floating-sidebar width (px); used by the pref migration module. */
export const DEFAULT_WIDTH = 260;
export const MIN_WIDTH = 160;
export const MAX_WIDTH = Number.parseInt(MAX_PANEL_WIDTH, 10);
/** Class of the drag-to-resize handle inside the sidebar. */
export const RESIZE_HANDLE_CLASS = "vertical-tabs-resize-handle";

function vtLog(msg: string): void {
  Zotero.logError(new Error("[BVT] " + msg));
}

export function getSidebar(doc: Document): HTMLElement | null {
  return doc.getElementById(SIDEBAR_ID) as HTMLElement | null;
}

export function getCategoriesContainer(doc: Document): HTMLElement | null {
  return (
    (doc.querySelector(
      `#${SIDEBAR_ID} .vertical-tabs-categories`,
    ) as HTMLElement) || null
  );
}

/**
 * Create or retrieve the wrapper <vbox> and <splitter> inside
 * <hbox id="browser">, placed before <deck id="tabs-deck">.
 * This makes the VT appear above both the main page and the reader page.
 */
export function findOrCreateWrapper(
  doc: Document,
): { wrapper: HTMLElement; splitter: HTMLElement } | null {
  let wrapper = doc.getElementById(WRAPPER_ID) as HTMLElement | null;
  let splitter = doc.getElementById(SPLITTER_ID) as HTMLElement | null;
  if (wrapper && splitter) {
    observeContextPaneOffset(doc, wrapper, splitter);
    observeItemPaneAutoCollapse(doc, wrapper);
    return { wrapper, splitter };
  }

  const browser = doc.getElementById("browser");
  const tabsDeck = doc.getElementById("tabs-deck");

  vtLog(
    "findOrCreateWrapper: browser=" +
      (browser ? browser.tagName : "null") +
      " tabsDeck=" +
      (tabsDeck ? tabsDeck.tagName : "null") +
      " tabsDeckParent=" +
      (tabsDeck?.parentNode
        ? (tabsDeck.parentNode as Element).tagName || "#document"
        : "null"),
  );

  if (!browser || !tabsDeck) {
    return null;
  }

  const xulNS = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
  const createXul = (tag: string): HTMLElement => {
    const create = (doc as any).createXULElement as
      | ((tag: string) => HTMLElement)
      | undefined;
    if (create) {
      return create.call(doc, tag);
    }
    return doc.createElementNS(xulNS, tag) as HTMLElement;
  };

  function safeInsert(node: Node, before: Node | null): void {
    if (before && before.parentNode) {
      before.parentNode.insertBefore(node, before);
    } else if (browser) {
      browser.appendChild(node);
    }
  }

  if (!wrapper) {
    wrapper = createXul("vbox");
    wrapper.id = WRAPPER_ID;
    wrapper.setAttribute("flex", "0");
    wrapper.style.position = "relative";
    wrapper.style.overflow = "visible";
    wrapper.style.flexShrink = "0";
    wrapper.style.minWidth = `${MIN_WIDTH}px`;
    wrapper.style.maxWidth = `${MAX_WIDTH}px`;
    safeInsert(wrapper, tabsDeck);
  }

  if (!splitter) {
    splitter = createXul("splitter");
    splitter.id = SPLITTER_ID;
    splitter.setAttribute("collapse", "none");
    splitter.style.flexShrink = "0";
    safeInsert(splitter, tabsDeck);
  }

  observeContextPaneOffset(doc, wrapper, splitter);
  observeItemPaneAutoCollapse(doc, wrapper);
  return { wrapper, splitter };
}

function getWrapper(doc: Document): HTMLElement | null {
  return doc.getElementById(WRAPPER_ID) as HTMLElement | null;
}

function getSplitter(doc: Document): HTMLElement | null {
  return doc.getElementById(SPLITTER_ID) as HTMLElement | null;
}

export function removeWrapper(doc: Document): void {
  clearContextPaneOffset(doc);
  clearItemPaneAutoCollapse(doc, true);
  getWrapper(doc)?.remove();
  getSplitter(doc)?.remove();
  clearWidthObserver(doc);
}

export function setResizeHandleVisible(doc: Document, visible: boolean): void {
  const sidebar = getSidebar(doc);
  if (!sidebar) return;
  const handle = sidebar.querySelector(
    `.${RESIZE_HANDLE_CLASS}`,
  ) as HTMLElement | null;
  if (!handle) return;
  handle.style.display = visible ? "" : "none";
}

export function applySidebarClasses(
  sidebar: HTMLElement,
  mode: "pinned" | "floating",
): void {
  sidebar.classList.remove("vertical-tabs-sidebar-pinned");
  sidebar.classList.remove("vertical-tabs-sidebar-floating");
  sidebar.classList.add(
    mode === "pinned"
      ? "vertical-tabs-sidebar-pinned"
      : "vertical-tabs-sidebar-floating",
  );
}
