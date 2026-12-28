import { MAX_PANEL_WIDTH, SIDEBAR_ID, WRAPPER_ID, SPLITTER_ID } from "./tokens";

/** Auto-split section 7/7 of the sidebar stylesheet. */
export const overlaysStyles = `      #${SIDEBAR_ID} .vertical-tabs-item-reader-loaded-indicator {
        background: #4a9e6e;
      }

      #${SIDEBAR_ID} .vertical-tabs-category::before {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-category.drag-over,
      #${SIDEBAR_ID} .vertical-tabs-drop-zone.drag-over {
        --vt-drop-outline-color: #888;
      }

      #${SIDEBAR_ID} .vertical-tabs-new-category-inner {
        color: #A2A2A2;
        outline-color: #888;
      }

      #${SIDEBAR_ID} .vertical-tabs-separator,
      #${SIDEBAR_ID} .vertical-tabs-home-separator {
        background: #555;
      }

      #${SIDEBAR_ID} .vertical-tabs-extra-separator {
        border-bottom-color: #555;
      }

      #${SIDEBAR_ID} .vertical-tabs-item-extra {
        color: var(--material-text-muted, #aaa);
      }

      #${SIDEBAR_ID} .vertical-tabs-item-close {
        color: #999;
        background: linear-gradient(to right, transparent, var(--vt-close-bg, #303030) 60%);
      }

      #${SIDEBAR_ID} .vertical-tabs-item.active .vertical-tabs-item-close,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.active .vertical-tabs-item-close {
        background: linear-gradient(to left, #626262 40%, transparent);
      }

      #${SIDEBAR_ID} .vertical-tabs-item-close::before {
        background: linear-gradient(to left, var(--material-hover, rgba(255, 255, 255, 0.05)), transparent);
      }

      #${SIDEBAR_ID} .vertical-tabs-item-close:hover {
        color: #ccc;
      }

      #${SIDEBAR_ID} .vertical-tabs-count {
        background: var(--material-chip, rgba(255, 255, 255, 0.1));
        color: var(--material-text-muted, #aaa);
      }

      #${SIDEBAR_ID} .vertical-tabs-item-meta {
        color: var(--material-text-muted, #aaa);
      }

      #${SIDEBAR_ID}.vertical-tabs-sidebar-floating {
        border-right-color: #555;
        box-shadow: none;
      }

      #${SIDEBAR_ID}.vertical-tabs-sidebar-floating.vertical-tabs-sidebar-expanded {
        border-right-color: transparent;
        box-shadow: 2px 0 8px rgba(0, 0, 0, 0.4);
      }
    }

    /* Wrapper and splitter: VT sits in a vbox inside #browser, before #tabs-deck */
    #${WRAPPER_ID} {
      flex-shrink: 0;
      min-width: 160px;
      max-width: ${MAX_PANEL_WIDTH};
      overflow: visible;
      position: relative;
      /* Must paint above Zotero's #zotero-tab-cover (position:fixed, z-index:2,
         opaque) — the white loading mask Zotero shows while a reader-unloaded
         tab loads on select. Without this the cover blanks the whole VT
         (only z-index:2 category headers survive) for the reader's entire
         load time. */
      z-index: 3;
    }

    #${WRAPPER_ID}[hidden] {
      display: none !important;
    }

    #${SPLITTER_ID} {
      width: 4px;
      min-width: 4px;
      background: var(--material-border, #ccc);
      cursor: col-resize;
      border-right: 1px solid var(--material-border, #ccc);
      flex-shrink: 0;
    }

    #${SPLITTER_ID}[hidden] {
      display: none !important;
    }

    /* Zotero positions the stacked pane against the window, outside the
       browser's flex layout. Move it visually with a transform so the
       reserved width cannot participate in the native splitter's sizing
       calculation and feed back into the VT wrapper width. */
    #zotero-context-pane.stacked {
      transform: translateX(var(--vt-context-pane-offset, 0px));
    }

    /* User preference: settle every sidebar visual change immediately. Keep
       this rule after the component transition declarations so it wins the
       cascade for nested controls as well as the sidebar itself. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-no-animations,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-no-animations * {
      transition: none !important;
    }

    @media (prefers-color-scheme: dark) {
      #${SPLITTER_ID} {
        background: var(--material-border, #555);
        border-right-color: var(--material-border, #555);
      }

      .vertical-tabs-more-menu-item .vertical-tabs-update-pill {
        background: rgba(255, 138, 128, 0.16);
        color: #ff8a80;
      }

      /* 深色模式绿点用更亮的绿（拖拽占位符色 #42614D 在深色侧栏上太暗）。 */
      #${SIDEBAR_ID} .vertical-tabs-more-btn[data-vt-features="1"]::before {
        background: #4a9e6e;
      }

      .vertical-tabs-more-menu-item .vertical-tabs-features-pill {
        background: rgba(74, 158, 110, 0.18);
        color: #6fbf8f;
      }

      /* Light insertion line in dark mode: --material-text fallback made the
         base 15% mix dark gray on the dark sidebar background. */
      #${SIDEBAR_ID} .vertical-tabs-item::before,
      #${SIDEBAR_ID} .vertical-tabs-item::after,
      #${SIDEBAR_ID} .vertical-tabs-drop-zone::before,
      #${SIDEBAR_ID} .vertical-tabs-items.vt-drop-preview-top-gap::before,
      #${SIDEBAR_ID} .vertical-tabs-category-gap-indicator,
      #${SIDEBAR_ID} .vertical-tabs-library-drop-indicator {
        background: rgba(230, 230, 230, 0.6);
      }
    }

    /* Reduced motion: keep only the drop-hint line, no ripple/lift/settle. */
    @media (prefers-reduced-motion: reduce) {
      #${SIDEBAR_ID} .vertical-tabs-item.vt-drop-preview-shift,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-drop-preview-shift,
      #${SIDEBAR_ID} .vertical-tabs-categories > .vt-drop-preview-shift {
        transition: none;
      }
      #${SIDEBAR_ID} .vertical-tabs-item.vt-drop-preview-shift,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-drop-preview-shift {
        transform: translateY(var(--vt-drop-shift-y, 0px));
      }
      .vt-drag-float-card {
        transition: none !important;
      }
      #${SIDEBAR_ID} .vt-drop-settle {
        animation: none;
      }
    }`;
