import { MAX_PANEL_WIDTH, PANEL_WIDTH, SIDEBAR_ID } from "./tokens";

/** Auto-split section 1/7 of the sidebar stylesheet. */
export const layoutStyles = `    #${SIDEBAR_ID} {
      position: relative;
      flex-shrink: 0;
      width: ${PANEL_WIDTH};
      min-width: 160px;
      max-width: ${MAX_PANEL_WIDTH};
      height: 100%;
      background: var(--material-sidepane, #f5f5f5);
      border-right: 1px solid #DBDBDB;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      font-family: inherit;
      font-size: 13px;
      color: var(--material-text, #222);
      user-select: none;
      --vt-content-opacity: 1;
      /* Almost-critically-damped spring (~1% overshoot, settles in 0.25s).
         Used for drag lift settle, ripple avoidance and drop-hint gliding. */
      --vt-drag-spring: linear(0, 0.008, 0.03, 0.075, 0.14, 0.22, 0.35, 0.55, 0.72, 0.86, 0.94, 0.985, 1.008, 1.012, 1.006, 1.001, 1);
      /* Small pop for the picked-up row. */
      --vt-drag-pop: cubic-bezier(0.34, 1.4, 0.64, 1);
    }

    #${SIDEBAR_ID}[hidden] {
      display: none !important;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-pinned {
      position: relative;
      width: 100% !important;
      height: 100%;
      flex-shrink: 0;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating {
      position: relative;
      width: 35px;
      min-width: 35px;
      height: 100%;
      z-index: 100000;
      flex-shrink: 0;
      border-right: 1px solid #DBDBDB;
      box-shadow: none;
      overflow: hidden;
      transition: width 0.2s, border-color 0.2s, box-shadow 0.2s;
      transition-timing-function: ease-out;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating.vertical-tabs-sidebar-expanded {
      width: var(--vt-expanded-width, ${PANEL_WIDTH});
      border-right-color: transparent;
      box-shadow: 2px 0 8px rgba(0, 0, 0, 0.15);
      pointer-events: auto;
      transition-timing-function: ease-in;
    }

    /* Embedded automatic expansion reserves layout space, so it does not
       need the floating panel shadow that separates an overlay from content. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating.vertical-tabs-sidebar-expanded.vertical-tabs-sidebar-embedded-expanded {
      box-shadow: none;
    }

    #${SIDEBAR_ID} .vertical-tabs-header {
      display: flex;
      align-items: center;
      justify-content: flex-start;
      /* Keep the fixed controls above the scrollable tab rows.  The rows can
         still occupy the same screen coordinates while the list is scrolled;
         an opaque stacking layer makes the header a real hit-test boundary. */
      position: relative;
      z-index: 2;
      background: var(--material-sidepane, #f5f5f5);
      pointer-events: auto;
      /* Total height is exactly 40px (padding and border included). */
      height: 40px;
      box-sizing: border-box;
      padding: 5.5px 6px 6px 5.5px;
      margin-top: 0px;
      border-bottom: 1px solid var(--material-border, #ccc);
      font-weight: 600;
      transition: padding 0.2s ease-out, gap 0.2s ease-out, margin-top 0.3s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-search {
      flex: 1;
      min-width: 0;
      height: 20px;
      padding: 2px 8px;
      border: 1.5px solid transparent;
      border-radius: 12px;
      background: var(--material-background, #fff);
      color: var(--material-text, #222);
      font-size: 12px;
      outline: none;
      transition: border-color 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-search::placeholder {
      color: var(--material-text-muted, #999);
    }

    #${SIDEBAR_ID} .vertical-tabs-search:focus {
      border-color: #DBDBDB;
    }

    #${SIDEBAR_ID} .vertical-tabs-pin-btn {
      background: transparent;
      border: none;
      cursor: default;
      color: #6C6C6C;
      padding: 4px;
      margin-right: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: padding 0.2s ease-out, margin 0.2s ease-out, background 0.2s ease-out;
    }

    #${SIDEBAR_ID} .vertical-tabs-pin-icon {
      width: 16px;
      height: 16px;
      object-fit: contain;
      display: block;
    }

    #${SIDEBAR_ID} .vertical-tabs-pin-btn:hover {
      background: var(--material-button-hover, rgba(0, 0, 0, 0.06));
      border-radius: 4px;
      color: #999;
    }

    #${SIDEBAR_ID} .vertical-tabs-more-btn,
    #${SIDEBAR_ID} .vertical-tabs-sync-btn {
      position: relative;
      background: transparent;
      border: none;
      cursor: default;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      flex: 0 0 24px;
      font-size: 18px;
      line-height: 1;
      padding: 0 4px;
      margin: 0 3px 0 3.5px;
      color: #6C6C6C;
    }

    #${SIDEBAR_ID} .vertical-tabs-sync-btn {
      min-width: 0;
      overflow: hidden;
      opacity: 1;
      transition: opacity 180ms ease, flex-basis 220ms ease, width 220ms ease,
        margin 220ms ease, padding 220ms ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-sync-btn.vertical-tabs-sync-btn-hidden {
      width: 0;
      flex-basis: 0;
      padding-left: 0;
      padding-right: 0;
      margin-left: 0;
      margin-right: 0;
      opacity: 0;
      visibility: hidden;
      pointer-events: none;
      transition: opacity 180ms ease, flex-basis 220ms ease, width 220ms ease,
        margin 220ms ease, padding 220ms ease, visibility 0s 220ms;
    }

    #${SIDEBAR_ID} .vertical-tabs-sync-btn svg {
      flex-shrink: 0;
      display: block;
      width: 16px;
      height: 16px;
    }

    /* 有新版本时的红点：贴在「⋯」按钮右上角，外圈用侧栏底色描边避免糊在
       按钮笔画上。由 updateBadge.ts 切换 data-vt-update 属性。 */
    #${SIDEBAR_ID} .vertical-tabs-more-btn[data-vt-update="1"]::after {
      content: "";
      position: absolute;
      top: 1px;
      right: 1px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #e5484d;
      box-shadow: 0 0 0 1.5px var(--material-sidepane, #f5f5f5);
      pointer-events: none;
    }

    /* 有新功能未读时的绿点：颜色 = 拖拽占位符原色（深色模式在下面覆盖为更亮的绿）。
       默认贴右；与红点并存时红点让位到左侧（右 8px），绿点保持最右。 */
    #${SIDEBAR_ID} .vertical-tabs-more-btn[data-vt-features="1"]::before {
      content: "";
      position: absolute;
      top: 1px;
      right: 1px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #42614d;
      box-shadow: 0 0 0 1.5px var(--material-sidepane, #f5f5f5);
      pointer-events: none;
    }

    #${SIDEBAR_ID} .vertical-tabs-more-btn[data-vt-update="1"][data-vt-features="1"]::after {
      right: 8px;
    }

    #${SIDEBAR_ID} .vertical-tabs-more-btn svg {
      display: block;
      width: 16px;
      height: 16px;
      flex-shrink: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-more-btn:hover,
    #${SIDEBAR_ID} .vertical-tabs-more-btn.vertical-tabs-more-btn-menu-open,
    #${SIDEBAR_ID} .vertical-tabs-sync-btn:hover {
      background: var(--material-button-hover, rgba(0, 0, 0, 0.06));
      border-radius: 4px;
      color: #999;
    }

    #${SIDEBAR_ID} .vertical-tabs-categories {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      /* Thin scrollbar is always reserved (no reflow when it appears); its
         thumb color is driven inline by scrollbarAutoHide.ts (rAF fade,
         transparent while idle). */
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
      /* No container top/bottom padding band between adjacent headers, rows
         and the uncategorized drop-zone — Hit Areas meet gap:0. */
      padding: 0;
      /* Anchors the category-reorder gap indicator (absolute, scrolls with
         the content) and offsetTop-based layout measurements. */
      position: relative;
      z-index: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-category {
      display: grid;
      grid-template-rows: auto 1fr;
      transition: grid-template-rows 0s ease, background 0.3s ease, transform 0.25s var(--vt-drag-spring);
      /* Gapless Hit Area: category wrappers touch; visual breathing space is
         drawn inside by header/item .vt-row-surface insets. */
      margin-bottom: 0;
      position: relative;
      /* Dashed drop frame is drawn on the floating ::after overlay, never as
         a border/outline on the grid container itself. */
      outline: none;
      border-radius: 4px;
    }

    #${SIDEBAR_ID} .vertical-tabs-category-header {
      display: flex;
      align-items: center;
      /* 40px Hit Area box (touches adjacent rows/headers with 0 gap); visual
         highlight is the inset 36px .vt-row-surface (2px inset top/bottom). */
      min-height: 40px;
      height: 40px;
      box-sizing: border-box;
      overflow: hidden;
      padding: 4px 12px 4px 10px;
      cursor: default;
      gap: 6px;
      position: relative;
      transition: padding 0.2s ease-out, gap 0.2s ease-out, background 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-category-header > * {
      position: relative;
      z-index: 2;
    }

    #${SIDEBAR_ID} .vertical-tabs-category-header .vt-save-success-overlay {
      position: absolute;
      z-index: 10;
    }
`;
