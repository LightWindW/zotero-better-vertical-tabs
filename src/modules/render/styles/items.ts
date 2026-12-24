import { SIDEBAR_ID } from "./tokens";

/** Auto-split section 3/7 of the sidebar stylesheet. */
export const itemsStyles = `    #${SIDEBAR_ID} .vertical-tabs-item.vt-selected .vertical-tabs-item-selection-overlay {
      opacity: 1;
    }

    /* Multi-drag 源行折叠 / multi-drop 级联展开共用同一套过渡。Inline styles
       carry the animated values (height / padding / min-height are all
       driven inline — min-height and padding must be zeroed inline or the
       collapse stalls at 36px / leaves an 8px sliver); these classes provide
       clipping + the transition list. */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-multi-source-collapse,
    #${SIDEBAR_ID} .vertical-tabs-item.vt-multi-release {
      overflow: hidden;
      transition:
        height 0.25s ease,
        opacity 0.25s ease,
        padding-top 0.25s ease,
        padding-bottom 0.25s ease,
        margin-top 0.25s ease,
        margin-bottom 0.25s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.active {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
      border-radius: 5px;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.active:hover,
    #${SIDEBAR_ID} .vertical-tabs-item.active.vt-sidebar-row-hover {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item:hover:not(.vt-sidebar-row-hover) {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item.active:hover:not(.vt-sidebar-row-hover) {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID}.vt-hover-locked .vertical-tabs-item:hover:not(.vt-sidebar-row-hover) .vertical-tabs-item-close {
      opacity: 0;
    }

    /* While a category is collapsed, the active row's highlight stays
       transparent — the folded-header highlight bar takes over.
       - Collapse start: .collapsed is added, the highlight fades out over
         0.2s in cross-fade with the header bar fading in.
       - Collapse finish: the highlight does NOT snap back (an earlier
         version scoped this to .vt-height-animating, which ends exactly at
         finish; the background then reappeared during the items' 150ms
         opacity fade, visible through the ~4px padding residue, before
         fading out again).
       - Expand start: .collapsed is removed, the highlight returns with the
         row. Placed after .active:hover so equal specificity wins. */
    #${SIDEBAR_ID} .vertical-tabs-category.collapsed .vertical-tabs-item.active {
      background: transparent;
      box-shadow: none;
      transition: background 0.2s ease, box-shadow 0.2s ease;
    }

    /* Drag preview expands a collapsed category: hand the highlight back to
       the active row (fades in over 0.2s). When the preview ends and the
       category folds again, the .collapsed rule above takes over and the
       highlight fades back out. One specificity level above that rule, so
       source order does not matter. */
    #${SIDEBAR_ID} .vertical-tabs-category.collapsed.vt-category-preview .vertical-tabs-item.active {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
      transition: background 0.2s ease, box-shadow 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.reader-loaded {
      position: relative;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-reader-loaded-indicator {
      position: absolute;
      left: 0px;
      top: 10%;
      width: 1.8px;
      height: 80%;
      border-radius: 0.5px 0.5px 0.5px 0.5px;
      background: #2e8b52;
      opacity: 0;
      transition: opacity 0.2s ease;
      pointer-events: none;
      z-index: 20;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.reader-loaded .vertical-tabs-item-reader-loaded-indicator {
      opacity: 1;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.dragging {
      opacity: 0.5;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.vt-drag-source-collapsed {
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

    #${SIDEBAR_ID} .vertical-tabs-item.vt-drop-preview-shift {
      transform: translateY(var(--vt-drop-shift-y, 0px));
      will-change: transform;
    }

    /* Drag reorder insertion indicators
       Pseudo-elements are always present so we can fade opacity in/out.
       Position is set immediately (no transition) to avoid the bar sliding
       from the item edge to the gap center. */
    #${SIDEBAR_ID} .vertical-tabs-item::before,
    #${SIDEBAR_ID} .vertical-tabs-item::after {
      content: "";
      position: absolute;
      left: 8px;
      right: 8px;
      height: 2px;
      background: #42614D;
      border-radius: 1px;
      z-index: 10;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.15s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-item::before {
      top: var(--vt-drop-indicator-offset, 0);
    }

    #${SIDEBAR_ID} .vertical-tabs-item::after {
      bottom: var(--vt-drop-indicator-offset, 0);
    }

    #${SIDEBAR_ID} .vertical-tabs-item.drop-before::before,
    #${SIDEBAR_ID} .vertical-tabs-item.drop-after::after {
      opacity: 1;
    }

    /* Close button: appears on hover, gradient right edge */
    #${SIDEBAR_ID} .vertical-tabs-item-close {
      position: absolute;
      right: 0;
      top: 0;
      bottom: 0;
      width: 32px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      color: #6C6C6C;
      opacity: 0;
      cursor: pointer;
      background: linear-gradient(to right, transparent, var(--vt-close-bg, #F2F2F2) 60%);
      border-radius: 0 5px 5px 0;
      overflow: hidden;
      transition: opacity 0.15s ease;
      z-index: 5;
    }

    #${SIDEBAR_ID} .vertical-tabs-item.active .vertical-tabs-item-close {
      background: linear-gradient(to left, #fff 40%, transparent);
    }

    #${SIDEBAR_ID} .vertical-tabs-item-close::before {
      content: "";
      position: absolute;
      inset: 0;
      background: linear-gradient(to left, var(--material-hover, rgba(0, 0, 0, 0.04)), transparent);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-item:hover .vertical-tabs-item-close {
      opacity: 1;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item-close,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item:hover .vertical-tabs-item-close,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-home-btn:hover .vertical-tabs-item-close {
      opacity: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-item:hover .vertical-tabs-item-close::before {
      opacity: 1;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-close:hover {
      color: #333;
    }

    /* Tab type icon (uses Zotero's built-in item type icons) */
    #${SIDEBAR_ID} .vertical-tabs-item-icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      object-fit: contain;
      transition: margin 0.2s ease-out;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-icon-fallback {
      transition: margin 0.2s ease-out;
    }

    /* Content block (right of icon) */
    #${SIDEBAR_ID} .vertical-tabs-item-content {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 13px;
      line-height: 1.3;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-meta {
      display: flex;
      gap: 4px;
      font-size: 11px;
      color: var(--material-text-muted, #666);
      white-space: nowrap;
      overflow: hidden;
    }

    /* User-configurable subtitle fields (verticalTabs.subtitleFields).
       Non-last fields keep their natural width; only the last rendered field
       (also .vertical-tabs-item-pub) shrinks and ellipsizes, so the line
       never wraps however many fields are configured. */
    #${SIDEBAR_ID} .vertical-tabs-item-meta-field {
      flex: 0 0 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-time {
      flex-shrink: 0;
    }

    #${SIDEBAR_ID} .vertical-tabs-item-dot {
      flex-shrink: 0;
    }
`;
