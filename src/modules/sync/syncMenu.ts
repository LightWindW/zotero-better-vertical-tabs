import { getString } from "../../utils/locale";
import { setPref } from "../../utils/prefs";
import { dispatchVtEvent } from "../core/events";
import { getContextMenuColors, isDarkMode } from "../render/colorUtils";
import { getPopupStyleSheet } from "../render/popupStyleUtils";
import {
  animatePopupClose,
  animatePopupOpen,
  placePopupWithinWindow,
} from "../ui/popupAnimation";
import { downloadIcon, svgElement, uploadIcon, xIcon } from "../ui/iconSvgs";
import { SIDEBAR_ID } from "../render/styles";
import { scheduleCollapse } from "../sidebar/animation";
import { setContextMenuOpen } from "../sidebar/state";
import { isSyncEnabled, refreshSyncIconVisibility } from "./syncPreferences";
import { getSyncCloudFileUpdatedAt } from "./syncStatus";

const MENU_ID = "vertical-tabs-sync-menu";

function formatCloudTime(timestamp: number): string {
  if (!timestamp) return getString("vertical-tabs-sync-no-file");
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function showSyncMenu(doc: Document, anchorEl: HTMLElement): void {
  dispatchVtEvent(doc, "vertical-tabs:close-more-menu");
  if (doc.getElementById(MENU_ID)) return;

  const rect = anchorEl.getBoundingClientRect();
  const colors = getContextMenuColors(doc);
  const iconColor = isDarkMode(doc) ? "#A2A2A2" : "#6C6C6C";
  const enabled = isSyncEnabled();
  const menu = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  menu.id = MENU_ID;
  menu.className = "vertical-tabs-more-menu";
  menu.style.cssText = `
    position: fixed;
    left: ${rect.left}px;
    top: ${rect.bottom + 4}px;
    z-index: 100000;
    padding: 4px 0;
    min-width: 196px;
    font-family: message-box;
    ${getPopupStyleSheet(doc)}
  `;

  const entries = [
    {
      icon: downloadIcon(iconColor),
      label: getString("vertical-tabs-sync-download"),
      event: "vertical-tabs:sync-download",
    },
    {
      icon: uploadIcon(iconColor),
      label: getString("vertical-tabs-sync-upload"),
      event: "vertical-tabs:sync-upload",
    },
  ];

  for (const entry of entries) {
    const row = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    row.className = "vertical-tabs-more-menu-item";
    row.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
      height: 34px;
      box-sizing: border-box;
      cursor: ${enabled ? "pointer" : "default"};
      white-space: nowrap;
      font-family: message-box;
      ${enabled ? "" : "opacity: 0.5;"}
    `;
    if (enabled) {
      row.addEventListener("mouseenter", () => {
        row.style.background = colors.hoverBg;
      });
      row.addEventListener("mouseleave", () => {
        row.style.background = "";
      });
    }

    const iconWrapper = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    iconWrapper.style.cssText =
      "display:flex;align-items:center;justify-content:center;width:16px;height:16px;";
    const icon = svgElement(doc, entry.icon);
    if (icon) iconWrapper.appendChild(icon);
    row.appendChild(iconWrapper);

    const label = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    label.textContent = entry.label;
    row.appendChild(label);
    if (enabled) {
      row.addEventListener("click", () => {
        closeMenu(true);
        dispatchVtEvent(doc, entry.event);
      });
    }
    menu.appendChild(row);
  }

  const footer = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  footer.style.cssText = `
    border-top: 1px solid ${isDarkMode(doc) ? "#555" : "#DBDBDB"};
    margin-top: 4px;
    padding: 7px 12px 4px;
    color: ${isDarkMode(doc) ? "#aaa" : "#777"};
    font-size: 11px;
    white-space: normal;
    line-height: 1.4;
  `;
  const renderFooter = (timestamp: number) => {
    footer.textContent = getString("vertical-tabs-sync-cloud-time", {
      args: { time: formatCloudTime(timestamp) },
    });
    if (!enabled) {
      const disabled = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      disabled.textContent = getString("vertical-tabs-sync-disabled");
      disabled.style.marginTop = "4px";
      footer.appendChild(disabled);
    }
  };
  renderFooter(getSyncCloudFileUpdatedAt());
  menu.appendChild(footer);

  if (!enabled) {
    const hideButton = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "button",
    ) as HTMLButtonElement;
    hideButton.className =
      "vertical-tabs-more-menu-item vertical-tabs-sync-hide-item";
    hideButton.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      height: 34px;
      width: 100%;
      box-sizing: border-box;
      border: none;
      background: transparent;
      color: inherit;
      font: inherit;
      text-align: left;
      padding: 8px 16px;
      cursor: pointer;
    `;
    hideButton.addEventListener("mouseenter", () => {
      hideButton.style.background = colors.hoverBg;
    });
    hideButton.addEventListener("mouseleave", () => {
      hideButton.style.background = "transparent";
    });
    const hideIconWrapper = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    hideIconWrapper.style.cssText =
      "display:flex;align-items:center;justify-content:center;width:16px;height:16px;flex:0 0 16px;";
    const hideIcon = svgElement(doc, xIcon(iconColor));
    if (hideIcon) hideIconWrapper.appendChild(hideIcon);
    hideButton.appendChild(hideIconWrapper);
    const hideLabel = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    hideLabel.textContent = getString("vertical-tabs-sync-hide-icon");
    hideButton.appendChild(hideLabel);
    hideButton.addEventListener("click", () => {
      if (isSyncEnabled()) return;
      closeMenu(true);
      setPref("verticalTabs.syncIconHidden", true);
      refreshSyncIconVisibility();
    });
    menu.appendChild(hideButton);
  }

  doc.documentElement?.appendChild(menu);
  animatePopupOpen(
    menu,
    placePopupWithinWindow(menu, rect.left, rect.bottom + 4),
  );
  setContextMenuOpen(doc, true);

  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const closeMenu = (animate: boolean): void => {
    if (!menu.isConnected) return;
    anchorEl.removeEventListener("mouseenter", cancelClose);
    anchorEl.removeEventListener("mouseleave", scheduleClose);
    menu.removeEventListener("mouseenter", cancelClose);
    menu.removeEventListener("mouseleave", scheduleClose);
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("vertical-tabs:sync-status", onSyncStatus);
    doc.removeEventListener("vertical-tabs:close-sync-menu", closeByRequest);
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = null;
    if (!animate) {
      menu.remove();
      if (!doc.getElementById("vertical-tabs-more-menu")) {
        setContextMenuOpen(doc, false);
      }
      return;
    }
    animatePopupClose(menu, () => {
      if (!doc.getElementById("vertical-tabs-more-menu")) {
        setContextMenuOpen(doc, false);
      }
    });
  };
  const closeByRequest = () => closeMenu(true);
  const onSyncStatus = (event: Event) => {
    const updatedAt = Number((event as CustomEvent).detail?.updatedAt) || 0;
    renderFooter(updatedAt);
  };
  const cancelClose = () => {
    if (leaveTimer) clearTimeout(leaveTimer);
    leaveTimer = null;
  };
  const scheduleClose = () => {
    if (leaveTimer) return;
    leaveTimer = setTimeout(() => closeMenu(true), 150);
  };
  const onMouseDown = (event: MouseEvent) => {
    if (
      menu.contains(event.target as Node) ||
      anchorEl.contains(event.target as Node)
    )
      return;
    closeMenu(true);
    if (!doc.getElementById(SIDEBAR_ID)?.contains(event.target as Node)) {
      scheduleCollapse(doc);
    }
  };

  anchorEl.addEventListener("mouseenter", cancelClose);
  anchorEl.addEventListener("mouseleave", scheduleClose);
  menu.addEventListener("mouseenter", cancelClose);
  menu.addEventListener("mouseleave", scheduleClose);
  doc.addEventListener("vertical-tabs:close-sync-menu", closeByRequest);
  doc.addEventListener("vertical-tabs:sync-status", onSyncStatus);
  setTimeout(() => {
    if (menu.isConnected) doc.addEventListener("mousedown", onMouseDown, true);
  }, 150);
}
