import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { getContextMenuColors, isDarkMode } from "../render/colorUtils";
import { getPopupStyleSheet } from "../render/popupStyleUtils";
import { dispatchVtEvent } from "../core/events";
import {
  helpIcon,
  importIcon,
  plusIcon,
  settingIcon,
  starIcon,
  svgElement,
  upArrowIcon,
  xIcon,
  yesIcon,
} from "../ui/iconSvgs";
import {
  countLiveMainWindows,
  promptDissolveMainWindow,
} from "../track/closedWindowRestore";
import {
  animatePopupClose,
  animatePopupOpen,
  placePopupWithinWindow,
} from "../ui/popupAnimation";
import { getCachedStatus } from "../update/versionInfo";
import {
  getUnreadFeatureVersions,
  markFeatureVersionsRead,
} from "../features/featuresState";
import { showFeaturesDialog } from "../features/featuresDialog";
import {
  getExpandMode,
  scheduleCollapse,
  setContextMenuOpen,
  setExpandMode,
  SIDEBAR_ID,
  type ExpandMode,
} from "../sidebar/sidebar";

/** Class kept on the More button while its popup menu is open (hover look). */
export const MORE_MENU_ANCHOR_OPEN_CLASS = "vertical-tabs-more-btn-menu-open";

export function showMoreMenu(doc: Document, anchorEl: HTMLElement): void {
  dispatchVtEvent(doc, "vertical-tabs:close-sync-menu");
  const existing = doc.getElementById("vertical-tabs-more-menu");
  if (existing) {
    return;
  }

  const mc = getContextMenuColors(doc);
  const rect = anchorEl.getBoundingClientRect();
  const dark = isDarkMode(doc);
  const iconColor = dark ? "#A2A2A2" : "#6C6C6C";
  const updateBadgeColor = dark ? "#ff8a80" : "#d93025";
  const featuresBadgeColor = dark ? "#6fbf8f" : "#2e7d4f";
  const hasUpdate = getCachedStatus().state === "outdated";
  const unreadFeatures = getUnreadFeatureVersions();
  const canDissolveWindow = countLiveMainWindows() > 1;

  const menu = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  menu.id = "vertical-tabs-more-menu";
  menu.className = "vertical-tabs-more-menu";
  menu.style.cssText = `
    position: fixed;
    left: ${rect.left}px;
    top: ${rect.bottom + 4}px;
    z-index: 100000;
    padding: 4px 0;
    min-width: 160px;
    font-family: message-box;
    ${getPopupStyleSheet(doc)}
  `;

  const items: {
    icon: string;
    label: string;
    action: () => void;
    divider?: boolean;
    disabled?: boolean;
    tooltip?: string;
    badge?: { icon: string; label: string; kind: "update" | "features" };
  }[] = [
    {
      icon: plusIcon(iconColor),
      label: getString("vertical-tabs-add-category"),
      action: () => dispatchVtEvent(doc, "vertical-tabs:add-category"),
    },
    {
      icon: importIcon(iconColor),
      label: getString("vertical-tabs-import-category"),
      action: () => dispatchVtEvent(doc, "vertical-tabs:show-import-dialog"),
    },
    {
      icon: xIcon(iconColor),
      label: getString("vertical-tabs-dissolve-window"),
      disabled: !canDissolveWindow,
      ...(canDissolveWindow
        ? {}
        : { tooltip: getString("vertical-tabs-dissolve-window-disabled-hint") }),
      action: () => {
        void promptDissolveMainWindow(doc);
      },
    },
    {
      divider: true,
      icon: "",
      label: "",
      action: () => {},
    },
    // Expand modes: no leading icon by default; the ACTIVE mode shows the
    // yes.svg checkmark in the icon slot.
    ...(
      [
        ["auto", "vertical-tabs-expand-mode-auto"],
        ["manual", "vertical-tabs-expand-mode-manual"],
        ["minimal", "vertical-tabs-expand-mode-minimal"],
      ] as [ExpandMode, Parameters<typeof getString>[0]][]
    ).map(([mode, labelKey]) => ({
      icon: getExpandMode() === mode ? yesIcon(iconColor) : "",
      label: getString(labelKey),
      action: () => setExpandMode(doc, mode),
    })),
    {
      divider: true,
      icon: "",
      label: "",
      action: () => {},
    },
    {
      icon: settingIcon(iconColor),
      label: getString("vertical-tabs-plugin-settings"),
      action: () => dispatchVtEvent(doc, "vertical-tabs:open-preferences"),
      // 有新版本时在这行右侧挂一个淡红胶囊，提示用户进去更新。
      ...(hasUpdate
        ? {
            badge: {
              icon: upArrowIcon(updateBadgeColor),
              label: getString("vertical-tabs-update-available"),
              kind: "update" as const,
            },
          }
        : {}),
    },
    // 只有存在未读的新功能介绍时才出现；点击后弹窗只展示未读版本，并记为已读。
    ...(unreadFeatures.length
      ? [
          {
            icon: starIcon(featuresBadgeColor),
            label: getString("vertical-tabs-features"),
            action: () => {
              showFeaturesDialog(doc, { versions: unreadFeatures });
              markFeatureVersionsRead(
                unreadFeatures.map((item) => item.version),
              );
            },
            badge: {
              icon: starIcon(featuresBadgeColor),
              label: getString("vertical-tabs-features-badge"),
              kind: "features" as const,
            },
          },
        ]
      : []),
    {
      icon: helpIcon(iconColor),
      label: getString("vertical-tabs-help"),
      action: () => dispatchVtEvent(doc, "vertical-tabs:show-help-dialog"),
    },
  ];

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
    const tip = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "div",
    ) as HTMLElement;
    tip.textContent = text;
    tip.style.cssText = `
      position: fixed;
      left: 0;
      top: 0;
      z-index: 100001;
      pointer-events: none;
      padding: 5px 9px;
      border-radius: 4px;
      font-size: 12px;
      font-family: message-box;
      white-space: nowrap;
      background: ${dark ? "#3a3a3a" : "#2f2f2f"};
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
    const left = Math.min(maxLeft, r.right + 10);
    const top = Math.max(8, r.top + r.height / 2 - tipRect.height / 2);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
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

  for (const item of items) {
    if (item.divider) {
      const divider = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "div",
      ) as HTMLElement;
      divider.style.cssText = `
        border-top: 1px solid ${isDarkMode(doc) ? "#555" : "#DBDBDB"};
        margin: 4px 12px;
        height: 0;
        font-size: 0;
        line-height: 0;
        pointer-events: none;
      `;
      menu.appendChild(divider);
      continue;
    }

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
      cursor: default;
      white-space: nowrap;
      font-family: message-box;
      ${item.disabled ? "opacity: 0.45;" : ""}
    `;
    if (item.disabled) row.setAttribute("aria-disabled", "true");
    row.addEventListener("mouseenter", () => {
      if (item.disabled) {
        if (item.tooltip) showTooltip(item.tooltip, row);
        return;
      }
      row.style.background = mc.hoverBg;
    });
    row.addEventListener("mouseleave", () => {
      if (item.disabled) {
        removeTooltip();
        return;
      }
      row.style.background = "";
    });

    const iconWrapper = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    iconWrapper.style.cssText =
      "display:flex;align-items:center;justify-content:center;width:16px;height:16px;";
    // DOMParser insertion (not innerHTML) — Zotero's sanitizer strips the
    // svg xmlns with a console warning / flattens it without. Empty icon
    // (inactive mode entries) yields null and leaves the slot blank.
    const iconSvgEl = svgElement(doc, item.icon);
    if (iconSvgEl) iconWrapper.appendChild(iconSvgEl);
    row.appendChild(iconWrapper);

    const labelEl = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    labelEl.textContent = item.label;
    row.appendChild(labelEl);

    if (item.badge) {
      const pill = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span",
      ) as HTMLElement;
      pill.className =
        item.badge.kind === "features"
          ? "vertical-tabs-features-pill"
          : "vertical-tabs-update-pill";
      const badgeIcon = svgElement(doc, item.badge.icon);
      if (badgeIcon) pill.appendChild(badgeIcon);
      const badgeText = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "span",
      ) as HTMLElement;
      badgeText.textContent = item.badge.label;
      pill.appendChild(badgeText);
      row.appendChild(pill);
    }

    row.addEventListener("click", () => {
      if (item.disabled) return;
      removeTooltip();
      closeMoreMenu(true);
      item.action();
    });

    menu.appendChild(row);
  }

  doc.documentElement?.appendChild(menu);
  anchorEl.classList.add(MORE_MENU_ANCHOR_OPEN_CLASS);
  // Clamp the menu inside the window and play the shared appear animation
  // (identical keyframes to the other VT popups). The anchor stays "below the
  // button", aligned with its left edge.
  animatePopupOpen(
    menu,
    placePopupWithinWindow(menu, rect.left, rect.bottom + 4),
  );
  setContextMenuOpen(doc, true);

  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleClose = () => {
    if (leaveTimer) return;
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      closeMoreMenu(true);
    }, 150);
  };
  const cancelClose = () => {
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  };

  const onAnchorEnter = cancelClose;
  const onAnchorLeave = scheduleClose;
  const onMenuEnter = cancelClose;
  const onMenuLeave = scheduleClose;

  anchorEl.addEventListener("mouseenter", onAnchorEnter);
  anchorEl.addEventListener("mouseleave", onAnchorLeave);
  menu.addEventListener("mouseenter", onMenuEnter);
  menu.addEventListener("mouseleave", onMenuLeave);

  const sidebar = doc.getElementById(SIDEBAR_ID);

  const closeMoreMenu = (animate: boolean): void => {
    removeTooltip();
    anchorEl.classList.remove(MORE_MENU_ANCHOR_OPEN_CLASS);
    if (!menu.isConnected) return;
    doc.removeEventListener("vertical-tabs:close-more-menu", closeByRequest);
    anchorEl.removeEventListener("mouseenter", onAnchorEnter);
    anchorEl.removeEventListener("mouseleave", onAnchorLeave);
    menu.removeEventListener("mouseenter", onMenuEnter);
    menu.removeEventListener("mouseleave", onMenuLeave);
    doc.removeEventListener("mousedown", closeMenu, true);
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    if (!animate) {
      menu.remove();
      if (!doc.getElementById("vertical-tabs-sync-menu")) {
        setContextMenuOpen(doc, false);
      }
      return;
    }
    // Shared close path: leave keyframes + 300ms fallback; removes the element
    // and releases the menu-open flag no matter whether animationend arrives.
    animatePopupClose(menu, () => {
      if (!doc.getElementById("vertical-tabs-sync-menu")) {
        setContextMenuOpen(doc, false);
      }
    });
  };

  const closeByRequest = () => closeMoreMenu(true);
  doc.addEventListener("vertical-tabs:close-more-menu", closeByRequest);

  const closeMenu = (e: MouseEvent) => {
    if (!menu.isConnected) {
      doc.removeEventListener("mousedown", closeMenu, true);
      return;
    }
    const target = e.target as Node;
    if (menu.contains(target)) return;
    if (anchorEl.contains(target)) return;
    if (sidebar?.contains(target)) {
      closeMoreMenu(true);
      return;
    }
    closeMoreMenu(true);
    scheduleCollapse(doc);
  };

  setTimeout(() => {
    if (!menu.isConnected) return;
    doc.addEventListener("mousedown", closeMenu, true);
  }, 150);
}
