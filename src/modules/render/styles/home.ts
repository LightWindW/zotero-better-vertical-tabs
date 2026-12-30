import { SIDEBAR_ID } from "./tokens";

/** Auto-split section 4/7 of the sidebar stylesheet. */
export const homeStyles = `    #${SIDEBAR_ID} .vertical-tabs-item-pub {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* Extra field ("其他") for PDF reader tabs */
    #${SIDEBAR_ID} .vertical-tabs-item-extra {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 11px;
      color: var(--material-text-muted, #666);
    }

    /* Separator between extra and meta in PDF reader tabs */
    #${SIDEBAR_ID} .vertical-tabs-extra-separator {
      border-bottom: 0.5px solid #DBDBDB;
    }

    #${SIDEBAR_ID} .vertical-tabs-empty {
      padding: 12px 12px;
      text-align: center;
      color: var(--material-text-muted, #888);
      font-size: 12px;
      /* 展开/折叠动画期间侧栏变窄时保持一行，不换行（淡入淡出不变）。 */
      min-width: 0;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Separator line between categories and uncategorized items */
    #${SIDEBAR_ID} .vertical-tabs-separator {
      height: 1px;
      margin: 4px 12px;
      background: #DBDBDB;
      /* Must slide with the category-reorder gap shift like every other
         container child. */
      transition: transform 0.2s ease-out;
    }

    /* Upper library-tabs section: always visible at the top of the sidebar,
       mirroring every native library tab (Zotero 11+). Keeps the legacy
       class names so collapsed / dark / hover-card / animation rules apply. */
    #${SIDEBAR_ID} .vertical-tabs-home-block {
      flex: 0 0 auto;
      display: flex;
      flex-direction: column;
      position: relative;
      z-index: 2;
      overflow: hidden;
      box-sizing: border-box;
      background: var(--material-sidepane, #f5f5f5);
    }

    #${SIDEBAR_ID} .vertical-tabs-library-tabs {
      display: flex;
      flex-direction: column;
      position: relative;
      max-height: 45vh;
      overflow-y: auto;
      overflow-x: hidden;
      /* Preview geometry changes must never make the browser re-anchor scroll
         and shift the existing library rows. */
      overflow-anchor: none;
      /* Grows by one row while previewing a drop below the last library tab. */
      transition: padding-bottom 0.2s ease-out;
    }

    /* Scroll-free preview for lists that are NOT scrollable at rest: the drop
       placeholder is reserved by the sibling spacer below, so the list itself
       must never turn into a scroll port (scrollbar appearing + Gecko's
       drag-autoscroll was shifting the upper library rows up). */
    #${SIDEBAR_ID} .vertical-tabs-library-tabs.vt-library-scroll-free {
      overflow: visible;
    }

    /* Sibling bottom reservation used instead of list padding while dragging.
       It lives outside the scroll container, so growing/shrinking it moves the
       elements below the library section without touching the list's
       scrollHeight or scroll position. */
    #${SIDEBAR_ID} .vt-library-drop-spacer {
      flex: 0 0 auto;
      height: 0;
      pointer-events: none;
      overflow: hidden;
      transition: height 0.2s ease-out;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-drop-preview-shift {
      transform: translateY(var(--vt-drop-shift-y, 0px));
      transition: transform 0.25s var(--vt-drag-spring) var(--vt-ripple-delay, 0ms);
      will-change: transform;
    }

    /* Dragged library tab source row: collapses out of layout after the drag
       image is captured (same visual model as .vertical-tabs-item's
       vt-drag-source-collapsed), so a one-row blank gap can open elsewhere. */
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-source-collapsed {
      height: 0 !important;
      min-height: 0 !important;
      padding-top: 0 !important;
      padding-bottom: 0 !important;
      margin-top: 0 !important;
      margin-bottom: 0 !important;
      overflow: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: none !important;
    }

    /* Smoothly collapse a closed library-tab row so every element below the
       library section glides upward instead of jumping by one row. */
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-row-closing {
      min-height: 0 !important;
      overflow: hidden !important;
      pointer-events: none !important;
      transition:
        height 0.22s ease-out,
        margin-top 0.22s ease-out,
        margin-bottom 0.22s ease-out,
        padding-top 0.22s ease-out,
        padding-bottom 0.22s ease-out,
        opacity 0.18s ease-out !important;
    }

    /* Newly opened library-tab rows expand from zero height (and fade in) so
       the whole library section grows smoothly and the elements below glide
       down instead of jumping by one row. */
    @keyframes vt-library-row-enter {
      from {
        height: 0px;
        margin-top: 0px;
        margin-bottom: 0px;
        padding-top: 0px;
        padding-bottom: 0px;
        opacity: 0;
      }
      to {
        height: 44px;
        margin-top: 0px;
        margin-bottom: 0px;
        padding-top: 4px;
        padding-bottom: 4px;
        opacity: 1;
      }
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-row-entering {
      overflow: hidden !important;
      animation: vt-library-row-enter 0.24s ease-out both;
    }

    /* When a drop preview gap already reserved the new row's full height,
       only fade the row in so total section height stays constant. */
    @keyframes vt-library-row-fade-in {
      from { opacity: 0; }
      to { opacity: 1; }
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-row-entering-fade {
      animation: vt-library-row-fade-in 0.26s ease-out both;
    }

    /* Return / landing slot spacer for library rows (height is driven inline). */
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-drag-return-slot {
      min-height: 0 !important;
      padding-top: 0 !important;
      padding-bottom: 0 !important;
      border-width: 0 !important;
      background: transparent !important;
      box-shadow: none !important;
      outline: none !important;
      overflow: hidden !important;
      pointer-events: none !important;
    }

    /* Blank placeholder shown when the window has no library tab at all,
       so collections/searches can still be dropped into the upper section. */
    #${SIDEBAR_ID} .vertical-tabs-library-empty {
      display: none;
      flex: 0 0 auto;
      height: 32px;
      margin: 4px;
      border-radius: 4px;
      outline: 1px dashed #999;
      outline-offset: -1px;
      opacity: var(--vt-content-opacity, 1);
    }

    #${SIDEBAR_ID} .vertical-tabs-home-block.is-empty .vertical-tabs-library-empty {
      display: block;
    }

    /* Faint, thin insertion line for library-tab reorder / drop preview. */
    #${SIDEBAR_ID} .vertical-tabs-library-drop-indicator {
      position: absolute;
      left: 8px;
      right: 8px;
      height: 1px;
      background: rgba(120, 120, 120, 0.18);
      background: color-mix(in srgb, var(--material-text, #222) 15%, transparent);
      opacity: 0;
      border-radius: 0.5px;
      /* Paint the insertion line UNDER the remaining library rows so it never
         covers a row when sweeping between slots. */
      z-index: 0;
      pointer-events: none;
      transform: translateY(-50%) scaleX(var(--vt-indicator-scale, 0));
      transform-origin: 50% 50%;
      transition:
        opacity 0.15s ease,
        transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn {
      display: flex;
      flex-direction: row;
      align-items: center;
      /* Fixed 44px Hit Area height (margin:0 so neighbouring rows touch with
         zero gap) + inset 36px .vt-row-surface (4px top/bottom inset keeps the
         exact original 36px card height, 8px flex visual gap and 44px pitch).
         Intentionally NOT following the tab-height preference. */
      height: 44px;
      margin: 0;
      padding: 4px 16px 4px 13px;
      /* Rows are fixed-height items: bottom-padding placeholders / the
         list's max-height scrollport must never compress or push them. */
      flex: 0 0 auto;
      cursor: default;
      gap: 8px;
      position: relative;
      z-index: 1;
      border-radius: 5px;
      box-sizing: border-box;
      /* Default (non-highlighted) row fill — same default color as plain
         float cards / close-button gradients (#F2F2F2 light, #303030 dark). */
      background: #F2F2F2;
      /* Same cross-fade as tab rows: switching between a reader tab and the
         library moves .active between the row and this button. margin
         transitions too, for smooth strip <-> expanded switches. */
      transition: padding 0.2s ease-out, gap 0.2s ease-out, margin 0.2s ease-out, transform 0.25s var(--vt-drag-spring), background 0.2s ease, box-shadow 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn:hover {
      background: var(--material-hover, rgba(0, 0, 0, 0.04));
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.active {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.active:hover,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.active.vt-sidebar-row-hover {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
    }

    /* Context-menu hover lock: keep the source library row / category header
       highlighted and suppress native :hover on every other row/header until
       the next click. */
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-sidebar-row-hover:not(.active),
    #${SIDEBAR_ID} .vertical-tabs-category-header.vt-sidebar-row-hover {
      background: var(--material-hover, rgba(0, 0, 0, 0.04));
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn:hover:not(.vt-sidebar-row-hover) {
      background: #F2F2F2;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-category-header:hover:not(.vt-sidebar-row-hover) {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn.active:hover:not(.vt-sidebar-row-hover) {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn:hover:not(.vt-sidebar-row-hover) .vertical-tabs-item-close {
      opacity: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn-icon {
      width: 16px;
      height: 16px;
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: margin 0.2s ease-out;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn-title {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    /* Close button on library tabs: only present when >=2 library tabs are
       open, revealed on hover (and via the shared hover-card row class). */
    #${SIDEBAR_ID} .vertical-tabs-home-btn .vertical-tabs-item-close {
      display: none;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-closable .vertical-tabs-item-close {
      display: flex;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-closable:hover .vertical-tabs-item-close,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-closable.vt-sidebar-row-hover .vertical-tabs-item-close {
      opacity: 1;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.active .vertical-tabs-item-close {
      background: linear-gradient(to left, #fff 40%, transparent);
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn.active:hover .vertical-tabs-item-close,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.active.vt-sidebar-row-hover .vertical-tabs-item-close {
      opacity: 1;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-separator {
      height: 1px;
      margin: 4px 12px;
      background: #DBDBDB;
    }

    /* Drop zone: area below categories for removing items from categories */
    #${SIDEBAR_ID} .vertical-tabs-drop-zone {
      flex: 1;
      min-height: 32px;
      /* Uncategorised rows are direct children: zero container padding so
         their Hit Areas touch neighbouring category/rows without a dead band. */
      padding: 0;
      transition: background 0.3s ease, transform 0.2s ease-out;
      outline: none;
      position: relative;
    }

    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vt-drop-zone-preview {
      min-height: var(--vt-category-preview-height, 32px);
      transition: min-height 0.45s ease-out, background 0.3s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vertical-tabs-drop-zone-empty {
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100%;
      /* 展开/折叠动画期间侧栏变窄：空列表文案保持一行，不跟随宽度换行。 */
      white-space: nowrap;
      overflow: hidden;
    }

    /* Quick-create-category drop zone pinned above the categories container.
       The element is collapsed (height 0, invisible) by default; the
       newCategoryDrop module drives inline height/opacity through these
       transitions to expand/collapse it smoothly. */
    #${SIDEBAR_ID} .vertical-tabs-new-category-zone {
      flex: 0 0 auto;
      overflow: hidden;
      height: 0;
      opacity: 0;
      transition: height 0.3s ease, opacity 0.3s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-new-category-inner {
      box-sizing: border-box;
      height: 32px;
      margin: 2px 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      color: #6C6C6C;
      outline: 1px dashed #999;
      outline-offset: -1px;
      border-radius: 4px;
      user-select: none;
      overflow: hidden;
    }

    /* Fade the label with the rest of the content in the 35px collapsed
       sidebar (same mechanism as item titles). */
    #${SIDEBAR_ID} .vertical-tabs-new-category-inner span {
      opacity: var(--vt-content-opacity, 1);
      transition: opacity 0.15s ease;
      white-space: nowrap;
    }

    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vt-drop-preview-empty,
    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vt-drop-preview-top-gap {
      position: relative;
    }

    #${SIDEBAR_ID} .vertical-tabs-drop-zone::before {
      content: "";
      position: absolute;
      left: 8px;
      right: 8px;
      top: var(--vt-drop-indicator-top-offset, 50%);
      transform: translateY(-50%) scaleX(0);
      transform-origin: 50% 50%;
      height: 1px;
      background: rgba(120, 120, 120, 0.18);
      background: color-mix(in srgb, var(--material-text, #222) 15%, transparent);
      border-radius: 0.5px;
      z-index: 10;
      pointer-events: none;
      opacity: 0;
      transition:
        opacity 0.15s ease,
        transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
    }

    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vt-drop-preview-empty::before,
    #${SIDEBAR_ID} .vertical-tabs-drop-zone.vt-drop-preview-top-gap::before {
      opacity: 1;
      transform: translateY(-50%) scaleX(1);
    }

    #${SIDEBAR_ID} .vertical-tabs-items.vt-drop-preview-top-gap {
      position: relative;
    }

    #${SIDEBAR_ID} .vertical-tabs-items::before {
      content: "";
      position: absolute;
      left: 8px;
      right: 8px;
      top: var(--vt-drop-indicator-top-offset, 50%);
      transform: translateY(-50%) scaleX(0);
      transform-origin: 50% 50%;
      height: 1px;
      background: rgba(120, 120, 120, 0.18);
      background: color-mix(in srgb, var(--material-text, #222) 15%, transparent);
      border-radius: 0.5px;
      z-index: 10;
      pointer-events: none;
      opacity: 0;
      transition:
        opacity 0.15s ease,
        transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
    }

    #${SIDEBAR_ID} .vertical-tabs-items.vt-drop-preview-top-gap::before {
      opacity: 1;
      transform: translateY(-50%) scaleX(1);
    }

    /* Collapsed (floating, not expanded): icon-only layout */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-header {
      padding: 6px 0;
    }

    /* macOS traffic lights overlap the sidebar's top edge after the native
       tab bar is hidden. Reserve 30px of space above controls. */
    #${SIDEBAR_ID}.vertical-tabs-macos-native-tabbar-hidden .vertical-tabs-header {
      margin-top: 30px;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-search,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-more-btn,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-sync-btn {
      pointer-events: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-pin-btn {
      margin-left: 5px;
      margin-right: 5px;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-category-header {
      padding: 4px 0 4px 10px;
      gap: 0;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-chevron {
      margin-left: 0;
      margin-right: 0;
    }
`;
