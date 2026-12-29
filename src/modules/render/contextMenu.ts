/**
 * Right-click / context menus for VT rows (single tab and multi selection).
 *
 * Extracted from uiRenderer.ts in the wave-4 monolith split. This module owns
 * menu CONSTRUCTION and LIFECYCLE only: the fixed popup shell, menu items,
 * placement clamping, the outside-mousedown close matrix and the
 * contextMenuOpen suppression token. Rendering, drag previews and event
 * subscriptions stay in uiRenderer.ts.
 */

import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import {
  claimContextMenuOpen,
  collapseFloatingSidebarNow,
  deferContextMenuReleaseUntilSidebarEnter,
  releaseContextMenuOpen,
  scheduleCollapse,
  SIDEBAR_ID,
} from "../sidebar/sidebar";
import type { OpenedPDF } from "../track/itemTracker";
import {
  getOpenedPDFs,
  getOpenedPDFByTabId,
  getZoteroTabs,
  getSelectedTabId,
  removeTabsFromTrackingSilently,
} from "../track/itemTracker";
import {
  isReaderLoaded,
  openReaderInBackground,
  releaseReaderForTab,
} from "../track/readerRelease";
import { openItemAsNewTab } from "../track/tabOpener";
import { dispatchVtEvent } from "../core/events";
import {
  animatePopupClose,
  animatePopupOpen,
  placePopupWithinWindow,
} from "../ui/popupAnimation";
import { animateTabsExit } from "./tabExit";
import {
  lockSidebarHoverForContextMenu,
  releaseCardSuppression,
  setCardFigureCaptureItem,
  suppressCard,
} from "../ui/hoverCard";
import {
  captureCardFigure,
  deleteCardFigure,
  getCardFigureItemId,
  hasCardFigure,
} from "../ui/cardFigure";
import { showToast } from "../ui/toast";
import {
  clearTabSelection,
  getOrderedSelectedTabIds,
  getSelectedTabCount,
  isTabSelected,
} from "../drag/multiSelect";
import { getContextMenuColors, isDarkMode } from "./colorUtils";
import { getPopupStyleSheet } from "./popupStyleUtils";
import { promptCategoryName } from "../ui/categoryNameDialog";
import { promptEditExtra } from "../ui/editExtraDialog";
import { createEl } from "./dom";
import { canCloseLibraryTab, isLibraryTabId } from "../utils/libraryTabs";
import {
  moveItemsToNewWindow,
  moveLibraryTabToNewWindow,
} from "../track/addToNewWindow";

/**
 * Play the row exit animation, then commit the native tab close(s).
 *
 * Shared by the × button, middle-click, the context-menu "close tab / close
 * others" items and both multi-select close actions (they used to inline the
 * same animateTabsExit + ztabs.close + silent-untrack block six times).
 *
 * - animateTabsExit collapses the rows BEFORE the commit, so the removal is
 *   invisible and the rows below slide up;
 * - ztabs.close() is wrapped in try/catch (the tab may already be gone);
 * - removeTabsFromTrackingSilently stops tracking immediately: a re-render
 *   landing before Zotero's async close-flush would otherwise resurrect the
 *   row at full height — the "flash back" this silence prevents.
 */
export function closeTabsAnimated(doc: Document, tabIds: string[]): void {
  const ids = [...tabIds];
  animateTabsExit(doc, ids, () => {
    const ztabs = getZoteroTabs(doc);
    if (ztabs) {
      for (const id of ids) {
        try {
          ztabs.close(id);
        } catch {
          // ignore
        }
      }
    }
    removeTabsFromTrackingSilently(ids, doc);
  });
}

/** Switch back to a library tab in THIS window (Zotero 11 has several). */
function selectWindowLibraryTab(doc: Document): void {
  const ztabs = getZoteroTabs(doc) as any;
  if (!ztabs) return;
  try {
    if (typeof ztabs.selectLibraryTab === "function") {
      ztabs.selectLibraryTab({ keepTabFocused: true });
      return;
    }
    const internal = (ztabs._tabs as any[] | undefined) ?? [];
    const firstLibrary = internal.find((t) =>
      isLibraryTabId(ztabs, String(t?.id ?? "")),
    );
    ztabs.select(firstLibrary?.id ?? "zotero-pane");
  } catch {
    // ignore
  }
}

// ── Item right-click context menu ──

interface MenuShell {
  addItem: (
    label: string,
    action: () => void,
    disabled?: boolean,
    tooltip?: string,
  ) => void;
  addDivider: () => void;
  /** Append to the document, clamp inside the window, animate open, and wire
   *  the outside-mousedown closer. */
  open: () => void;
}

/**
 * Shared chrome for the tab context menus (single-tab and multi-select):
 * fixed popup at the cursor with hover items, dividers, window-edge clamping
 * and the popup open/close animations.
 */
function createMenuShell(doc: Document, x: number, y: number): MenuShell {
  // Close any open category context menu
  doc.getElementById("vt-reader-cat-menu")?.remove();
  doc.getElementById("vertical-tabs-context-menu")?.remove();
  // Close own menu if already open
  doc.getElementById("vertical-tabs-item-menu")?.remove();

  const mc = getContextMenuColors(doc);

  const menu = createEl(doc, "div");
  menu.id = "vertical-tabs-item-menu";
  menu.style.cssText = `
    position: fixed;
    left: ${x}px;
    top: ${y}px;
    z-index: 100002;
    padding: 4px 0;
    min-width: 140px;
    font-family: message-box;
    ${getPopupStyleSheet(doc)}
  `;

  // Assigned by open() when the suppression is claimed; addItem/closeMenu
  // callbacks only ever run after open(), so this is always the real token.
  let menuToken: object = {};

  // Disabled-item hint bubble (same fade-in/out look as the More menu's
  // "开启多窗口可使用" bubble). `z-index` must sit above the menu itself.
  let tooltipEl: HTMLElement | null = null;
  const removeTooltip = () => {
    const tip = tooltipEl;
    tooltipEl = null;
    if (!tip) return;
    tip.style.opacity = "0";
    tip.style.transform = "translateY(-2px)";
    setTimeout(() => {
      tip.remove();
    }, 180);
  };
  const showTooltip = (text: string, anchor: HTMLElement) => {
    removeTooltip();
    const tip = createEl(doc, "div");
    tip.textContent = text;
    tip.style.cssText = `
      position: fixed;
      left: 0;
      top: 0;
      z-index: 100003;
      pointer-events: none;
      padding: 5px 9px;
      border-radius: 4px;
      font-size: 12px;
      font-family: message-box;
      white-space: nowrap;
      background: ${isDarkMode(doc) ? "#3a3a3a" : "#2f2f2f"};
      color: #f5f5f5;
      box-shadow: 0 2px 8px rgba(0,0,0,0.2);
      opacity: 0;
      transform: translateY(-2px);
      transition: opacity 160ms ease-out, transform 160ms ease-out;
    `;
    const r = anchor.getBoundingClientRect();
    doc.documentElement?.appendChild(tip);
    const tipRect = tip.getBoundingClientRect();
    const viewportWidth = doc.defaultView?.innerWidth ?? 1024;
    const maxLeft = Math.max(8, viewportWidth - tipRect.width - 8);
    tip.style.left = `${Math.min(maxLeft, r.right + 10)}px`;
    tip.style.top = `${Math.max(8, r.top + r.height / 2 - tipRect.height / 2)}px`;
    tooltipEl = tip;
    const view = doc.defaultView;
    const runEnter = () => {
      if (tooltipEl !== tip || !tip.isConnected) return;
      tip.style.opacity = "1";
      tip.style.transform = "translateY(0)";
    };
    if (view?.requestAnimationFrame) {
      view.requestAnimationFrame(() => view.requestAnimationFrame(runEnter));
    } else {
      setTimeout(runEnter, 20);
    }
  };

  const addItem = (
    label: string,
    action: () => void,
    disabled = false,
    tooltip?: string,
  ): void => {
    const el = createEl(doc, "div");
    el.textContent = label;
    el.style.cssText =
      "padding: 6px 16px; cursor: default; white-space: nowrap; font-family: message-box;";
    if (disabled) {
      // Keep pointer-events enabled so hovering a disabled item can still
      // surface `tooltip`; click is a no-op below.
      el.style.opacity = "0.45";
      el.setAttribute("aria-disabled", "true");
      el.addEventListener("mouseenter", () => {
        if (tooltip) showTooltip(tooltip, el);
      });
      el.addEventListener("mouseleave", () => {
        removeTooltip();
      });
    } else {
      el.addEventListener("mouseenter", () => {
        el.style.background = mc.hoverBg;
      });
      el.addEventListener("mouseleave", () => {
        el.style.background = "";
      });
    }
    el.addEventListener("click", (e) => {
      if (disabled) {
        e.stopPropagation();
        return;
      }
      removeTooltip();
      // After a menu action VT stays open — nothing is scheduled here. It
      // remains protected until the pointer returns to VT, then normal
      // leave-collapse behavior resumes.
      deferContextMenuReleaseUntilSidebarEnter(doc, menuToken);
      animatePopupClose(menu);
      action();
    });
    el.dataset.vtContextMenuAction = "true";
    menu.appendChild(el);
  };

  const addDivider = (): void => {
    const div = createEl(doc, "div");
    div.style.cssText = `height: 1px; margin: 4px 12px; background: ${
      isDarkMode(doc) ? "#555" : "#DBDBDB"
    }; pointer-events: none;`;
    menu.appendChild(div);
  };

  const open = (): void => {
    doc.documentElement?.appendChild(menu);
    // Clamp inside the window so rows near the right/bottom edge cannot push
    // the menu off-screen (items would become unclickable).
    const origin = placePopupWithinWindow(menu, x, y);
    animatePopupOpen(menu, origin);
    menuToken = claimContextMenuOpen(doc);

    const menuId = menu.id;
    // If the menu is removed by any path (replaced by another menu, DOM reset,
    // window teardown), never leave its hint bubble behind.
    const view = doc.defaultView as any;
    const MutationObserverCtor = view?.MutationObserver;
    const disconnectObserver = MutationObserverCtor
      ? new MutationObserverCtor(() => {
          if (!menu.isConnected) {
            removeTooltip();
            disconnectObserver.disconnect();
          }
        })
      : null;
    if (disconnectObserver && doc.documentElement) {
      disconnectObserver.observe(doc.documentElement, { childList: true });
    }
    const cleanup = () => {
      removeTooltip();
      disconnectObserver?.disconnect();
      doc.removeEventListener("mousedown", closeMenu, true);
      for (const w of Zotero.getMainWindows())
        w.document.removeEventListener("mousedown", closeMenu, true);
    };
    const closeMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!menu.isConnected) {
        cleanup();
        releaseContextMenuOpen(doc, menuToken);
        if (!target.closest(`#${SIDEBAR_ID}`)) scheduleCollapse(doc);
        return;
      }
      // Don't close if clicking inside the menu
      if (target.closest(`#${menuId}`)) return;
      // Click inside VT → close menu and resume normal sidebar behavior.
      if (target.closest(`#${SIDEBAR_ID}`)) {
        animatePopupClose(menu, () => releaseContextMenuOpen(doc, menuToken));
        cleanup();
        return;
      }
      // Click outside VT and the menu → close menu and collapse the sidebar.
      animatePopupClose(menu, () => {
        releaseContextMenuOpen(doc, menuToken);
        scheduleCollapse(doc);
      });
      cleanup();
    };
    setTimeout(() => {
      doc.addEventListener("mousedown", closeMenu, true);
      for (const w of Zotero.getMainWindows())
        w.document.addEventListener("mousedown", closeMenu, true);
    }, 150);
  };

  return { addItem, addDivider, open };
}

/**
 * Right-click menu for a library-tab row in the upper sidebar section.
 * Reuses the exact same popup shell (position, clamping, open/close animation,
 * outside-click and hover-lock behavior) as normal tab rows.
 */
export function showLibraryTabContextMenu(
  doc: Document,
  tabId: string,
  x: number,
  y: number,
  row: HTMLElement,
): void {
  lockSidebarHoverForContextMenu(doc, row);
  suppressCard(doc);

  const ztabs = getZoteroTabs(doc) as any;
  const internal = (ztabs?._tabs as any[] | undefined) ?? [];
  const libraryCount = internal.filter((tab) =>
    isLibraryTabId(ztabs, String(tab?.id ?? "")),
  ).length;
  const hasMultipleLibraryTabs = libraryCount >= 2;
  const closable = canCloseLibraryTab(ztabs, tabId, libraryCount);
  const singleLibraryHint = hasMultipleLibraryTabs
    ? undefined
    : getString("vertical-tabs-library-tabs-disabled-hint");
  const { addItem, open } = createMenuShell(doc, x, y);
  addItem(
    getString("vertical-tabs-add-to-new-window"),
    () => {
      if (!hasMultipleLibraryTabs) return;
      void moveLibraryTabToNewWindow(doc, tabId);
    },
    !hasMultipleLibraryTabs,
    singleLibraryHint,
  );
  addItem(
    getString("vertical-tabs-close-tab"),
    () => {
      if (!canCloseLibraryTab(ztabs, tabId, libraryCount)) return;
      try {
        ztabs.close(tabId);
      } catch (error) {
        Zotero.logError(
          new Error(`[BVT] Failed to close library tab: ${String(error)}`),
        );
      }
    },
    !closable,
    closable ? undefined : singleLibraryHint,
  );
  open();
}

export function showItemContextMenu(
  doc: Document,
  pdf: OpenedPDF,
  x: number,
  y: number,
  row: HTMLElement,
): void {
  lockSidebarHoverForContextMenu(doc, row);
  // Right-click suppresses the hover card until the user clicks again.
  suppressCard(doc);

  // Right-clicking an already-selected row with a live multi selection opens
  // the multi-select menu instead — every action there applies to the whole
  // selection.
  if (
    pdf.tabId &&
    getSelectedTabCount(doc) > 1 &&
    isTabSelected(doc, pdf.tabId)
  ) {
    void showMultiSelectContextMenu(doc, x, y);
    return;
  }

  const { addItem, addDivider, open } = createMenuShell(doc, x, y);
  addCardFigureMenuItems(doc, [pdf], addItem, addDivider);

  addItem(getString("vertical-tabs-add-category"), async () => {
    if (!pdf.tabId) return;
    const name = await promptCategoryName(doc, {
      title: getString("vertical-tabs-add-category"),
      initial: getString("vertical-tabs-category-new"),
      inputId: "vt-single-new-category-input",
    });
    if (!name) return;
    dispatchVtEvent(doc, "vertical-tabs:create-category-with-items", {
      name,
      entries: [{ itemId: pdf.itemId, tabId: pdf.tabId }],
    });
  });

  addItem(getString("vertical-tabs-show-in-library"), () => {
    const win = (doc.defaultView as _ZoteroTypes.MainWindow | null) ??
      (Zotero.getMainWindows().find((w) => w.document === doc) as
        | _ZoteroTypes.MainWindow
        | undefined);
    const itemId = pdf.parentItemId ?? pdf.itemId;
    selectWindowLibraryTab(doc);
    win?.ZoteroPane.selectItem(itemId);
  });

  // Show File — reveal the attachment's file in the OS file manager. Only
  // offered when the row's item is an attachment with a non-empty
  // attachmentPath (checked synchronously at menu build time). The actual
  // on-disk existence check happens on click: getFilePathAsync() resolves the
  // absolute path or returns false when the file is gone (e.g. deleted
  // externally); failures surface as a toast popup, never as menu text.
  {
    const fileItem = Zotero.Items.get(pdf.itemId) as Zotero.Item | false;
    if (fileItem && fileItem.isAttachment() && fileItem.attachmentPath) {
      addItem(getString("vertical-tabs-show-file"), async () => {
        try {
          const currentItem = Zotero.Items.get(pdf.itemId) as
            | Zotero.Item
            | false;
          const filePath = currentItem
            ? await currentItem.getFilePathAsync()
            : false;
          if (!filePath) {
            showToast(doc, getString("vertical-tabs-show-file-failed"));
            return;
          }
          await Zotero.File.reveal(filePath);
        } catch (e) {
          ztoolkit.log("[vt-show-file] reveal failed:", e);
          showToast(doc, getString("vertical-tabs-show-file-failed"));
        }
      });
    }
  }

  addItem(getString("vertical-tabs-duplicate-tab"), () => {
    if (!pdf.tabId) return;
    // Reader tabs must be opened through Zotero.Reader so the PDF actually
    // loads; duplicating via Zotero_Tabs.add leaves a blank tab.
    if (pdf.type?.startsWith("reader")) {
      const item = Zotero.Items.get(pdf.itemId) as Zotero.Item | false;
      if (item) {
        void openItemAsNewTab(item, { doc, openInBackground: true });
      }
      return;
    }
    const ztabs = getZoteroTabs(doc);
    const tabInfo = ztabs?.getTabInfo(pdf.tabId);
    if (ztabs && tabInfo) {
      try {
        ztabs.add({
          type: tabInfo.type,
          title: tabInfo.title,
          data: tabInfo.data,
          select: false,
        });
      } catch {
        // ignore
      }
    }
  });

  // Edit Extra field — shown when showExtra pref is on and the parent
  // item has Extra content. Re-fetches inside the callback for freshness.
  const itemId = pdf.parentItemId ?? pdf.itemId;
  const showExtraPref = Zotero.Prefs.get(
    `${config.prefsPrefix}.verticalTabs.showExtra`,
    true,
  ) as boolean;
  if (showExtraPref) {
    addItem(getString("vertical-tabs-edit-extra"), async () => {
      const currentItem = Zotero.Items.get(itemId) as Zotero.Item | false;
      const currentExtra = currentItem
        ? ((currentItem.getField("extra") as string) || "").trim()
        : "";
      const newExtra = await promptEditExtra(doc, itemId, currentExtra);
      if (newExtra === null) return;
      const saveItem = Zotero.Items.get(itemId) as Zotero.Item | false;
      if (!saveItem) return;
      saveItem.setField("extra", newExtra);
      await saveItem.save();
      dispatchVtEvent(doc, "vertical-tabs:data-changed");
    });
  }

  // Reader tabs only: open/close the PDF reader WITHOUT closing the tab
  // (closing frees the reader's memory; the native tab stays). Sits above
  // "Close" with a divider between them.
  if (pdf.tabId && pdf.type?.startsWith("reader")) {
    const tabId = pdf.tabId;
    if (isReaderLoaded(tabId)) {
      addItem(getString("vertical-tabs-close-reader"), () => {
        // If the user is currently on this reader page, jump back to the
        // library first — releasing the reader tears down its iframe.
        if (getSelectedTabId(doc) === tabId) {
          selectWindowLibraryTab(doc);
        }
        // The green loaded indicator fades out via the reader-released event.
        releaseReaderForTab(tabId);
      });
    } else {
      addItem(getString("vertical-tabs-open-reader"), () => {
        // Load the reader in the BACKGROUND — stay on the current page
        // instead of jumping to the reader tab.
        void openReaderInBackground(tabId);
      });
    }
    addDivider();
  }

  addItem(
    getString("vertical-tabs-add-to-new-window"),
    () => {
      if (!pdf.tabId) return;
      void moveItemsToNewWindow(doc, [pdf.tabId]);
    },
    !pdf.tabId,
  );

  addItem(getString("vertical-tabs-close-tab"), () => {
    if (!pdf.tabId) return;
    closeTabsAnimated(doc, [pdf.tabId]);
  });

  addItem(getString("vertical-tabs-close-other-tabs"), () => {
    const tabIds = getOpenedPDFs(doc)
      .map((t) => t.tabId)
      .filter((id): id is string => !!id && id !== pdf.tabId);
    if (!tabIds.length) return;
    // All rows collapse together, then one commit closes them all.
    closeTabsAnimated(doc, tabIds);
  });

  open();
}

function addCardFigureMenuItems(
  doc: Document,
  pdfs: OpenedPDF[],
  addItem: MenuShell["addItem"],
  addDivider: MenuShell["addDivider"],
): void {
  const captureTarget = pdfs.find((pdf) => {
    const itemId = getCardFigureItemId(pdf.itemId, pdf.parentItemId);
    return Number.isInteger(itemId) && itemId > 0;
  });
  if (!captureTarget) return;
  const captureItemId = getCardFigureItemId(
    captureTarget.itemId,
    captureTarget.parentItemId,
  );
  if (!Number.isInteger(captureItemId) || captureItemId <= 0) return;

  addItem(getString("vertical-tabs-card-figure-input"), () => {
    // Keep the capture target independent from hover-card ownership.
    // Hiding the card clears its target while selecting a rectangle.
    setCardFigureCaptureItem(captureItemId, captureTarget.itemId);
    suppressCard(doc, true, true);
    collapseFloatingSidebarNow(doc);
    void captureCardFigure(doc, captureItemId).finally(() => {
      setCardFigureCaptureItem(null);
      releaseCardSuppression();
    });
  });
  addItem(getString("vertical-tabs-card-figure-delete"), async () => {
    if (!(await deleteCardFigure(captureItemId))) {
      showToast(doc, getString("vertical-tabs-card-figure-delete-failed"));
    }
  });
  addDivider();
}

function addDeleteSelectedCardFiguresMenuItem(
  doc: Document,
  itemIds: number[],
  addItem: MenuShell["addItem"],
  addDivider: MenuShell["addDivider"],
): void {
  if (!itemIds.length) return;
  addItem(getString("vertical-tabs-card-figure-delete"), async () => {
    const results = await Promise.all(itemIds.map(deleteCardFigure));
    if (results.some((success) => !success)) {
      showToast(doc, getString("vertical-tabs-card-figure-delete-failed"));
    }
  });
  addDivider();
}

/**
 * Context menu shown when right-clicking a row that belongs to a live multi
 * selection (2+ tabs). Every action applies to the whole selection:
 * new-category-from-selection (same flow as the quick-create drop zone),
 * open/close readers (reader tabs in the selection), close selected, close
 * others.
 */
async function showMultiSelectContextMenu(
  doc: Document,
  x: number,
  y: number,
): Promise<void> {
  // Snapshot the selection up front (visual order) — later actions must not
  // re-read it after awaits or other events.
  const selectedTabIds = getOrderedSelectedTabIds(doc);
  const selectedPdfs = selectedTabIds
    .map((id) => getOpenedPDFByTabId(id, doc))
    .filter((p): p is OpenedPDF => !!p && !!p.tabId);
  const selectedFigureIds = [
    ...new Set(
      selectedPdfs
        .map((pdf) => getCardFigureItemId(pdf.itemId, pdf.parentItemId))
        .filter((itemId) => Number.isInteger(itemId) && itemId > 0),
    ),
  ];
  const existingFigureIds = (
    await Promise.all(
      selectedFigureIds.map(async (itemId) =>
        (await hasCardFigure(itemId)) ? itemId : null,
      ),
    )
  ).filter((itemId): itemId is number => itemId !== null);

  const { addItem, addDivider, open } = createMenuShell(doc, x, y);
  addDeleteSelectedCardFiguresMenuItem(
    doc,
    existingFigureIds,
    addItem,
    addDivider,
  );
  const isReaderTab = (p: OpenedPDF) => !!p.type?.startsWith("reader");
  const hasUnloadedReader = selectedPdfs.some(
    (p) => isReaderTab(p) && !isReaderLoaded(p.tabId),
  );
  const hasLoadedReader = selectedPdfs.some(
    (p) => isReaderTab(p) && isReaderLoaded(p.tabId),
  );

  // ── New category from the selection (same as the quick-create flow) ──
  addItem(getString("vertical-tabs-add-category"), async () => {
    const entries = selectedPdfs.map((p) => ({
      itemId: p.itemId,
      tabId: p.tabId,
    }));
    if (!entries.length) return;
    const name = await promptCategoryName(doc, {
      title: getString("vertical-tabs-add-category"),
      initial: getString("vertical-tabs-category-new"),
      inputId: "vt-multi-new-category-input",
    });
    if (!name) return;
    dispatchVtEvent(doc, "vertical-tabs:create-category-with-items", {
      name,
      entries,
    });
  });

  // ── Open readers (background — stay on the current page) ──
  if (hasUnloadedReader) {
    addItem(getString("vertical-tabs-open-reader"), () => {
      for (const p of selectedPdfs) {
        if (isReaderTab(p) && !isReaderLoaded(p.tabId)) {
          void openReaderInBackground(p.tabId);
        }
      }
    });
  }

  // ── Close readers (free memory, keep the tabs) ──
  if (hasLoadedReader) {
    addItem(getString("vertical-tabs-close-reader"), () => {
      // If the user is currently viewing one of these readers, jump back to
      // the library first — releasing tears down its iframe.
      const currentTabId = getSelectedTabId(doc);
      const releasingCurrent = selectedPdfs.some(
        (p) =>
          isReaderTab(p) && isReaderLoaded(p.tabId) && p.tabId === currentTabId,
      );
      if (releasingCurrent) {
        selectWindowLibraryTab(doc);
      }
      for (const p of selectedPdfs) {
        if (isReaderTab(p) && isReaderLoaded(p.tabId)) {
          releaseReaderForTab(p.tabId);
        }
      }
    });
  }

  if (hasUnloadedReader || hasLoadedReader) {
    addDivider();
  }

  // ── Add the selected tabs to a new window ──
  addItem(
    getString("vertical-tabs-add-to-new-window"),
    () => {
      if (!selectedTabIds.length) return;
      void moveItemsToNewWindow(doc, [...selectedTabIds]);
    },
    !selectedTabIds.length,
  );

  // ── Close the selected tabs ──
  addItem(getString("vertical-tabs-close-selected-tabs"), () => {
    const tabIds = selectedTabIds;
    if (!tabIds.length) return;
    // The rows are going away — the selection must not outlive them.
    clearTabSelection(doc);
    closeTabsAnimated(doc, tabIds);
  });

  // ── Close every tab NOT in the selection (selection survives) ──
  addItem(getString("vertical-tabs-close-other-tabs"), () => {
    const keep = new Set(selectedTabIds);
    const tabIds = getOpenedPDFs(doc)
      .map((t) => t.tabId)
      .filter((id): id is string => !!id && !keep.has(id));
    if (!tabIds.length) return;
    closeTabsAnimated(doc, tabIds);
  });

  open();
}
