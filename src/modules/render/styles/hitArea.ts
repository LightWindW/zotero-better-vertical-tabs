import { SIDEBAR_ID } from "./tokens";

/**
 * Hit-Area / Visual-Surface separation ("visual breathing room, gap:0 hit area").
 *
 * Outer buttons (.vertical-tabs-item / .vertical-tabs-category-header /
 * .vertical-tabs-home-btn) have `margin: 0` and carry NO background/shadow of
 * their own: their border-box rectangles touch neighbours edge-to-edge with
 * zero dead strips between buttons. Their size is the Hit Area — and native
 * `:hover`, `.vt-sidebar-row-hover`, click and the hover card target all refer
 * to this exact same box.
 *
 * Visual colour / shadow / rounded corners live on a non-interactive absolute
 * child `.vt-row-surface` (inset 2px top/bottom, 4px left/right; full-width
 * vertically inset 2px for headers). Adjacent surfaces therefore keep a 4px
 * visual gap while every pixel of that gap belongs to one button's Hit Area or
 * the neighbour's — never to an unowned container margin.
 *
 * Appended LAST in ALL_STYLES; outer background/box-shadow are neutralised with
 * `!important` so the many legacy state selectors (hover/active/locked/dark)
 * cannot paint outer boxes that would bridge the visual gap.
 */
export const hitAreaStyles = `    /* Unscoped safety rule: keeps surface out of flex flow and invisible even
       when a row is moved outside #sidebar (floating drag card). */
    .vt-row-surface {
      position: absolute !important;
      top: 2px;
      bottom: 2px;
      left: 4px;
      right: 4px;
      margin: 0;
      padding: 0;
      border: 0;
      border-radius: 5px;
      background: transparent;
      box-shadow: none;
      pointer-events: none !important;
      z-index: 0;
    }

    /* Outer Hit Areas: fully transparent, never draw their own rectangle. */
    #${SIDEBAR_ID} .vertical-tabs-item,
    #${SIDEBAR_ID} .vertical-tabs-category-header,
    #${SIDEBAR_ID} .vertical-tabs-home-btn {
      margin: 0;
      background: transparent !important;
      box-shadow: none !important;
      background-image: none !important;
    }

    #${SIDEBAR_ID} .vertical-tabs-category {
      margin-bottom: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-items,
    #${SIDEBAR_ID} .vertical-tabs-categories,
    #${SIDEBAR_ID} .vertical-tabs-drop-zone {
      padding: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-item > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-category-header > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface {
      position: absolute !important;
      top: 2px;
      bottom: 2px;
      left: 4px;
      right: 4px;
      border-radius: 5px;
      background: transparent;
      box-shadow: none;
      transition: background 0.2s ease, box-shadow 0.2s ease;
      pointer-events: none !important;
      z-index: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-category-header > .vt-row-surface {
      left: 0;
      right: 0;
      border-radius: 4px;
    }

    /* Library buttons live in a flex column (margins never collapsed: old
       36px + 4+4px margins gave an 8px visual gap on a 44px pitch). Keep that
       exact 36px card height, 8px visual gap and 44px pitch while making the
       outer 44px boxes touch gaplessly. */
    #${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface {
      top: 4px;
      bottom: 4px;
    }

    /* Keep flex content above the z-index:0 surface; selection overlay sits
       between card fill and content (z-index:1). */
    #${SIDEBAR_ID} .vertical-tabs-item > .vertical-tabs-item-icon,
    #${SIDEBAR_ID} .vertical-tabs-item > .vertical-tabs-item-icon-fallback,
    #${SIDEBAR_ID} .vertical-tabs-item > .vertical-tabs-item-content,
    #${SIDEBAR_ID} .vertical-tabs-home-btn > .vertical-tabs-home-btn-icon,
    #${SIDEBAR_ID} .vertical-tabs-home-btn > .vertical-tabs-home-btn-title {
      position: relative;
      z-index: 2;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-selection-overlay {
      top: 2px;
      bottom: 2px;
      left: 4px;
      right: 4px;
    }

    /* Close button and green reader bar hug the visual card, not outer margins. */
    #${SIDEBAR_ID} .vertical-tabs-item .vertical-tabs-item-close {
      right: 4px;
      top: 2px;
      bottom: 2px;
      border-radius: 0 4px 4px 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-home-btn .vertical-tabs-item-close {
      right: 4px;
      top: 4px;
      bottom: 4px;
      border-radius: 0 4px 4px 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-reader-loaded-indicator {
      left: 4px;
    }

    /* Default fills */
    #${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface {
      background: #F2F2F2;
    }

    /* Hover / coordinated row hover */
    #${SIDEBAR_ID} .vertical-tabs-item:hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-item.vt-sidebar-row-hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-category-header:hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-category-header.vt-sidebar-row-hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn:hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-sidebar-row-hover:not(.active) > .vt-row-surface {
      background: var(--material-hover, rgba(0, 0, 0, 0.04));
    }

    /* Active rows */
    #${SIDEBAR_ID} .vertical-tabs-item.active > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.active > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID} .vertical-tabs-item.active:hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-item.active.vt-sidebar-row-hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.active:hover > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.active.vt-sidebar-row-hover > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
    }

    /* Folded category: active item surface yields to folded-header bar */
    #${SIDEBAR_ID} .vertical-tabs-category.collapsed .vertical-tabs-item.active > .vt-row-surface {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID} .vertical-tabs-category.collapsed.vt-category-preview .vertical-tabs-item.active > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    /* Context-menu hover lock: suppress non-locked hover on surface */
    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item:hover:not(.vt-sidebar-row-hover) > .vt-row-surface,
    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-category-header:hover:not(.vt-sidebar-row-hover) > .vt-row-surface {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn:hover:not(.vt-sidebar-row-hover):not(.active) > .vt-row-surface {
      background: #F2F2F2;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item.active:hover:not(.vt-sidebar-row-hover) > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn.active:hover:not(.vt-sidebar-row-hover) > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    /* Resize-handle hover: keep only active card fill */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item:hover > .vt-row-surface,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.vt-sidebar-row-hover > .vt-row-surface,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-category-header:hover > .vt-row-surface {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active:hover > .vt-row-surface,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active.vt-sidebar-row-hover > .vt-row-surface {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    /* Blank drag-return / source placeholder slots never paint a card fill */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-drag-return-slot > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-drag-return-slot > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-item.vt-drag-source-collapsed > .vt-row-surface,
    #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-library-source-collapsed > .vt-row-surface {
      background: transparent !important;
      box-shadow: none !important;
    }

    /* Collapsed 35px strip: surface stays full strip width as before, icon
       column position unchanged. */
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item > .vt-row-surface,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-home-btn > .vt-row-surface {
      left: 0;
      right: 0;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-selection-overlay {
      left: 0;
      right: 0;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-floating:not(.vertical-tabs-sidebar-expanded) .vertical-tabs-item-reader-loaded-indicator {
      left: 0;
    }

    @media (prefers-color-scheme: dark) {
      #${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface {
        background: #303030;
      }

      #${SIDEBAR_ID} .vertical-tabs-category-header:hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-category-header.vt-sidebar-row-hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-item:hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-item.vt-sidebar-row-hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-home-btn:hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.vt-sidebar-row-hover:not(.active) > .vt-row-surface {
        background: var(--material-hover, rgba(255, 255, 255, 0.05));
      }

      #${SIDEBAR_ID} .vertical-tabs-item.active > .vt-row-surface {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-home-btn.active > .vt-row-surface {
        background: #494949;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-category.collapsed.vt-category-preview .vertical-tabs-item.active > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-item.active:hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-item.active.vt-sidebar-row-hover > .vt-row-surface {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      }

      #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active:hover > .vt-row-surface,
      #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active.vt-sidebar-row-hover > .vt-row-surface {
        background: #626262;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
      }

      #${SIDEBAR_ID} .vertical-tabs-home-btn.active:hover > .vt-row-surface,
      #${SIDEBAR_ID} .vertical-tabs-home-btn.active.vt-sidebar-row-hover > .vt-row-surface {
        background: #494949;
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4);
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn:hover:not(.vt-sidebar-row-hover):not(.active) > .vt-row-surface {
        background: #303030;
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item.active:hover:not(.vt-sidebar-row-hover) > .vt-row-surface {
        background: #626262;
      }

      #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-home-btn.active:hover:not(.vt-sidebar-row-hover) > .vt-row-surface {
        background: #494949;
      }
    }
`;
