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
      opacity: 1;
    }

    /* Custom floating drag card (floatDragCard.ts): the ORIGINAL tab row (or
       category header) appended to document.documentElement, replacing the
       native semi-transparent drag image. Position/transform are set inline. */
    .vt-drag-float-card {
      position: fixed;
      left: 0;
      top: 0;
      margin: 0;
      box-sizing: border-box;
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 8px;
      /* Item rows now keep content at 13px inside their margin:0 Hit Area box;
         matching it keeps the icon stationary when the row lifts into a card. */
      padding: 4px 16px 4px 13px;
      border-radius: 7px;
      overflow: hidden;
      pointer-events: none;
      user-select: none;
      cursor: grab;
      z-index: 2147483646;
      font-family: inherit;
      font-size: 13px;
      line-height: 1.3;
      color: var(--material-text, #222);
      /* Plain (non-highlighted) source tabs set --vt-float-card-bg inline
         (#F2F2F2 light / #303030 dark); category headers set it to their own
         background color. Highlighted (.active) tabs leave it unset and use
         default --material-background here (#626262 in dark below). CSS
         variable (not inline background-color) so removing inline
         background-color at surface-alpha >= 1 still keeps the color. */
      background-color: var(--vt-float-card-bg, var(--material-background, #fff));
      /* Legacy shadow is the default (pref applyLayeredShadow off); the
         four-layer progressive stack in shadowTokens.ts only overrides it
         when :root carries .vt-layered-shadow. Keep overflow:hidden here so
         children stay clipped during cross-window width morphs. */
      box-shadow: 0 14px 32px rgba(0, 0, 0, 0.24), 0 2px 8px rgba(0, 0, 0, 0.12);
      outline: 1px solid rgba(0, 0, 0, 0.08);
      /* Position is rAF-driven; entrance/exit ease-out fades animate ONLY the
         card surface (background/shadow/outline alpha) inline, never card or
         inner text opacity; never CSS transition. */
      transition: none;
      transform-origin: 0 0;
      will-change: transform;
      --vt-drag-spring: linear(0, 0.008, 0.03, 0.075, 0.14, 0.22, 0.35, 0.55, 0.72, 0.86, 0.94, 0.985, 1.008, 1.012, 1.006, 1.001, 1);
      --vt-drag-pop: cubic-bezier(0.34, 1.4, 0.64, 1);
    }

    .vt-drag-float-card .vertical-tabs-item-close,
    .vt-drag-float-card .vertical-tabs-item-selection-overlay,
    .vt-drag-float-card .vertical-tabs-resize-handle {
      display: none !important;
    }

    /* The float card lives outside #SIDEBAR_ID: keep the absolute indicator
       out of flex flow or it would insert an extra 8px flex gap between icon
       and content (narrowing the title by ~1 character). */
    .vt-drag-float-card .vertical-tabs-item-reader-loaded-indicator {
      position: absolute;
      left: 0px;
      top: 10%;
      width: 1.8px;
      height: 80%;
      border-radius: 0.5px;
      background: #2e8b52;
      opacity: 0;
      z-index: 20;
      pointer-events: none;
      transition: none;
    }

    /* Float card lives outside #SIDEBAR_ID: carry the reader-loaded green bar
       visibility rule onto the card itself so it never disappears mid-drag. */
    .vt-drag-float-card.reader-loaded .vertical-tabs-item-reader-loaded-indicator {
      opacity: 1;
    }

    .vt-drag-float-card .vertical-tabs-item-icon {
      width: 16px;
      height: 16px;
      flex-shrink: 0;
      object-fit: contain;
    }

    .vt-drag-float-card .vertical-tabs-home-btn-icon {
      width: 16px;
      height: 16px;
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .vt-drag-float-card .vertical-tabs-item-content {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .vt-drag-float-card .vertical-tabs-item-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 13px;
      line-height: 1.3;
    }

    .vt-drag-float-card .vertical-tabs-home-btn-title {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .vt-drag-float-card .vertical-tabs-item-extra {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 11px;
      color: var(--material-text-muted, #666);
    }

    .vt-drag-float-card .vertical-tabs-extra-separator {
      border-bottom: 0.5px solid #DBDBDB;
    }

    .vt-drag-float-card .vertical-tabs-item-meta {
      display: flex;
      gap: 4px;
      font-size: 11px;
      color: var(--material-text-muted, #666);
      white-space: nowrap;
      overflow: hidden;
    }

    .vt-drag-float-card .vertical-tabs-item-meta-field {
      flex: 0 0 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .vt-drag-float-card .vertical-tabs-item-pub {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .vt-drag-float-card .vertical-tabs-item-time,
    .vt-drag-float-card .vertical-tabs-item-dot {
      flex-shrink: 0;
    }

    /* Floating category header card: keep the header's own chevron / name /
       count chip layout intact outside #SIDEBAR_ID. Background color itself is
       set inline from the category's own color. */
    .vt-drag-float-category {
      padding: 4px 12px 4px 10px;
      gap: 6px;
    }

    .vt-drag-float-category .vertical-tabs-chevron {
      width: 14px;
      height: 14px;
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #6C6C6C;
      transition: none;
    }

    .vt-drag-float-category .vertical-tabs-chevron svg {
      display: block;
    }

    .vt-drag-float-category .vertical-tabs-category-name {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-weight: 500;
    }

    .vt-drag-float-category .vertical-tabs-count {
      font-size: 11px;
      color: var(--material-text-muted, #666);
      background: rgba(0, 0, 0, 0.06);
      padding: 1px 6px;
      border-radius: 10px;
    }

    .vt-drag-float-category .vt-save-success-overlay {
      display: none !important;
    }

    /* Collapsed floating strip drag card: the source strip row/header only
       shows a single icon (tabs/library rows) or the left chevron (category
       headers). Mirror that in the following card — just icon/chevron on the
       rounded background, with text, count chip and reader bar hidden. */
    .vt-drag-float-card.vt-float-strip-card {
      justify-content: flex-start;
      gap: 0 !important;
    }

    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-item-content,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-home-btn-title,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-item-close,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-category-name,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-count,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-item-reader-loaded-indicator {
      display: none !important;
    }

    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-item-icon,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-item-icon-fallback,
    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-home-btn-icon {
      opacity: 1 !important;
      margin-left: 9px !important;
      margin-right: 9px !important;
    }

    .vt-drag-float-card.vt-float-strip-card .vertical-tabs-chevron {
      opacity: 1 !important;
    }

    @media (prefers-color-scheme: dark) {
      .vt-drag-float-card {
        background-color: var(--vt-float-card-bg, #626262);
        outline-color: rgba(255, 255, 255, 0.1);
      }
      .vt-drag-float-card .vertical-tabs-item-reader-loaded-indicator {
        background: #4a9e6e;
      }
      .vt-drag-float-category .vertical-tabs-count {
        background: rgba(255, 255, 255, 0.12);
        color: #B8B8B8;
      }
      .vt-drag-float-card .vertical-tabs-extra-separator {
        border-bottom-color: #555;
      }
      .vt-drag-float-card .vertical-tabs-item-extra,
      .vt-drag-float-card .vertical-tabs-item-meta {
        color: var(--material-text-muted, #aaa);
      }
    }

    #${SIDEBAR_ID}.vt-dragging,
    #${SIDEBAR_ID}.vt-dragging *,
    :root.vt-drag-cursor,
    :root.vt-drag-cursor * {
      cursor: grab !important;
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

    /* Cancel / invalid-drop return spacer: height is driven inline so it grows
       smoothly back to the original row's height before handoff. */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-drag-return-slot {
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

    /* Gap shift: ONLY rows below the gap shift, by exactly the baseline
       placeholder height. Ripple is expressed as a start-delay cadence only,
       never an extra Y offset, so the blank's size stays exact. */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-drop-preview-shift {
      transform: translateY(var(--vt-drop-shift-y, 0px));
      transition:
        transform 0.25s var(--vt-drag-spring) var(--vt-ripple-delay, 0ms),
        background 0.2s ease,
        box-shadow 0.2s ease,
        padding 0.2s ease-out,
        gap 0.2s ease-out,
        margin 0.2s ease-out;
      will-change: transform;
    }

    /* Preview gap collapse (leaving this category for another slot): slide
       rows back with plain ease-out and NO ripple delay / spring overshoot,
       synchronized with the container's inline 0.25s ease-out height release. */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-preview-unshift-ease {
      transform: translateY(0px);
      transition:
        transform 0.25s ease-out,
        background 0.2s ease,
        box-shadow 0.2s ease;
      transition-delay: 0ms;
      will-change: transform;
    }

    /* Drop settle: the placed tab springs into its new slot after the
       drop-triggered re-render. */
    #${SIDEBAR_ID} .vt-drop-settle {
      animation: vt-drop-settle 0.25s var(--vt-drag-spring) both;
    }

    @keyframes vt-drop-settle {
      from {
        transform: translateY(-6px) scale(0.96);
      }
      to {
        transform: translateY(0) scale(1);
      }
    }

    /* Drag reorder insertion indicators
       Original positioning: pseudo-elements on the non-shifting row above
       the gap (or container for top gap). Position updates immediately
       (no top transition); only opacity fades and scaleX grows from middle. */
    #${SIDEBAR_ID} .vertical-tabs-item::before,
    #${SIDEBAR_ID} .vertical-tabs-item::after {
      content: "";
      position: absolute;
      left: 8px;
      right: 8px;
      height: 1px;
      background: rgba(120, 120, 120, 0.18);
      background: color-mix(in srgb, var(--material-text, #222) 15%, transparent);
      border-radius: 0.5px;
      z-index: 10;
      pointer-events: none;
      opacity: 0;
      transform: scaleX(0);
      transform-origin: 50% 50%;
      transition:
        opacity 0.15s ease,
        transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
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
      transform: scaleX(1);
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
