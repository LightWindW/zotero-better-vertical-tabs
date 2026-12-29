import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import {
  addCategory,
  addCategoryAtTop,
  assignItemToCategory,
  cleanStaleTabIds,
  createCategorySnapshot,
  createDefaultData,
  deleteCategory,
  findItemIdForTab,
  insertItemsIntoCategoryAt,
  insertUncategorizedItemsAt,
  loadData,
  removeItemFromAllCategories,
  renameCategory,
  reorderCategories,
  reorderItemInCategory,
  reorderUncategorized,
  saveData,
  saveWindowData,
  loadPersistedWindows,
  PersistedWindowRecord,
  ItemSnapshot,
  ItemTabEntry,
  VerticalTabsData,
  restoreCategoryTabIdsAndOrder,
} from "./dataStore";
import {
  getWindowSessionRestoreIndex,
  getWindowRestoredLayoutData,
  getWindowRestoredSourceRecordID,
  getWindowRestoredSyncWindowId,
  getDocSyncWindowId,
  setDocSyncWindowId,
  isDocDissolving,
  setDocClaimedRecordID,
} from "./windowSessionOrder";
import { dispatchVtEvent } from "../core/events";
import {
  getContextMenuColors,
  lightToDark,
  isDarkMode,
} from "../render/colorUtils";
import { getItemDisplayTitle } from "../utils/itemTitle";
import { getPopupStyleSheet } from "../render/popupStyleUtils";
import {
  getLiveOpenTabIds,
  getMainWindows,
  getNonNewLiveEntries,
  getOpenedPDFs,
  getZoteroTabs,
  syncTabOrderToNative,
  removeTabsFromTrackingSilently,
  loadLastReadTimes,
  getLastReadTimes,
  getLastReadItemIds,
  getItemReadTimes,
  getWindowID,
} from "./itemTracker";
import {
  addSavedCategory,
  deleteSavedCategory,
  findSavedCategoryByName,
  loadSavedCategories,
  saveSavedCategories,
} from "../save/savedCategoryStore";
import { showMoreMenu } from "../save/moreMenu";
import { promptOverwriteSavedCategory } from "../save/saveCategoryDialog";
import { showImportCategoryDialog } from "../save/importCategoryDialog";
import { showHelpDialog } from "../save/helpDialog";
import {
  restoreCategory,
  showRestoreWarningDialog,
} from "../save/categoryRestore";
import { openPluginPreferences } from "../save/openPreferences";
import { promptCategoryName } from "../ui/categoryNameDialog";
import {
  animatePopupClose,
  animatePopupOpen,
  placePopupWithinWindow,
} from "../ui/popupAnimation";
import { markNewCategoryEntrance } from "../render/categoryEntrance";
import { holdRenders, releaseRenders } from "../render/uiRenderer";
import { markCategoryColorFade } from "../render/categoryColorFade";
import { animateCategoryExit } from "../render/categoryExit";
import { resolveAfterInsertBefore } from "../drag/categoryDropAction";
import {
  claimContextMenuOpen,
  releaseContextMenuOpen,
  scheduleCollapse,
  setDialogOpen,
  SIDEBAR_ID,
} from "../sidebar/sidebar";
import { moveCategoryToNewWindow } from "./addToNewWindow";
import {
  lockSidebarHoverForContextMenu,
  releaseSidebarHoverLock,
  suppressCard,
} from "../ui/hoverCard";

const PREF_NAMESPACE_CAT = config.prefsPrefix;

/**
 * Zotero 11 multi-window: each main window document has its own sidebar data
 * (categories, uncategorized order, colors, collapsed state). Saving one
 * window never replaces another window's in-memory layout or file record.
 */
const _dataByDoc = new Map<Document, VerticalTabsData>();
const _claimedRecordIDsByDoc = new Map<Document, string>();
const _claimedRecordIDs = new Set<string>();
let _lastAddCatTime = 0;

function getWinForDoc(doc: Document): Window | undefined {
  return (
    (doc.defaultView as Window | null) ??
    getMainWindows().find((w) => w.document === doc) ??
    getMainWindows()[0]
  );
}

function getWindowIDForDoc(doc: Document): string {
  const win = getWinForDoc(doc);
  return win ? getWindowID(win) : "";
}

function isPrimaryDoc(doc: Document): boolean {
  const primaryDoc = getMainWindows()[0]?.document;
  return !primaryDoc || primaryDoc === doc;
}

function getDataForDoc(doc?: Document): VerticalTabsData {
  if (doc) {
    const existing = _dataByDoc.get(doc);
    if (existing) return existing;
  }
  const primaryDoc = getMainWindows()[0]?.document;
  if (primaryDoc) {
    const primary = _dataByDoc.get(primaryDoc);
    if (primary) return primary;
  }
  const first = _dataByDoc.values().next().value as
    | VerticalTabsData
    | undefined;
  return first ?? createDefaultData();
}

function setDataForDoc(doc: Document, data: VerticalTabsData): void {
  _dataByDoc.set(doc, data);
}

function withLiveReadTimes(data: VerticalTabsData): VerticalTabsData {
  return {
    ...data,
    lastReadTimes: getLastReadTimes(),
    lastReadItemIds: getLastReadItemIds(),
    itemReadTimes: getItemReadTimes(),
  };
}

function writeDataForDoc(doc: Document, data: VerticalTabsData): Promise<void> {
  if (isDocDissolving(doc)) return Promise.resolve();
  const windowID = getWindowIDForDoc(doc);
  if (!windowID) return saveData(data);
  const sourceRecordWindowID = _claimedRecordIDsByDoc.get(doc);
  if (sourceRecordWindowID && sourceRecordWindowID !== windowID) {
    // Keep claim ownership attached to this window's new runtime windowID.
    _claimedRecordIDs.delete(sourceRecordWindowID);
    _claimedRecordIDs.add(windowID);
    _claimedRecordIDsByDoc.set(doc, windowID);
    setDocClaimedRecordID(doc, windowID);
  }
  return saveWindowData(
    windowID,
    data,
    undefined,
    sourceRecordWindowID,
    getDocSyncWindowId(doc),
  );
}

function claimWindowRecord(doc: Document, record: PersistedWindowRecord): void {
  const prev = _claimedRecordIDsByDoc.get(doc);
  if (prev) _claimedRecordIDs.delete(prev);
  _claimedRecordIDs.add(record.windowID);
  _claimedRecordIDsByDoc.set(doc, record.windowID);
  setDocClaimedRecordID(doc, record.windowID);
  if (record.syncWindowId && !getDocSyncWindowId(doc)) {
    setDocSyncWindowId(doc, record.syncWindowId);
  }
}

function computeRecordItemOverlap(
  data: VerticalTabsData,
  liveItemIds: Set<number>,
): number {
  const recordItemIds = new Set<number>(data.uncategorizedItemIds);
  for (const cat of data.categories) {
    for (const id of cat.itemIds) recordItemIds.add(id);
  }
  let score = 0;
  for (const id of recordItemIds) {
    if (id && liveItemIds.has(id)) score++;
  }
  return score;
}

/**
 * Pick the persisted layout belonging to THIS window:
 * 1. Exact `windowID` match (same-session re-init / plugin reload).
 * 2. Exact session restore slot (`sessionIndex`): Zotero restores window slots
 *    one by one in `session.json` order; `getWindowSessionRestoreIndex` resolves
 *    this window's slot via its `sessionState` reference in `win.arguments`
 *    (slot 0 for the first window). Works even when every window opens the exact
 *    same items with different groupings. Async init order between windows does
 *    not matter because each window resolves its own fixed slot index.
 * 3. Fallback for records saved before `sessionIndex` existed: highest itemId
 *    overlap with this window's open tabs.
 * 4. Legacy single-layout file -> primary window only; brand-new windows
 *    start with an empty category list instead of cloning another window.
 */
async function loadInitialDataForDoc(doc: Document): Promise<VerticalTabsData> {
  const startupWin = getWinForDoc(doc);
  const restoredSyncWindowId = startupWin
    ? getWindowRestoredSyncWindowId(startupWin)
    : undefined;
  if (restoredSyncWindowId) setDocSyncWindowId(doc, restoredSyncWindowId);

  const { legacy, windows } = await loadPersistedWindows();
  const prevClaim = _claimedRecordIDsByDoc.get(doc);
  if (prevClaim) {
    _claimedRecordIDs.delete(prevClaim);
    _claimedRecordIDsByDoc.delete(doc);
  }
  setDocClaimedRecordID(doc, undefined);

  const available = windows.filter((r) => !_claimedRecordIDs.has(r.windowID));
  const windowID = getWindowIDForDoc(doc);
  const exact = windowID
    ? available.find((r) => r.windowID === windowID)
    : undefined;
  if (exact) {
    claimWindowRecord(doc, exact);
    return exact.data;
  }

  const win = getWinForDoc(doc);

  // Reopened manually closed window: use the exact sidebar layout captured at
  // close time. Rebind its prior persisted record in place when still present.
  const restoredLayout = win ? getWindowRestoredLayoutData(win) : undefined;
  if (win && restoredLayout && typeof restoredLayout === "object") {
    const sourceID = getWindowRestoredSourceRecordID(win);
    const sourceRecord = sourceID
      ? available.find((r) => r.windowID === sourceID)
      : undefined;
    if (sourceRecord) claimWindowRecord(doc, sourceRecord);
    return JSON.parse(JSON.stringify(restoredLayout));
  }

  const restoreSlot = win ? getWindowSessionRestoreIndex(win) : undefined;
  if (typeof restoreSlot === "number") {
    const slotCandidates = available.filter(
      (r) => r.sessionIndex === restoreSlot,
    );
    if (slotCandidates.length === 1) {
      claimWindowRecord(doc, slotCandidates[0]);
      return slotCandidates[0].data;
    }
    if (slotCandidates.length > 1) {
      // Disambiguate stale historical records sharing the same slot index:
      // prefer the layout matching this window's open items; break ties in
      // favor of the most recently appended record.
      const liveIds = new Set(getOpenedPDFs(doc).map((p) => p.itemId));
      let chosen = slotCandidates[slotCandidates.length - 1];
      let bestScore = computeRecordItemOverlap(chosen.data, liveIds);
      for (let i = slotCandidates.length - 2; i >= 0; i--) {
        const score = computeRecordItemOverlap(slotCandidates[i].data, liveIds);
        if (score > bestScore) {
          bestScore = score;
          chosen = slotCandidates[i];
        }
      }
      claimWindowRecord(doc, chosen);
      return chosen.data;
    }
  }

  const liveItemIds = new Set(getOpenedPDFs(doc).map((p) => p.itemId));
  let best: PersistedWindowRecord | undefined;
  let bestScore = 0;
  for (const record of available) {
    if (typeof record.sessionIndex === "number") {
      // Slot-tagged records belong to their sessionIndex window; don't let a
      // manually opened new window steal them via overlap alone.
      continue;
    }
    const score = computeRecordItemOverlap(record.data, liveItemIds);
    if (score > bestScore) {
      bestScore = score;
      best = record;
    }
  }
  if (best && bestScore > 0) {
    claimWindowRecord(doc, best);
    return best.data;
  }

  if (windows.length === 0 && isPrimaryDoc(doc)) return legacy;
  return createDefaultData();
}

interface CategoryHandlers {
  add: EventListener;
  createWithItem: EventListener;
  createWithItems: EventListener;
  moveItems: EventListener;
  assign: EventListener;
  context: EventListener;
  reorder: EventListener;
  reorderCat: EventListener;
  delete: EventListener;
  color: EventListener;
  toggleCollapse: EventListener;
  save: EventListener;
  externalDrop: EventListener;
  tabClosed: EventListener;
  requestSync: EventListener;
  showMoreMenu: EventListener;
  showImportDialog: EventListener;
  showHelpDialog: EventListener;
  importCategory: EventListener;
  openPreferences: EventListener;
  forceReload: EventListener;
}

const HANDLERS_KEY = "__vtCategoryHandlers";
/** Cleanup for the context menu's delayed outside-mousedown closer. */
const menuCloseCleanups = new WeakMap<Document, () => void>();

function dispatchDataChanged(doc: Document): void {
  dispatchVtEvent(doc, "vertical-tabs:data-changed");
}

async function persist(doc: Document): Promise<void> {
  if (isDocDissolving(doc)) return;
  const current = _dataByDoc.get(doc);
  if (!current) return;
  const next = withLiveReadTimes(current);
  _dataByDoc.set(doc, next);
  await writeDataForDoc(doc, next);
  dispatchVtEvent(doc, "vertical-tabs:sync-local-change");
  dispatchDataChanged(doc);
}

function showContextMenu(
  doc: Document,
  categoryId: string,
  x: number,
  y: number,
): void {
  const existing = doc.getElementById("vertical-tabs-context-menu");
  existing?.remove();

  // Keep the originating category header highlighted and block hover on all
  // other sidebar rows/headers until the next click.
  const lockHeader = doc.querySelector<HTMLElement>(
    `.vertical-tabs-category[data-category-id="${CSS.escape(categoryId)}"] .vertical-tabs-category-header`,
  );
  if (lockHeader) lockSidebarHoverForContextMenu(doc, lockHeader);
  else releaseSidebarHoverLock(doc);
  suppressCard(doc);

  const mc = getContextMenuColors(doc);

  const menu = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  menu.id = "vertical-tabs-context-menu";
  menu.style.cssText = `
    position: fixed;
    left: ${x}px;
    top: ${y}px;
    z-index: 100000;
    padding: 4px 0;
    min-width: 120px;
    font-family: message-box;
    ${getPopupStyleSheet(doc)}
  `;

  // Assigned when the suppression is claimed below; the item/closeMenu
  // callbacks only run afterwards, so this is always the real token.
  let menuToken: object = {};

  // ── Color picker row ──
  const prefColors = getCategoryColors();
  const colorRow = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  colorRow.style.cssText =
    "display: flex; gap: 4px; padding: 4px 8px 6px; justify-content: center;";
  const dark = isDarkMode(doc);
  for (const c of prefColors) {
    const swatch = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    const currentColor = getDataForDoc(doc).categories.find(
      (cat) => cat.id === categoryId,
    )?.color;
    // #F2F2F2 is "no color" — show #303030 in dark mode
    const displayColor = dark
      ? c.toUpperCase() === "#F2F2F2"
        ? "#303030"
        : lightToDark(c)
      : c;
    const isSelectedSwatch =
      c.toUpperCase() === "#F2F2F2"
        ? !currentColor || currentColor.toUpperCase() === "#F2F2F2"
        : currentColor === c;
    const baseBorder = isSelectedSwatch
      ? "1.5px solid #6C6C6C"
      : mc.swatchBorder;
    const hoverBorder = "1.8px solid #6C6C6C";
    swatch.style.cssText = `
      width: 18px; height: 18px; border-radius: 3px; cursor: default;
      box-sizing: border-box;
      background: ${displayColor};
      border: ${baseBorder};
      transition: border-color 0.12s ease, border-width 0.12s ease;
    `;
    swatch.addEventListener("mouseenter", () => {
      swatch.style.border = hoverBorder;
    });
    swatch.addEventListener("mouseleave", () => {
      swatch.style.border = baseBorder;
    });
    swatch.addEventListener("click", () => {
      animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
      const current = getDataForDoc(doc);
      const cat = current.categories.find((cat) => cat.id === categoryId);
      if (cat) {
        // Mark before persist so the render post-processing can replay the
        // old→new color cross-fade on the freshly rendered wrapper.
        markCategoryColorFade(doc, {
          categoryId,
          oldColor: cat.color,
          newColor: c === "#F2F2F2" ? undefined : c,
        });
        setDataForDoc(doc, {
          ...current,
          categories: current.categories.map((cat) =>
            cat.id === categoryId
              ? { ...cat, color: c === "#F2F2F2" ? undefined : c }
              : cat,
          ),
        });
        void persist(doc);
      }
    });
    swatch.dataset.vtContextMenuAction = "true";
    colorRow.appendChild(swatch);
  }
  menu.appendChild(colorRow);

  const renameItem = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  renameItem.dataset.vtContextMenuAction = "true";
  renameItem.textContent = getString("vertical-tabs-rename");
  renameItem.style.cssText =
    "padding: 6px 16px; cursor: default; white-space: nowrap; font-family: message-box;";
  renameItem.addEventListener("mouseenter", () => {
    renameItem.style.background = mc.hoverBg;
  });
  renameItem.addEventListener("mouseleave", () => {
    renameItem.style.background = "";
  });
  renameItem.addEventListener("click", async () => {
    animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
    const cat = getDataForDoc(doc).categories.find((c) => c.id === categoryId);
    const dialogData: { [key: string]: any } = {
      inputValue: cat?.name ?? "",
    };

    const dialog = new ztoolkit.Dialog(2, 1)
      .addCell(0, 0, {
        tag: "label",
        namespace: "html",
        properties: {
          innerHTML: getString("vertical-tabs-rename"),
        },
      })
      .addCell(1, 0, {
        tag: "input",
        namespace: "html",
        id: "vt-rename-category-input",
        attributes: {
          "data-bind": "inputValue",
          "data-prop": "value",
          type: "text",
        },
      })
      .addButton(getString("vertical-tabs-confirm"), "confirm")
      .addButton(getString("vertical-tabs-cancel"), "cancel")
      .setDialogData(dialogData)
      .open(getString("vertical-tabs-rename"));

    dialogData.loadCallback = () => {
      const input = dialog.window.document.getElementById(
        "vt-rename-category-input",
      ) as HTMLInputElement | null;
      if (!input) return;
      input.focus();
      input.select();
      input.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") {
          e.preventDefault();
          dialogData._lastButtonId = "confirm";
          dialog.window.close();
        }
      });
    };

    setDialogOpen(doc, true);
    try {
      await dialogData.unloadLock.promise;
    } finally {
      setDialogOpen(doc, false);
    }

    if (dialogData._lastButtonId === "confirm") {
      const newName = (dialogData.inputValue as string) || "";
      if (newName.trim()) {
        setDataForDoc(
          doc,
          renameCategory(getDataForDoc(doc), categoryId, newName.trim()),
        );
        void persist(doc);
      }
    }
  });
  menu.appendChild(renameItem);

  const saveItem = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  saveItem.dataset.vtContextMenuAction = "true";
  saveItem.textContent = getString("vertical-tabs-save-category");
  saveItem.style.cssText =
    "padding: 6px 16px; cursor: default; white-space: nowrap; font-family: message-box;";
  saveItem.addEventListener("mouseenter", () => {
    saveItem.style.background = mc.hoverBg;
  });
  saveItem.addEventListener("mouseleave", () => {
    saveItem.style.background = "";
  });
  saveItem.addEventListener("click", () => {
    animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
    dispatchVtEvent(doc, "vertical-tabs:save-category", { categoryId });
  });
  menu.appendChild(saveItem);

  const addToNewWindowItem = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  addToNewWindowItem.dataset.vtContextMenuAction = "true";
  addToNewWindowItem.textContent = getString("vertical-tabs-add-to-new-window");
  addToNewWindowItem.style.cssText =
    "padding: 6px 16px; cursor: default; white-space: nowrap; font-family: message-box;";
  addToNewWindowItem.addEventListener("mouseenter", () => {
    addToNewWindowItem.style.background = mc.hoverBg;
  });
  addToNewWindowItem.addEventListener("mouseleave", () => {
    addToNewWindowItem.style.background = "";
  });
  addToNewWindowItem.addEventListener("click", () => {
    animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
    void moveCategoryToNewWindow(doc, categoryId);
  });
  menu.appendChild(addToNewWindowItem);

  const divider = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  divider.style.cssText = `
    height: 1px;
    margin: 4px 12px;
    background: ${isDarkMode(doc) ? "#555" : "#DBDBDB"};
    pointer-events: none;
  `;
  menu.appendChild(divider);

  const deleteItem = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  deleteItem.dataset.vtContextMenuAction = "true";
  deleteItem.textContent = getString("vertical-tabs-delete");
  deleteItem.style.cssText =
    "padding: 6px 16px; cursor: default; white-space: nowrap; font-family: message-box;";
  deleteItem.addEventListener("mouseenter", () => {
    deleteItem.style.background = mc.hoverBg;
  });
  deleteItem.addEventListener("mouseleave", () => {
    deleteItem.style.background = "";
  });
  deleteItem.addEventListener("click", () => {
    animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
    dispatchVtEvent(doc, "vertical-tabs:category-context-delete", {
      categoryId,
    });
  });
  menu.appendChild(deleteItem);

  doc.documentElement?.appendChild(menu);
  // Clamp inside the window so categories near the right/bottom edge cannot
  // push the menu off-screen.
  const menuOrigin = placePopupWithinWindow(menu, x, y);
  animatePopupOpen(menu, menuOrigin);
  menuToken = claimContextMenuOpen(doc);

  const cleanup = () => {
    doc.removeEventListener("mousedown", closeMenu, true);
  };
  const closeMenu = (e: MouseEvent) => {
    if (!menu.isConnected) {
      cleanup();
      return;
    }
    const target = e.target as HTMLElement;
    // Don't close if clicking inside the menu
    if (target.closest("#vertical-tabs-context-menu")) return;
    // Click inside VT → close menu, keep VT open (normal rules apply).
    if (target.closest(`#${SIDEBAR_ID}`)) {
      animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
      cleanup();
      return;
    }
    // Click outside VT and the menu → close menu AND collapse VT (scheduled
    // only after the suppression is released, or it would be blocked).
    animatePopupClose(menu, () => {
      releaseContextMenuOpen(doc, menuToken);
      scheduleCollapse(doc);
    });
    cleanup();
  };
  setTimeout(() => doc.addEventListener("mousedown", closeMenu, true), 150);
  // Remember the closer so destroyCategoryManager can remove it even when the
  // menu is closed by teardown instead of a click.
  menuCloseCleanups.set(doc, cleanup);
}

function showSaveSuccessAnimation(doc: Document, categoryId: string): void {
  const wrapper = doc.querySelector(
    `.vertical-tabs-category[data-category-id="${categoryId}"]`,
  ) as HTMLElement | null;
  const header = wrapper?.querySelector(
    ".vertical-tabs-category-header",
  ) as HTMLElement | null;
  if (!wrapper || !header) return;

  const existing = header.querySelector(".vt-save-success-overlay");
  existing?.remove();

  const overlay = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  overlay.className = "vt-save-success-overlay";

  const bar = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  bar.className = "vt-save-success-bar";
  const categoryColor = wrapper.style.background?.trim();
  const defaultColor = isDarkMode(doc) ? "#6C6C6C" : "#BDBDBD";
  bar.style.background = categoryColor || defaultColor;

  const text = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  text.className = "vt-save-success-text";
  text.textContent = getString("vertical-tabs-save-success");

  overlay.appendChild(bar);
  overlay.appendChild(text);
  header.appendChild(overlay);

  const onAnimationEnd = () => {
    overlay.removeEventListener("animationend", onAnimationEnd);
    overlay.remove();
  };
  overlay.addEventListener("animationend", onAnimationEnd);
}

async function handleSaveCategory(event: Event): Promise<void> {
  const customEvent = event as CustomEvent;
  const { categoryId } = customEvent.detail as { categoryId: string };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);

  const data = getDataForDoc(doc);
  const category = data.categories.find((c) => c.id === categoryId);
  if (!category) return;

  const ztabs = getZoteroTabs(doc);
  const itemSnapshots: ItemSnapshot[] = [];
  for (let i = 0; i < category.itemIds.length; i++) {
    const itemId = category.itemIds[i];
    const item = Zotero.Items.get(itemId) as Zotero.Item | false;
    if (!item) continue;

    const tabId = category.tabIds[i];
    let type: string | undefined;
    let data: any | undefined;
    if (tabId) {
      const tabInfo = ztabs?.getTabInfo(tabId);
      if (tabInfo) {
        type = tabInfo.type;
        data = tabInfo.data;
      }
    }

    itemSnapshots.push({
      itemId,
      title: getItemDisplayTitle(item as Zotero.Item),
      type,
      data,
      parentItemId:
        typeof item.parentItemID === "number" ? item.parentItemID : undefined,
    });
  }

  const snapshot = createCategorySnapshot(data, categoryId, itemSnapshots);
  if (!snapshot) return;

  const collection = await loadSavedCategories();
  const existing = findSavedCategoryByName(collection, category.name);

  if (existing) {
    const confirmed = await promptOverwriteSavedCategory(doc, category.name);
    if (!confirmed) return;
    collection.categories = collection.categories.filter(
      (c) => c.id !== existing.id,
    );
  }

  const newCollection = addSavedCategory(collection, {
    name: category.name,
    itemIds: snapshot.itemIds,
    color: snapshot.color,
    itemSnapshots,
  });

  await saveSavedCategories(newCollection);
  showSaveSuccessAnimation(doc, categoryId);
}

/**
 * Wait until every dropped tab is registered in the tracker (so its row can
 * be rendered). itemTracker debounces tab-add notifiers by 200ms; without
 * this wait the persist render fires before the rows exist — the cascade
 * release mark is consumed with nothing to animate and the tabs pop in
 * unanimated a moment later. Bounded; on timeout the drop still completes
 * (rows just appear without the cascade).
 */
function waitForTrackedTabIds(
  tabIds: string[],
  doc: Document,
  timeout = 2000,
  interval = 50,
): Promise<void> {
  if (!tabIds.length) return Promise.resolve();
  const start = Date.now();
  const poll = (): Promise<void> => {
    const tracked = new Set(getOpenedPDFs(doc).map((p) => p.tabId));
    if (tabIds.every((id) => tracked.has(id))) return Promise.resolve();
    if (Date.now() - start >= timeout) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, interval)).then(() =>
      poll(),
    );
  };
  return poll();
}

function handleExternalDrop(event: Event): void {
  const customEvent = event as CustomEvent;
  const { data, pendingTabIds } = customEvent.detail as {
    data: VerticalTabsData;
    pendingTabIds?: string[];
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);

  // Hold renders until the dropped tabs are tracked: their add-notifiers are
  // debounced by 200ms, so intermediate renders would trickle the tabs into
  // the uncategorized area one by one AND consume the cascade release mark
  // before the rows exist. Everything coalesces into a single render on
  // release — the same pattern as the category import flow below.
  holdRenders(doc);
  void (async () => {
    try {
      setDataForDoc(doc, data);

      syncTabOrderToNative(
        data.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
        data.uncategorizedOrder,
        { doc, pendingTabIds },
      );

      await persist(doc);
      await waitForTrackedTabIds(pendingTabIds ?? [], doc);
    } finally {
      releaseRenders(doc);
    }
  })();
}

/**
 * Prune a closed tabId from THIS window's in-memory data. Does not persist to
 * disk; the next normal persist will write the cleaned state.
 */
function cleanupClosedTabId(tabId: string, doc: Document): void {
  if (!_dataByDoc.has(doc)) return;
  const liveTabIds = new Set(
    getLiveOpenTabIds(doc).filter((id) => id && id !== tabId),
  );
  setDataForDoc(doc, cleanStaleTabIds(getDataForDoc(doc), liveTabIds));
}

function handleShowMoreMenu(event: Event): void {
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  const btn = doc.querySelector(
    "#" + SIDEBAR_ID + " .vertical-tabs-more-btn",
  ) as HTMLElement | null;
  if (!btn) return;
  showMoreMenu(doc, btn);
}

function handleShowImportDialog(event: Event): void {
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  void showImportCategoryDialog(doc);
}

function handleShowHelpDialog(event: Event): void {
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  showHelpDialog(doc);
}

async function handleImportCategory(event: Event): Promise<void> {
  const customEvent = event as CustomEvent;
  const { savedCategoryId } = customEvent.detail as { savedCategoryId: string };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);

  if (!_dataByDoc.has(doc)) return;
  const collection = await loadSavedCategories();
  const savedCategory = collection.categories.find(
    (c) => c.id === savedCategoryId,
  );
  if (!savedCategory) return;

  // Hold renders while the restore opens each tab: their add-notifier
  // re-renders would otherwise trickle the items into the uncategorized
  // area one by one before the imported category itself appears. Everything
  // coalesces into a single render after persist, which also plays the
  // new-category entrance (category + its tabs fade in, content below
  // slides down).
  holdRenders(doc);
  try {
    const current = getDataForDoc(doc);
    const beforeIds = new Set(current.categories.map((c) => c.id));
    const { data: newData, result } = await restoreCategory(
      current,
      savedCategory,
      doc,
    );

    if (!result.success) {
      await showRestoreWarningDialog(doc, result);
      return;
    }

    const imported = newData.categories.find((c) => !beforeIds.has(c.id));
    if (imported) {
      markNewCategoryEntrance(doc, imported.id);
    }
    setDataForDoc(doc, newData);
    await persist(doc);

    syncTabOrderToNative(
      newData.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
      newData.uncategorizedOrder,
      { doc },
    );

    // Let the trailing add-notifiers (itemTracker debounces tab-adds by
    // 200ms) register every imported tab before the held render fires, so
    // the rows fade in together with the category instead of popping in
    // afterwards.
    await new Promise((resolve) => setTimeout(resolve, 300));

    if (result.missingItemIds.length > 0 || result.updatedItemIds.length > 0) {
      await showRestoreWarningDialog(doc, result);
    }
  } finally {
    releaseRenders(doc);
  }
}

function handleOpenPreferences(): void {
  openPluginPreferences();
}

async function handleAddCategory(event: Event): Promise<void> {
  // Debounce: prevent double-firing from bridged reader events
  const now = Date.now();
  if (now - _lastAddCatTime < 500) return;
  _lastAddCatTime = now;
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);

  const name = await promptCategoryName(doc, {
    title: getString("vertical-tabs-add-category"),
    initial: getString("vertical-tabs-category-new"),
    inputId: "vt-add-category-input",
  });
  if (name) {
    setDataForDoc(doc, addCategory(getDataForDoc(doc), name));
    void persist(doc);
  }
}

/**
 * Quick-create flow from the top drop zone: create a category with the given
 * name, move the dragged tab into it, and place it at the TOP of the list.
 */
function handleCreateCategoryWithItem(event: Event): void {
  const customEvent = event as CustomEvent;
  const { name, itemId, tabId } = customEvent.detail as {
    name: string;
    itemId: number;
    tabId?: string;
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  if (!name || !name.trim()) return;

  const created = addCategoryAtTop(getDataForDoc(doc), name);
  const next = assignItemToCategory(
    created.data,
    itemId,
    created.categoryId,
    tabId,
  );
  setDataForDoc(doc, next);

  // The persist below triggers a re-render; mark the new category so the
  // render post-processing plays its slide-down + fade-in entrance.
  markNewCategoryEntrance(doc, created.categoryId);

  syncTabOrderToNative(
    next.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
    next.uncategorizedOrder,
    { doc },
  );
  void persist(doc);
}

/**
 * Multi-select quick-create: same as the single-tab flow but inserts the
 * whole ordered block of selected tabs into the new top category.
 */
function handleCreateCategoryWithItems(event: Event): void {
  const customEvent = event as CustomEvent;
  const { name, entries } = customEvent.detail as {
    name: string;
    entries: ItemTabEntry[];
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  if (!name || !name.trim() || !entries?.length) return;

  const created = addCategoryAtTop(getDataForDoc(doc), name);
  const next = insertItemsIntoCategoryAt(
    created.data,
    created.categoryId,
    entries,
    undefined,
  );
  setDataForDoc(doc, next);

  markNewCategoryEntrance(doc, created.categoryId);

  syncTabOrderToNative(
    next.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
    next.uncategorizedOrder,
    { doc },
  );
  void persist(doc);
}

/**
 * Multi-tab move: insert the ordered block of dragged tabs at the target
 * position (category or uncategorized). insertItemsIntoCategoryAt /
 * insertUncategorizedItemsAt already handle the contiguous block, tabId
 * dedup and removal from previous locations.
 */
function handleMoveItems(event: Event): void {
  const customEvent = event as CustomEvent;
  const { categoryId, entries, insertBeforeTabId } = customEvent.detail as {
    categoryId: string;
    entries: ItemTabEntry[];
    insertBeforeTabId?: string;
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  if (!entries?.length) return;

  const current = getDataForDoc(doc);
  let next: VerticalTabsData;
  if (categoryId && categoryId !== "__uncategorized__") {
    next = insertItemsIntoCategoryAt(
      current,
      categoryId,
      entries,
      insertBeforeTabId,
    );
  } else {
    next = insertUncategorizedItemsAt(current, entries, insertBeforeTabId);
  }
  setDataForDoc(doc, next);

  syncTabOrderToNative(
    next.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
    next.uncategorizedOrder,
    { doc },
  );
  void persist(doc);
}

function handleAssignItem(event: Event): void {
  const customEvent = event as CustomEvent;
  const { itemId, categoryId, tabId } = customEvent.detail as {
    itemId: number;
    categoryId: string;
    tabId?: string;
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);

  const current = getDataForDoc(doc);
  const next =
    categoryId === "__uncategorized__"
      ? removeItemFromAllCategories(current, itemId, tabId)
      : assignItemToCategory(current, itemId, categoryId, tabId);
  setDataForDoc(doc, next);

  syncTabOrderToNative(
    next.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
    next.uncategorizedOrder,
    { doc },
  );

  void persist(doc);
}

function handleCategoryContext(event: Event): void {
  const customEvent = event as CustomEvent;
  const { categoryId, x, y } = customEvent.detail as {
    categoryId: string;
    x: number;
    y: number;
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  showContextMenu(doc, categoryId, x, y);
}

function handleReorderItem(event: Event): void {
  const customEvent = event as CustomEvent;
  const { categoryId, tabId, targetTabId, before } = customEvent.detail as {
    categoryId: string;
    tabId: string;
    targetTabId: string;
    before: boolean;
  };

  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  let data = getDataForDoc(doc);
  // Must use the pair at the tab's own index; `itemIds[0]` belongs to the first
  // row, so moving/reordering any other row used to persist a wrong pair.
  let movedItemId = findItemIdForTab(data, tabId);
  if (!movedItemId) {
    const pdf = getOpenedPDFs(doc).find((p) => p.tabId === tabId);
    movedItemId = pdf?.itemId;
  }

  // Use assignItemToCategory to properly move the item (handles itemIds + tabIds)
  if (categoryId && categoryId !== "__uncategorized__") {
    data = assignItemToCategory(data, movedItemId || 0, categoryId, tabId);
  } else {
    data = removeItemFromAllCategories(data, movedItemId || 0, tabId);
  }

  // Then reorder within the target. "after" resolves to the row right after
  // the target via the shared helper.
  if (categoryId && categoryId !== "__uncategorized__") {
    const cat = data.categories.find((c) => c.id === categoryId);
    const beforeTabId = cat
      ? before
        ? targetTabId
        : resolveAfterInsertBefore(cat.tabIds, targetTabId)
      : null;
    data = reorderItemInCategory(data, categoryId, tabId, beforeTabId);
  } else {
    const beforeTabId = before
      ? targetTabId
      : resolveAfterInsertBefore(data.uncategorizedOrder, targetTabId);
    data = reorderUncategorized(data, tabId, movedItemId || 0, beforeTabId);
  }
  setDataForDoc(doc, data);

  syncTabOrderToNative(
    data.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
    data.uncategorizedOrder,
    { doc },
  );

  void persist(doc);
}

function handleToggleCollapsed(event: Event): void {
  const { categoryId, collapsed } = (event as CustomEvent).detail as {
    categoryId: string;
    collapsed: boolean;
  };
  const doc =
    (event.target as Node).ownerDocument ?? (event.target as Document);
  const current = _dataByDoc.get(doc);
  if (!current) return;
  const next = withLiveReadTimes({
    ...current,
    categories: current.categories.map((cat) =>
      cat.id === categoryId ? { ...cat, collapsed } : cat,
    ),
  });
  setDataForDoc(doc, next);
  // Persist without dispatching data-changed: the UI already toggled the
  // collapsed class in place, and re-rendering the whole container would
  // destroy the DOM element and kill the CSS transition.
  void writeDataForDoc(doc, next);
}

function cleanupOldCategoryHandlers(doc: Document): void {
  const old = (doc as any)[HANDLERS_KEY] as CategoryHandlers | undefined;
  if (!old) return;
  doc.removeEventListener("vertical-tabs:add-category", old.add);
  doc.removeEventListener(
    "vertical-tabs:create-category-with-item",
    old.createWithItem,
  );
  doc.removeEventListener(
    "vertical-tabs:create-category-with-items",
    old.createWithItems,
  );
  doc.removeEventListener("vertical-tabs:move-items", old.moveItems);
  doc.removeEventListener("vertical-tabs:assign-item", old.assign);
  doc.removeEventListener("vertical-tabs:category-context", old.context);
  doc.removeEventListener("vertical-tabs:reorder-item", old.reorder);
  doc.removeEventListener("vertical-tabs:category-context-delete", old.delete);
  doc.removeEventListener("vertical-tabs:category-context-color", old.color);
  doc.removeEventListener("vertical-tabs:reorder-categories", old.reorderCat);
  doc.removeEventListener(
    "vertical-tabs:category-toggle-collapsed",
    old.toggleCollapse,
  );
  doc.removeEventListener("vertical-tabs:save-category", old.save);
  doc.removeEventListener(
    "vertical-tabs:external-items-dropped",
    old.externalDrop,
  );
  doc.removeEventListener("vertical-tabs:tab-closed", old.tabClosed);
  doc.removeEventListener("vertical-tabs:request-sync-order", old.requestSync);
  doc.removeEventListener("vertical-tabs:show-more-menu", old.showMoreMenu);
  doc.removeEventListener(
    "vertical-tabs:show-import-dialog",
    old.showImportDialog,
  );
  doc.removeEventListener("vertical-tabs:show-help-dialog", old.showHelpDialog);
  doc.removeEventListener("vertical-tabs:import-category", old.importCategory);
  doc.removeEventListener(
    "vertical-tabs:open-preferences",
    old.openPreferences,
  );
  doc.removeEventListener("vertical-tabs:force-reload", old.forceReload);
  delete (doc as any)[HANDLERS_KEY];
}

export async function initCategoryManager(doc: Document): Promise<void> {
  const initialData = await loadInitialDataForDoc(doc);
  setDataForDoc(doc, initialData);
  loadLastReadTimes(initialData.lastReadTimes ?? {});

  cleanupOldCategoryHandlers(doc);

  const deleteHandler: EventListener = ((e: CustomEvent) => {
    const { categoryId } = e.detail as { categoryId: string };
    // Play the collapse+fade exit first; the data commit (closing tabs,
    // deleting the category, persisting) runs only after the animation, so
    // the wrapper is already zero-sized when the re-render removes it.
    animateCategoryExit(doc, categoryId, () => {
      const category = _dataByDoc
        .get(doc)
        ?.categories.find((c) => c.id === categoryId);
      if (category && category.tabIds.length > 0) {
        const ztabs = getZoteroTabs(doc);
        const tabIdsToClose = category.tabIds.filter((tabId) => {
          const tabInfo = ztabs?.getTabInfo(tabId);
          return tabInfo && tabInfo.type !== "library";
        });
        if (tabIdsToClose.length > 0) {
          ztabs?.close(tabIdsToClose);
          // Stop tracking the closing tabs right away (silently). Otherwise
          // the data-changed re-render below would still see them and briefly
          // resurrect them in the uncategorized area.
          removeTabsFromTrackingSilently(tabIdsToClose, doc);
        }
      }
      setDataForDoc(doc, deleteCategory(getDataForDoc(doc), categoryId));
      void persist(doc);
    });
  }) as EventListener;

  const colorHandler: EventListener = ((e: CustomEvent) => {
    const { categoryId, color } = e.detail as {
      categoryId: string;
      color: string;
    };
    const current = _dataByDoc.get(doc);
    if (!current) return;
    setDataForDoc(doc, {
      ...current,
      categories: current.categories.map((cat) =>
        cat.id === categoryId
          ? { ...cat, color: color === "#F2F2F2" ? undefined : color }
          : cat,
      ),
    });
    void persist(doc);
  }) as EventListener;

  const reorderCategoriesHandler: EventListener = ((e: CustomEvent) => {
    const { categoryId, insertBeforeCategoryId } = e.detail as {
      categoryId: string;
      insertBeforeCategoryId: string | null;
    };
    const current = _dataByDoc.get(doc);
    if (!current) return;
    const next = reorderCategories(current, categoryId, insertBeforeCategoryId);
    setDataForDoc(doc, next);

    syncTabOrderToNative(
      next.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
      next.uncategorizedOrder,
      { doc },
    );

    void persist(doc);
  }) as EventListener;

  const requestSyncOrderHandler: EventListener = (() => {
    const current = _dataByDoc.get(doc);
    if (!current) return;
    syncTabOrderToNative(
      current.categories.map((c) => ({ order: c.order, tabIds: c.tabIds })),
      current.uncategorizedOrder,
      { doc },
    );
  }) as EventListener;

  const forceReloadHandler: EventListener = (async () => {
    await forceReload(doc);
    dispatchDataChanged(doc);
  }) as EventListener;

  const handlers: CategoryHandlers = {
    add: handleAddCategory,
    createWithItem: handleCreateCategoryWithItem,
    createWithItems: handleCreateCategoryWithItems,
    moveItems: handleMoveItems,
    assign: handleAssignItem,
    context: handleCategoryContext,
    reorder: handleReorderItem,
    reorderCat: reorderCategoriesHandler,
    delete: deleteHandler,
    color: colorHandler,
    toggleCollapse: handleToggleCollapsed,
    save: handleSaveCategory,
    externalDrop: handleExternalDrop,
    tabClosed: ((e: CustomEvent) => {
      const { tabId } = e.detail as { tabId: string };
      cleanupClosedTabId(tabId, doc);
    }) as EventListener,
    requestSync: requestSyncOrderHandler,
    showMoreMenu: handleShowMoreMenu,
    showImportDialog: handleShowImportDialog,
    showHelpDialog: handleShowHelpDialog,
    importCategory: handleImportCategory,
    openPreferences: handleOpenPreferences,
    forceReload: forceReloadHandler,
  };

  doc.addEventListener("vertical-tabs:add-category", handlers.add);
  doc.addEventListener(
    "vertical-tabs:create-category-with-item",
    handlers.createWithItem,
  );
  doc.addEventListener(
    "vertical-tabs:create-category-with-items",
    handlers.createWithItems,
  );
  doc.addEventListener("vertical-tabs:move-items", handlers.moveItems);
  doc.addEventListener("vertical-tabs:assign-item", handlers.assign);
  doc.addEventListener("vertical-tabs:category-context", handlers.context);
  doc.addEventListener("vertical-tabs:reorder-item", handlers.reorder);
  doc.addEventListener(
    "vertical-tabs:category-context-delete",
    handlers.delete,
  );
  doc.addEventListener("vertical-tabs:category-context-color", handlers.color);
  doc.addEventListener("vertical-tabs:reorder-categories", handlers.reorderCat);
  doc.addEventListener(
    "vertical-tabs:category-toggle-collapsed",
    handlers.toggleCollapse,
  );
  doc.addEventListener("vertical-tabs:save-category", handlers.save);
  doc.addEventListener(
    "vertical-tabs:external-items-dropped",
    handlers.externalDrop,
  );
  doc.addEventListener("vertical-tabs:tab-closed", handlers.tabClosed);
  doc.addEventListener("vertical-tabs:show-more-menu", handlers.showMoreMenu);
  doc.addEventListener(
    "vertical-tabs:show-import-dialog",
    handlers.showImportDialog,
  );
  doc.addEventListener(
    "vertical-tabs:show-help-dialog",
    handlers.showHelpDialog,
  );
  doc.addEventListener(
    "vertical-tabs:import-category",
    handlers.importCategory,
  );
  doc.addEventListener(
    "vertical-tabs:open-preferences",
    handlers.openPreferences,
  );

  doc.addEventListener(
    "vertical-tabs:request-sync-order",
    handlers.requestSync,
  );

  doc.addEventListener("vertical-tabs:force-reload", handlers.forceReload);

  (doc as any)[HANDLERS_KEY] = handlers;

  dispatchDataChanged(doc);
}

/**
 * Non-DOM teardown for a window that is closing: detach all document-level
 * category handlers and drop in-memory category maps WITHOUT removing menus
 * or touching sidebar DOM on the dying document.
 */
export function teardownCategoryManagerForClose(doc: Document): void {
  cleanupOldCategoryHandlers(doc);
  try {
    menuCloseCleanups.get(doc)?.();
  } catch {
    // Ignore listener cleanup errors during window teardown.
  }
  menuCloseCleanups.delete(doc);
  _dataByDoc.delete(doc);
  const claimed = _claimedRecordIDsByDoc.get(doc);
  if (claimed) _claimedRecordIDs.delete(claimed);
  _claimedRecordIDsByDoc.delete(doc);
  setDocClaimedRecordID(doc, undefined);
}

export function destroyCategoryManager(doc: Document): void {
  cleanupOldCategoryHandlers(doc);
  menuCloseCleanups.get(doc)?.();
  menuCloseCleanups.delete(doc);
  const menu = doc.getElementById("vertical-tabs-context-menu");
  menu?.remove();
  _dataByDoc.delete(doc);
  const claimed = _claimedRecordIDsByDoc.get(doc);
  if (claimed) _claimedRecordIDs.delete(claimed);
  _claimedRecordIDsByDoc.delete(doc);
  setDocClaimedRecordID(doc, undefined);
}

/**
 * Commit a layout computed via dataStore pure functions (used by cross-window
 * drag drops) for ONE specific window only, then persist and notify that
 * window's UI. `syncNativeOrder: true` also requests native tab-order sync.
 */
export async function commitWindowData(
  doc: Document,
  next: VerticalTabsData,
  options?: { syncNativeOrder?: boolean },
): Promise<void> {
  setDataForDoc(doc, next);
  if (options?.syncNativeOrder === true) {
    try {
      syncTabOrderToNative(next.categories, next.uncategorizedOrder, { doc });
    } catch {
      // Native order sync is best-effort and must never block persistence.
    }
  }
  await persist(doc);
}

export function getData(doc?: Document): VerticalTabsData {
  return getDataForDoc(doc);
}

/** Exact layout for THIS doc only (no fallback to another window's data). */
export function getWindowLayoutSnapshot(
  doc: Document,
): VerticalTabsData | undefined {
  return _dataByDoc.get(doc);
}

export async function applySyncedData(
  data: VerticalTabsData,
  doc?: Document,
): Promise<void> {
  if (doc) {
    setDataForDoc(doc, data);
    await writeDataForDoc(doc, data);
    dispatchDataChanged(doc);
    return;
  }
  for (const key of _dataByDoc.keys()) setDataForDoc(key, data);
  await saveData(data);
  for (const win of getMainWindows()) dispatchDataChanged(win.document);
}

export function cleanupStaleTabIds(doc?: Document): void {
  const targetDoc = doc ?? getMainWindows()[0]?.document;
  if (!targetDoc) return;
  const current = _dataByDoc.get(targetDoc);
  if (!current) return;
  const liveTabIds = new Set(getLiveOpenTabIds(targetDoc).filter((id) => id));
  setDataForDoc(targetDoc, cleanStaleTabIds(current, liveTabIds));
  void persist(targetDoc);
}

export function restoreCategoriesAtStartup(doc?: Document): void {
  const targetDoc = doc ?? getMainWindows()[0]?.document;
  if (!targetDoc) return;
  const current = _dataByDoc.get(targetDoc);
  if (!current) return;
  const entries = getNonNewLiveEntries(targetDoc);
  if (entries.length === 0) return;
  const restored = restoreCategoryTabIdsAndOrder(current, entries);
  if (restored === current) return;
  setDataForDoc(targetDoc, restored);
  // Persist() merges the latest _lastReadTimes over restored.lastReadTimes. We
  // must first load the migrated lastReadTimes into itemTracker so that
  // getLastReadTimes() returns the new tabId keys; otherwise the migrated keys
  // would be overwritten with the stale keys still in memory.
  loadLastReadTimes(restored.lastReadTimes);
  void persist(targetDoc);
}

export async function forceReload(doc?: Document): Promise<void> {
  if (!doc) {
    const data = await loadData();
    const primaryDoc = getMainWindows()[0]?.document;
    if (primaryDoc) setDataForDoc(primaryDoc, data);
    return;
  }
  const windowID = getWindowIDForDoc(doc);
  const { legacy, windows } = await loadPersistedWindows();
  const found = windowID
    ? windows.find((r) => r.windowID === windowID)
    : undefined;
  if (found) {
    setDataForDoc(doc, found.data);
    return;
  }
  // Clear-data reset (or legacy file without per-window records): reload the
  // file's top-level layout for the primary window and empty for others.
  if (windows.length === 0) {
    setDataForDoc(doc, isPrimaryDoc(doc) ? legacy : createDefaultData());
    const prevClaim = _claimedRecordIDsByDoc.get(doc);
    if (prevClaim) _claimedRecordIDs.delete(prevClaim);
    _claimedRecordIDsByDoc.delete(doc);
  }
}

const DEFAULT_COLORS = [
  "#F2F2F2",
  "#BCD5C7",
  "#C0D0D0",
  "#E0DBD7",
  "#DEBFAE",
  "#E3C1C5",
];

export function getCategoryColors(): string[] {
  // `true` = absolute pref name (real branch written by the prefs UI handler).
  const prefs = Zotero.Prefs.get(
    `${PREF_NAMESPACE_CAT}.verticalTabs.categoryColors`,
    true,
  ) as string | undefined;
  if (prefs) {
    const custom = prefs
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (custom.length === 5) {
      return [DEFAULT_COLORS[0], ...custom];
    }
  }
  return DEFAULT_COLORS;
}
