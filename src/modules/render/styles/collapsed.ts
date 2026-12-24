import { SIDEBAR_ID } from "./tokens";

/** Auto-split section 5/7 of the sidebar stylesheet. */
export const collapsedStyles = `    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-btn {
      padding: 4px 0;
      gap: 0;
    }

    /* Collapsed-edge hit testing is mode/row dependent and handled by the
       document listener, including the minimal strip's hidden handle. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-resize-handle {
      pointer-events: none;
      cursor: inherit;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-btn {
      margin-left: 0;
      margin-right: 0;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-content {
      pointer-events: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-close,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-btn .vertical-tabs-item-close {
      display: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-icon,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-icon-fallback,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-btn-icon {
      margin-left: 9px;
      margin-right: 9px;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-empty {
      padding: 12px 4px;
      font-size: 10px;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-drop-zone {
      min-height: 20px;
    }

    /* Minimal collapsed strip (auto-expand off + compact-strip pref): a 20px
       bar showing only the plugin icon, vertically centered. Everything else
       is hidden and the whole bar acts as a pin button. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating.vertical-tabs-sidebar-minimal {
      width: 20px;
      min-width: 20px;
      cursor: pointer;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-minimal .vertical-tabs-header,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-minimal .vertical-tabs-home-block,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-minimal .vertical-tabs-categories,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-minimal .vertical-tabs-resize-handle {
      display: none;
    }

    #${SIDEBAR_ID} .vertical-tabs-minimal-icon {
      display: none;
      /* Always a FLOATING element (independent of the minimal class): fixed
         at the vertical center of the sidebar and horizontally centered on
         the 20px minimal strip, at a constant 12px size. The minimal-mode
         pin/unpin animations fade it out/in in place — without this it
         falls back into the document flow the moment the minimal class is
         removed (appearing at the bottom at the favicon's natural size). */
      position: absolute;
      top: 50%;
      left: 10px;
      transform: translate(-50%, -50%);
      width: 12px;
      height: 12px;
      z-index: 11;
      pointer-events: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-minimal .vertical-tabs-minimal-icon {
      display: block;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-separator,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-separator {
      margin: 4px 6px;
    }

    /* Fade right-side content during the last 5px of collapse (40px -> 35px) */
    #${SIDEBAR_ID} .vertical-tabs-search,
    #${SIDEBAR_ID} .vertical-tabs-more-btn,
    #${SIDEBAR_ID} .vertical-tabs-sync-btn,
    #${SIDEBAR_ID} .vertical-tabs-category-name,
    #${SIDEBAR_ID} .vertical-tabs-count,
    #${SIDEBAR_ID} .vertical-tabs-item-content,
    #${SIDEBAR_ID} .vertical-tabs-home-btn-title,
    #${SIDEBAR_ID} .vertical-tabs-empty {
      opacity: var(--vt-content-opacity, 1);
    }

    /* Disable only the sidebar's own layout transition while pin/strip
       animation writes width every frame. Child rows keep their margin,
       padding, and opacity transitions so the expanded layout does not pop. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resizing {
      transition: none !important;
    }

    /* Keep the resize cursor stable while the pointer crosses rows and
       controls inside the expanded sidebar. Their own cursor declarations
       would otherwise override the inherited cursor during the drag. */
    :root.vertical-tabs-resizing-cursor,
    :root.vertical-tabs-resizing-cursor * {
      cursor: col-resize !important;
    }

    /* An overlay owns pointer hit testing across the sidebar during resize,
       preventing row hover/click cursors while document mouse listeners
       continue tracking the drag. */
    #${SIDEBAR_ID} .vertical-tabs-resize-overlay {
      position: absolute;
      inset: 0;
      z-index: 2147483647;
      pointer-events: auto !important;
      cursor: col-resize !important;
      background: transparent;
    }

    /* Resize handle: draggable right edge */
    #${SIDEBAR_ID} .vertical-tabs-resize-handle {
      position: absolute;
      top: 0;
      right: 0;
      width: 3px;
      height: 100%;
      cursor: col-resize;
      background: transparent;
      z-index: 10;
    }

    #${SIDEBAR_ID} .vertical-tabs-resize-handle::after {
      content: "";
      position: absolute;
      top: 0;
      right: 0;
      width: 1px;
      height: 100%;
      background: transparent;
      pointer-events: none;
      transition: background 0.15s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-resize-handle:hover,
    #${SIDEBAR_ID} .vertical-tabs-resize-handle.active {
      background: transparent;
    }

    #${SIDEBAR_ID} .vertical-tabs-resize-handle:hover::after,
    #${SIDEBAR_ID} .vertical-tabs-resize-handle.active::after {
      background: rgba(128, 128, 128, 0.5);
    }

    /* More menu popup */
    .vertical-tabs-more-menu {
      transform-origin: top right;
      animation: vt-more-menu-appear 0.15s ease-out;
    }

    /* Shared popup open/close animation (context menus) — same keyframes as
       the more menu; transform-origin is pinned inline per menu. */
    .vt-popup-appear {
      animation: vt-more-menu-appear 0.15s ease-out;
    }

    .vt-popup-leaving {
      animation: vt-more-menu-leave 0.15s ease-out forwards;
      pointer-events: none;
    }

    .vertical-tabs-more-menu-item img {
      display: block;
    }

    /* 「插件设置」行右侧的新版本胶囊（moreMenu.ts 在有更新时插入）。 */
    .vertical-tabs-more-menu-item .vertical-tabs-update-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      margin-left: auto;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(217, 48, 37, 0.12);
      color: #d93025;
      font-size: 11px;
      line-height: 1.5;
      white-space: nowrap;
    }

    .vertical-tabs-more-menu-item .vertical-tabs-update-pill svg {
      display: block;
      width: 10px;
      height: 10px;
    }

    /* 「新功能介绍」行右侧的绿色胶囊（moreMenu.ts 在有未读新功能时插入）。 */
    .vertical-tabs-more-menu-item .vertical-tabs-features-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      margin-left: auto;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(66, 97, 77, 0.12);
      color: #2e7d4f;
      font-size: 11px;
      line-height: 1.5;
      white-space: nowrap;
    }

    .vertical-tabs-more-menu-item .vertical-tabs-features-pill svg {
      display: block;
      width: 10px;
      height: 10px;
    }

    /* Save success animation */
    .vt-save-success-overlay {
      position: absolute;
      inset: 0;
      z-index: 10;
      pointer-events: none;
      overflow: hidden;
      border-radius: inherit;
    }

    .vt-save-success-bar {
      position: absolute;
      top: 0;
      left: 0;
      height: 100%;
      filter: brightness(0.85);
      animation: vt-save-bar 3s ease-in-out forwards;
    }

    .vt-save-success-text {
      position: absolute;
      top: 0;
      left: 0;
      height: 100%;
      display: flex;
      align-items: center;
      white-space: nowrap;
      font-size: 12px;
      font-weight: 600;
      color: #fff;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
      animation: vt-save-text 3s ease-in-out forwards;
    }

    @keyframes vt-more-menu-appear {
      from { opacity: 0; transform: scale(0.95); }
      to { opacity: 1; transform: scale(1); }
    }

    @keyframes vt-more-menu-leave {
      from { opacity: 1; transform: scale(1); }
      to { opacity: 0; transform: scale(0.95); }
    }

    @keyframes vt-save-bar {
      0% { width: 0%; left: 0; }
      33% { width: 100%; left: 0; }
      66% { width: 100%; left: 0; }
      100% { width: 0%; left: 100%; }
    }

    @keyframes vt-save-text {
      0% { left: 0%; transform: translateX(-100%); opacity: 0; }
      10% { opacity: 1; }
      33% { left: 50%; transform: translateX(calc(-50% - 10px)); }
      66% { left: 70%; transform: translateX(calc(-70% - 10px)); }
      100% { left: 100%; transform: translateX(0); opacity: 1; }
    }
`;
