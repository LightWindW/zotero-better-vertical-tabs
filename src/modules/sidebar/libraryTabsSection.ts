/**
 * Upper "library tabs" section of the VT sidebar (Zotero 11+).
 *
 * Zotero 11 supports multiple library tabs per window, each with its own
 * collection / search / item selection. Unlike the old single "home" button
 * (which hardcoded `zotero-pane` and only appeared while the native tab bar
 * was hidden), this section mirrors *every* library tab from
 * `win.Zotero_Tabs._tabs` in its native order, always visible at the top of
 * the sidebar, above the separator and the normal (item) tab area.
 *
 * Title and icon are cloned from the native tab bar DOM so they follow the
 * current library / collection location and theme exactly, even for tabs
 * whose library view has been unloaded.
 *
 * Drag-and-drop (dropping collections/searches to create library tabs, and
 * reordering library tabs) lives in ../drag/libraryTabDrop.ts.
 */

import { config } from "../../../package.json";
import { SIDEBAR_ID } from "../render/styles";
import { getZoteroTabs } from "../track/itemTracker";
import { createEl } from "../render/dom";
import {
  canCloseLibraryTab,
  canDragLibraryTab,
  isLibraryTabId,
} from "../utils/libraryTabs";
import { showLibraryTabContextMenu } from "../render/contextMenu";

export const LIBRARY_BLOCK_CLASS = "vertical-tabs-home-block";
export const LIBRARY_LIST_CLASS = "vertical-tabs-library-tabs";
export const LIBRARY_BTN_CLASS = "vertical-tabs-home-btn";
export const LIBRARY_ICON_CLASS = "vertical-tabs-home-btn-icon";
export const LIBRARY_TITLE_CLASS = "vertical-tabs-home-btn-title";
export const LIBRARY_CLOSE_CLASS = "vertical-tabs-item-close";
export const LIBRARY_CLOSABLE_CLASS = "vt-library-closable";
export const LIBRARY_SEPARATOR_CLASS = "vertical-tabs-home-separator";
export const LIBRARY_EMPTY_CLASS = "vertical-tabs-library-empty";
export const LIBRARY_INDICATOR_CLASS = "vertical-tabs-library-drop-indicator";
export const LIBRARY_SOURCE_COLLAPSED_CLASS = "vt-library-source-collapsed";
export const LIBRARY_CLOSING_CLASS = "vt-library-row-closing";
export const LIBRARY_ENTERING_CLASS = "vt-library-row-entering";
export const LIBRARY_ENTERING_FADE_CLASS = "vt-library-row-entering-fade";
export const LIBRARY_PINNED_CLASS = "vt-library-tab-pinned";
export const LIBRARY_TRANSFER_TYPE = "application/x-vt-library-tab";
/** Drag type used by library-level rows in Zotero's main-pane collection tree. */
export const LIBRARY_ENTRY_TRANSFER_TYPE = "application/x-vt-library-entry";

const TAB_BAR_CONTAINER_ID = "tab-bar-container";
const TAB_BAR_OBSERVER_KEY = "__vtLibraryTabsBarObserver";
const FRAME_STATE_KEY = "__vtLibraryTabsSyncFrame";

export interface LibraryTabEntry {
  id: string;
  title: string;
  pinned: boolean;
  nativeIndex: number;
  movable?: boolean;
}

const initializedDocs = new Set<Document>();
let _notifierID: string | null = null;

function getSidebar(doc: Document): HTMLElement | null {
  return doc.getElementById(SIDEBAR_ID) as HTMLElement | null;
}

export function getLibraryBlock(doc: Document): HTMLElement | null {
  return (getSidebar(doc)?.querySelector(`.${LIBRARY_BLOCK_CLASS}`) ??
    null) as HTMLElement | null;
}

export function getLibraryList(doc: Document): HTMLElement | null {
  return (getLibraryBlock(doc)?.querySelector(`.${LIBRARY_LIST_CLASS}`) ??
    null) as HTMLElement | null;
}

/**
 * True when a pointer Y coordinate falls inside the upper library-tabs block
 * (including its empty placeholder and separator). Used by the normal-tab
 * drag features ("new category", "before first" gap) to keep their previews
 * strictly below the separator.
 */
export function isLibrarySectionPointer(
  doc: Document,
  clientY: number,
): boolean {
  const block = getLibraryBlock(doc);
  if (!block?.isConnected) return false;
  const rect = block.getBoundingClientRect();
  return rect.height > 0 && clientY >= rect.top && clientY < rect.bottom;
}

/** All library tabs in native order, with their native `_tabs` indices. */
export function getLibraryTabEntries(doc: Document): LibraryTabEntry[] {
  const ztabs = getZoteroTabs(doc);
  const internal = (ztabs as any)?._tabs as any[] | undefined;
  if (!internal) return [];
  const result: LibraryTabEntry[] = [];
  internal.forEach((tab, nativeIndex) => {
    const id = String(tab.id ?? "");
    if (isLibraryTabId(ztabs, id)) {
      result.push({
        id,
        title: String(tab.title ?? ""),
        pinned: !!tab.pinned,
        nativeIndex,
        movable: tab.movable !== false,
      });
    }
  });
  return result;
}

/** Close a library tab through Zotero's native API (guarded by tab count). */
export function closeLibraryTab(doc: Document, tabId: string): void {
  const ztabs = getZoteroTabs(doc);
  const entries = getLibraryTabEntries(doc);
  if (!canCloseLibraryTab(ztabs, tabId, entries.length)) return;
  try {
    (ztabs as any).close(tabId);
  } catch (error) {
    Zotero.logError(
      new Error(`[BVT] Failed to close library tab: ${String(error)}`),
    );
  }
}

function createLibraryRow(doc: Document, tabId: string): HTMLElement {
  const row = createEl(doc, "div", LIBRARY_BTN_CLASS);
  row.dataset.tabId = tabId;
  row.setAttribute("role", "button");
  row.appendChild(createEl(doc, "div", "vt-row-surface"));
  row.appendChild(createEl(doc, "span", LIBRARY_ICON_CLASS));
  row.appendChild(createEl(doc, "span", LIBRARY_TITLE_CLASS));
  const closeBtn = createEl(doc, "div", LIBRARY_CLOSE_CLASS);
  closeBtn.textContent = "×";
  closeBtn.setAttribute("role", "button");
  closeBtn.addEventListener("click", (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    closeLibraryTab(doc, tabId);
  });
  closeBtn.addEventListener("mousedown", (e: MouseEvent) => {
    e.stopPropagation();
  });
  row.appendChild(closeBtn);

  row.addEventListener("click", (e: MouseEvent) => {
    if (e.button !== 0) return;
    getZoteroTabs(doc)?.select(tabId);
  });
  row.addEventListener("mousedown", (e: MouseEvent) => {
    // Suppress Firefox's middle-click autoscroll before auxclick closes.
    if (e.button === 1) e.preventDefault();
  });
  row.addEventListener("auxclick", (e: MouseEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    closeLibraryTab(doc, tabId);
  });
  row.addEventListener("contextmenu", (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    showLibraryTabContextMenu(doc, tabId, e.clientX, e.clientY, row);
  });
  return row;
}

function updateLibraryRow(
  doc: Document,
  row: HTMLElement,
  entry: LibraryTabEntry,
  selectedId: string,
  ztabs: _ZoteroTypes.Zotero_Tabs | undefined,
  totalLibraryTabs: number,
): void {
  const iconEl = row.querySelector(
    `.${LIBRARY_ICON_CLASS}`,
  ) as HTMLElement | null;
  const titleEl = row.querySelector(
    `.${LIBRARY_TITLE_CLASS}`,
  ) as HTMLElement | null;
  if (!iconEl || !titleEl) return;

  const nativeTab = doc.querySelector(
    `#${TAB_BAR_CONTAINER_ID} .tab[data-id="${CSS.escape(entry.id)}"]`,
  ) as HTMLElement | null;

  const title =
    nativeTab?.querySelector(".tab-name")?.textContent?.trim() || entry.title;
  if (titleEl.textContent !== title) {
    titleEl.textContent = title;
  }
  // Never set the native `title` tooltip: it shows a duplicate "Category X"
  // bubble next to the custom hover card, and Gecko's native tooltip popup
  // interrupts row hover when the cursor moves slowly across the edge.
  if (row.hasAttribute("title")) row.removeAttribute("title");
  iconEl.removeAttribute("title");
  titleEl.removeAttribute("title");

  // Clone the native icon node (wrapped in a `.tab` span because Zotero's
  // icon CSS keys off ancestor tab classes) so theming matches exactly.
  const nativeIcon = nativeTab?.querySelector(".tab-icon");
  if (nativeIcon) {
    const nextHtml = (nativeIcon as HTMLElement).outerHTML;
    const currentHtml = (
      iconEl.firstElementChild?.firstElementChild as HTMLElement | null
    )?.outerHTML;
    if (nextHtml !== currentHtml) {
      iconEl.innerHTML = "";
      const wrapper = createEl(doc, "span", "tab");
      wrapper.style.display = "contents";
      wrapper.appendChild(nativeIcon.cloneNode(true));
      iconEl.appendChild(wrapper);
    }
  }

  row.classList.toggle("active", selectedId === entry.id);
  row.classList.toggle(LIBRARY_PINNED_CLASS, entry.pinned);
  row.classList.toggle(
    LIBRARY_CLOSABLE_CLASS,
    canCloseLibraryTab(ztabs, entry.id, totalLibraryTabs),
  );
  // Library tabs (including pinned ones) can be reordered once >=2 exist.
  row.draggable = canDragLibraryTab(ztabs, entry, totalLibraryTabs);
}

const SYNC_HOLD_KEY = "__vtLibraryTabsSyncHold";
const SYNCED_ONCE_KEY = "__vtLibraryTabsSyncedOnce";
const ROW_EXPAND_SUPPRESS_KEY = "__vtLibraryTabsSuppressRowExpand";

/**
 * When a drop preview gap (or a pinned drag proxy) already occupies the new
 * row's height, the row must appear in place without a zero-height expansion
 * animation, otherwise the whole library section would dip and grow again.
 */
export function setLibraryRowExpandSuppressed(
  doc: Document,
  suppress: boolean,
): void {
  if (suppress) {
    (doc as any)[ROW_EXPAND_SUPPRESS_KEY] = true;
  } else {
    delete (doc as any)[ROW_EXPAND_SUPPRESS_KEY];
  }
}

/**
 * Hold / release library-section DOM syncing across a library-tab float drag
 * and its landing/cancel flight. While the original row is floating outside
 * the list, `list` only contains its synthetic source proxy — syncing against
 * native tabs mid-flight would mistake the proxy for the real row (moving it
 * around, updating its icon/innerHTML, or creating a duplicate row).
 * Releasing the hold runs one immediate sync to reconcile with native order.
 */
export function setLibraryTabsSyncHold(doc: Document, hold: boolean): void {
  if (hold) {
    (doc as any)[SYNC_HOLD_KEY] = true;
    return;
  }
  const had = !!(doc as any)[SYNC_HOLD_KEY];
  delete (doc as any)[SYNC_HOLD_KEY];
  if (had) {
    const prevSuppress = !!(doc as any)[ROW_EXPAND_SUPPRESS_KEY];
    setLibraryRowExpandSuppressed(doc, true);
    try {
      syncLibraryTabsSection(doc);
    } finally {
      setLibraryRowExpandSuppressed(doc, prevSuppress);
    }
  }
}

/**
 * Collapse a removed row smoothly (height/margins/padding -> 0) and remove it
 * once the transition finishes. Keeping the row in flow while it shrinks lets
 * every following library row and everything below the section move upward
 * continuously instead of jumping by one row on the close frame.
 */
function animateRowOut(doc: Document, row: HTMLElement): void {
  const win = doc.defaultView;
  if (!win) {
    row.remove();
    return;
  }
  const startHeight = row.getBoundingClientRect().height || row.offsetHeight;
  row.style.height = `${startHeight}px`;
  // Stop any in-progress enter animation only after pinning its current visual
  // height inline — CSS animations override inline height and would otherwise
  // block the collapse transition.
  row.classList.remove(LIBRARY_ENTERING_CLASS, LIBRARY_ENTERING_FADE_CLASS);
  void row.offsetHeight;
  row.classList.add(LIBRARY_CLOSING_CLASS);
  row.style.height = "0px";
  row.style.minHeight = "0px";
  row.style.marginTop = "0px";
  row.style.marginBottom = "0px";
  row.style.paddingTop = "0px";
  row.style.paddingBottom = "0px";
  row.style.opacity = "0";
  win.setTimeout(() => {
    row.remove();
  }, 240);
}

/** Mirror the current library tabs into the sidebar section. */
export function syncLibraryTabsSection(doc: Document): void {
  if ((doc as any)[SYNC_HOLD_KEY]) return;
  const block = getLibraryBlock(doc);
  const list = getLibraryList(doc);
  if (!block || !list) return;

  const ztabs = getZoteroTabs(doc);
  const entries = getLibraryTabEntries(doc);
  const selectedId = String((ztabs as any)?.selectedID ?? "");

  const existing = new Map<string, HTMLElement>();
  for (const row of Array.from<HTMLElement>(
    list.querySelectorAll(
      `:scope > .${LIBRARY_BTN_CLASS}:not([data-vt-source-proxy]):not(.${LIBRARY_CLOSING_CLASS})`,
    ),
  )) {
    const id = row.dataset.tabId ?? "";
    if (id) existing.set(id, row);
  }
  const keep = new Set(entries.map((entry) => entry.id));
  for (const [id, row] of existing) {
    if (!keep.has(id)) animateRowOut(doc, row);
  }

  // Only rows created AFTER the initial population (new library tab opened by
  // drag-drop / native + button) animate in; the initial render stays instant.
  const animateNewRows = !!(doc as any)[SYNCED_ONCE_KEY];
  const suppressRowExpand = !!(doc as any)[ROW_EXPAND_SUPPRESS_KEY];
  const win = doc.defaultView;
  entries.forEach((entry, index) => {
    let row = existing.get(entry.id);
    const created = !row;
    if (!row) row = createLibraryRow(doc, entry.id);
    updateLibraryRow(doc, row, entry, selectedId, ztabs, entries.length);
    // Compare against library rows only — a drop indicator appended to the
    // list is position:absolute and must not shift the insertion reference.
    const currentRow = list
      .querySelectorAll<HTMLElement>(
        `:scope > .${LIBRARY_BTN_CLASS}:not([data-vt-source-proxy]):not(.${LIBRARY_CLOSING_CLASS})`,
      )
      .item(index);
    if (currentRow !== row) list.insertBefore(row, currentRow ?? null);
    if (created && animateNewRows) {
      row.classList.remove(LIBRARY_ENTERING_CLASS, LIBRARY_ENTERING_FADE_CLASS);
      // Full expansion animates the library section's height so everything
      // below glides; a reserved drop gap only needs the fade-in.
      const enterClass = suppressRowExpand
        ? LIBRARY_ENTERING_FADE_CLASS
        : LIBRARY_ENTERING_CLASS;
      row.classList.add(enterClass);
      win?.setTimeout(() => {
        row?.classList.remove(enterClass);
      }, 340);
    }
  });

  (doc as any)[SYNCED_ONCE_KEY] = true;
  block.classList.toggle("is-empty", entries.length === 0);
}

interface FrameState {
  rafId: number | null;
  dirty: boolean;
}

function scheduleLibraryTabsSync(doc: Document): void {
  const win = doc.defaultView;
  if (!win) return;
  let state = (doc as any)[FRAME_STATE_KEY] as FrameState | undefined;
  if (!state) {
    state = { rafId: null, dirty: false };
    (doc as any)[FRAME_STATE_KEY] = state;
  }
  state.dirty = true;
  if (state.rafId !== null) return;
  // Leading sync: React may render the tab bar while the window is hidden.
  syncLibraryTabsSection(doc);
  state.dirty = false;
  if (typeof win.requestAnimationFrame !== "function") return;
  state.rafId = win.requestAnimationFrame(() => {
    const frame = (doc as any)[FRAME_STATE_KEY] as FrameState | undefined;
    if (!frame) return;
    frame.rafId = null;
    if (!frame.dirty) return;
    frame.dirty = false;
    syncLibraryTabsSection(doc);
  });
}

/** Watch the React-rendered native tab bar for title/icon/selection changes. */
export function ensureLibraryTabsBarObserver(doc: Document): void {
  if ((doc as any)[TAB_BAR_OBSERVER_KEY]) return;
  const tabBar = doc.getElementById(TAB_BAR_CONTAINER_ID);
  const win = doc.defaultView;
  if (!tabBar || !win) return;
  const observer = new win.MutationObserver(() => {
    // Read-only against the tab bar; writes only touch the VT sidebar.
    scheduleLibraryTabsSync(doc);
  });
  observer.observe(tabBar, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  (doc as any)[TAB_BAR_OBSERVER_KEY] = observer;
}

function destroyLibraryTabsBarObserver(doc: Document): void {
  const observer = (doc as any)[TAB_BAR_OBSERVER_KEY] as
    | MutationObserver
    | undefined;
  observer?.disconnect();
  delete (doc as any)[TAB_BAR_OBSERVER_KEY];
}

function ensureNotifier(): void {
  if (_notifierID) return;
  _notifierID = Zotero.Notifier.registerObserver(
    {
      notify: (event, type) => {
        if (type !== "tab") return;
        if (
          event !== "add" &&
          event !== "remove" &&
          event !== "close" &&
          event !== "select" &&
          event !== "modify"
        ) {
          return;
        }
        for (const doc of initializedDocs) {
          scheduleLibraryTabsSync(doc);
        }
      },
    },
    ["tab"],
    `${config.addonRef}-library-tabs-section`,
    100,
  );
}

function buildBlock(doc: Document): HTMLElement {
  const block = createEl(doc, "div", LIBRARY_BLOCK_CLASS);
  block.appendChild(createEl(doc, "div", LIBRARY_LIST_CLASS));
  const empty = createEl(doc, "div", LIBRARY_EMPTY_CLASS);
  empty.textContent = " ";
  block.appendChild(empty);
  block.appendChild(createEl(doc, "div", LIBRARY_SEPARATOR_CLASS));
  return block;
}

/** Create the always-visible library tabs section and start syncing it. */
export function initLibraryTabsSection(doc: Document): void {
  const sidebar = getSidebar(doc);
  if (!sidebar) return;
  let block = getLibraryBlock(doc);
  if (!block) {
    block = buildBlock(doc);
    const categories = sidebar.querySelector(".vertical-tabs-categories");
    sidebar.insertBefore(block, categories);
  }

  initializedDocs.add(doc);
  ensureNotifier();
  ensureLibraryTabsBarObserver(doc);
  syncLibraryTabsSection(doc);
}

/** Remove the section and release the observers/notifier for this window. */
export function destroyLibraryTabsSection(
  doc: Document,
  removeDom = true,
): void {
  const state = (doc as any)[FRAME_STATE_KEY] as FrameState | undefined;
  if (state?.rafId !== null && state?.rafId !== undefined) {
    try {
      doc.defaultView?.cancelAnimationFrame(state.rafId);
    } catch {
      // Window may already be gone.
    }
  }
  delete (doc as any)[FRAME_STATE_KEY];
  delete (doc as any)[SYNCED_ONCE_KEY];
  delete (doc as any)[ROW_EXPAND_SUPPRESS_KEY];
  destroyLibraryTabsBarObserver(doc);
  // On window close the whole DOM is discarded by Gecko; do NOT remove nodes
  // from a tearing-down document (avoids layout/mutation churn during unload).
  if (removeDom) {
    getLibraryBlock(doc)?.remove();
  }
  initializedDocs.delete(doc);
  if (initializedDocs.size === 0 && _notifierID) {
    Zotero.Notifier.unregisterObserver(_notifierID);
    _notifierID = null;
  }
}
