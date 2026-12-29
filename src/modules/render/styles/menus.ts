import { SIDEBAR_ID } from "./tokens";

/** Auto-split section 6/7 of the sidebar stylesheet. */
export const menusStyles = `    /* Shared dialog enter/leave animations: the import, help and
       new-features dialogs all use the same timing and curve. */
    @keyframes vt-dialog-appear {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }

    @keyframes vt-dialog-overlay-leave {
      from { opacity: 1; }
      to { opacity: 0; }
    }

    @keyframes vt-dialog-content-leave {
      from { opacity: 1; transform: scale(1); }
      to { opacity: 0; transform: scale(0.96); }
    }

    /* Import category dialog */
    #vt-import-dialog-overlay {
      font-family: message-box;
    }

    .vt-import-dialog {
      animation: vt-dialog-appear 0.15s ease-out;
    }

    #vt-import-dialog-overlay.vt-import-dialog-leaving {
      animation: vt-dialog-overlay-leave 0.15s ease-out forwards;
    }

    #vt-import-dialog-overlay.vt-import-dialog-leaving .vt-import-dialog {
      animation: vt-dialog-content-leave 0.15s ease-out forwards;
    }

    .vt-action-btn {
      -moz-appearance: none;
      appearance: none;
      background: transparent;
      border: 0;
      outline: 0;
      box-shadow: none;
      cursor: default;
      padding: 4px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.15s ease-out;
    }

    /* All VT popup menus (More, sync, item context, category context) keep the
       default arrow cursor on their action rows and child icons. */
    .vertical-tabs-more-menu,
    .vertical-tabs-more-menu *,
    #vertical-tabs-item-menu,
    #vertical-tabs-item-menu *,
    #vertical-tabs-context-menu,
    #vertical-tabs-context-menu *,
    #vt-reader-cat-menu,
    #vt-reader-cat-menu * {
      cursor: default !important;
    }

    .vt-action-btn::-moz-focus-inner {
      border: 0;
      padding: 0;
    }

    .vt-action-btn:hover {
      background: var(--material-button-hover, rgba(0, 0, 0, 0.06));
    }

    .vt-action-btn > span {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
    }

    @media (prefers-color-scheme: dark) {
      .vt-action-btn:hover {
        background: var(--material-button-hover, rgba(255, 255, 255, 0.08));
      }
    }

    .vt-saved-category-row {
      transition: max-height 0.25s ease-out, opacity 0.25s ease-out, padding 0.25s ease-out;
      overflow: hidden;
    }

    .vt-saved-category-row-removing {
      max-height: 0 !important;
      opacity: 0 !important;
      padding-top: 0 !important;
      padding-bottom: 0 !important;
    }

    /* Help dialog */
    #vt-help-dialog-overlay {
      font-family: message-box;
    }

    .vt-help-dialog {
      animation: vt-dialog-appear 0.15s ease-out;
    }

    #vt-help-dialog-overlay.vt-help-dialog-leaving {
      animation: vt-dialog-overlay-leave 0.15s ease-out forwards;
    }

    #vt-help-dialog-overlay.vt-help-dialog-leaving .vt-help-dialog {
      animation: vt-dialog-content-leave 0.15s ease-out forwards;
    }

    /* New-features dialog（与 help 弹窗同一套动画节奏） */
    #vt-features-dialog-overlay {
      font-family: message-box;
    }

    .vt-features-dialog {
      animation: vt-dialog-appear 0.15s ease-out;
    }

    #vt-features-dialog-overlay.vt-features-dialog-leaving {
      animation: vt-dialog-overlay-leave 0.15s ease-out forwards;
    }

    #vt-features-dialog-overlay.vt-features-dialog-leaving .vt-features-dialog {
      animation: vt-dialog-content-leave 0.15s ease-out forwards;
    }

    .vt-import-dialog-list::-webkit-scrollbar {
      width: 6px;
    }

    .vt-import-dialog-list::-webkit-scrollbar-thumb {
      background: rgba(128, 128, 128, 0.4);
      border-radius: 3px;
    }

    @media (prefers-color-scheme: dark) {
      #${SIDEBAR_ID} .vertical-tabs-chevron {
        color: #A2A2A2;
      }

      #${SIDEBAR_ID} .vertical-tabs-more-btn,
      #${SIDEBAR_ID} .vertical-tabs-pin-btn {
        color: #A2A2A2;
      }

      #${SIDEBAR_ID} {
        background: var(--material-sidepane, #2a2a2a);
        border-right-color: #555;
        color: var(--material-text, #eee);
      }

      #${SIDEBAR_ID} .vertical-tabs-resize-handle:hover,
      #${SIDEBAR_ID} .vertical-tabs-resize-handle.active {
        background: transparent;
      }

      #${SIDEBAR_ID} .vertical-tabs-search {
        background: var(--material-background, #2a2a2a);
        color: var(--material-text, #eee);
      }

      #${SIDEBAR_ID} .vertical-tabs-search:focus {
        border-color: #6C6C6C;
      }

      #${SIDEBAR_ID} .vertical-tabs-pin-btn:hover {
        background: var(--material-button-hover, rgba(255, 255, 255, 0.08));
      }

      #${SIDEBAR_ID} .vertical-tabs-home-btn {
        background: #303030;
      }

      #${SIDEBAR_ID} .vertical-tabs-category-header:hover,
      #${SIDEBAR_ID} .vertical-tabs-category-header.vt-sidebar-row-hover,
      #${SIDEBAR_ID} .vertical-tabs-item:hover,
      #${SIDEBAR_ID} .vertical-tabs-item.vt-sidebar-row-hover,
      #${SIDEBAR_ID} .vertical-tabs-home-btn:hover,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-sidebar-row-hover:not(.active) {
        background: var(--material-hover, rgba(255, 255, 255, 0.05));
      }

      #${SIDEBAR_ID} .vertical-tabs-item-selection-overlay {
        background: rgba(255, 255, 255, 0.12);
      }

      #${SIDEBAR_ID} .vertical-tabs-item.active {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-home-btn.active {
        background: #494949;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-category.collapsed.vt-category-preview .vertical-tabs-item.active {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-item.active:hover,
      #${SIDEBAR_ID} .vertical-tabs-item.active.vt-sidebar-row-hover {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      }

      #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active:hover,
      #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active.vt-sidebar-row-hover {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item.active:hover:not(.vt-sidebar-row-hover) {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-home-btn.active:hover,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.active.vt-sidebar-row-hover {
        background: #494949;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn:hover:not(.vt-sidebar-row-hover) {
        background: #303030;
        box-shadow: none;
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn.active:hover:not(.vt-sidebar-row-hover) {
        background: #494949;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-category-header:hover:not(.vt-sidebar-row-hover) {
        background: transparent;
      }
`;
