import { SIDEBAR_ID } from "./tokens";

/** Auto-split section 2/7 of the sidebar stylesheet. */
export const categoriesStyles = `    #${SIDEBAR_ID} .vertical-tabs-category::before {
      content: "";
      position: absolute;
      /* Center the 26px highlight bar on the 40px Hit Area header: (40-26)/2.
         Centering targets the header, not the collapsed items wrapper. */
      top: 7px;
      left: 0;
      width: 100%;
      height: 26px;
      border-radius: 4px;
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
      opacity: 0;
      transition: opacity 0.2s ease;
      pointer-events: none;
      z-index: 1;
    }

    #${SIDEBAR_ID} .vertical-tabs-category.has-active-reader-folded::before {
      opacity: 1;
    }

    /* Drag preview expands a collapsed category: the folded-header highlight
       bar fades out (the highlight moves back to the active row). When the
       preview ends and the category folds again, the bar fades back in. */
    #${SIDEBAR_ID} .vertical-tabs-category.has-active-reader-folded.vt-category-preview::before {
      opacity: 0;
    }

    /* Category deletion exit: while this class is present the wrapper
       collapses its inline height/opacity/margin (fade-out + slide-up of the
       content below) before the data commit removes it. Same specificity
       trick as the entrance class. pointer-events are blocked so a vanishing
       category stays inert. */
    #${SIDEBAR_ID} .vertical-tabs-category.vt-category-exit {
      overflow: hidden;
      pointer-events: none;
      transition:
        height 0.3s ease,
        opacity 0.3s ease,
        margin-bottom 0.3s ease;
    }

    /* Quick-create entrance: while this class is present the wrapper animates
       its inline height/opacity (slide-down + fade-in). Higher specificity
       than the base .vertical-tabs-category transition rule, so it wins for
       the duration of the animation; removed when the animation completes. */
    #${SIDEBAR_ID} .vertical-tabs-category.vt-new-category-entrance {
      overflow: hidden;
      transition: height 0.3s ease, opacity 0.3s ease;
    }

    /* 折叠 / 拖拽预览 / 高度动画三个状态都需要把基础规则里的
       grid-template-rows 0s ease 从 transition 列表里去掉（否则高度动画被
       瞬时覆盖）。三条规则原本逐字重复，合并为一条选择器列表。 */
    #${SIDEBAR_ID} .vertical-tabs-category.collapsed,
    #${SIDEBAR_ID} .vertical-tabs-category.vt-category-preview,
    #${SIDEBAR_ID} .vertical-tabs-category.vt-height-animating {
      transition: background 0.3s ease, transform 0.25s var(--vt-drag-spring);
    }

    /* Floating dashed drop-target frame: an absolutely positioned ::after
       overlay on its own layer. It is out-of-flow (position: absolute) with
       pointer-events: none, so showing/fading it never changes the category
       box's height, grid tracks or scroll geometry — it simply draws on top.
       Opacity is used for both fade-in and the post-drop fade-out so the
       dashed geometry never shifts. */
    #${SIDEBAR_ID} .vertical-tabs-category::after,
    #${SIDEBAR_ID} .vertical-tabs-drop-zone::after {
      content: "";
      position: absolute;
      inset: 0;
      box-sizing: border-box;
      border: 1px dashed var(--vt-drop-outline-color, #999);
      border-radius: 4px;
      opacity: 0;
      pointer-events: none;
      z-index: 30;
      transition: var(--vt-drop-outline-transition, opacity 0.2s ease);
    }

    #${SIDEBAR_ID} .vertical-tabs-category.drag-over::after,
    #${SIDEBAR_ID} .vertical-tabs-drop-zone.drag-over::after {
      opacity: 1;
    }

    /* Category reorder gap preview: every container child at and below the
       gap slides down one header height (categories, separators and the
       uncategorized drop-zone alike, so nothing stays behind to overlap).
       Those elements' base rules carry the same transform transition for
       the return direction. */
    #${SIDEBAR_ID} .vertical-tabs-categories > .vt-drop-preview-shift {
      transform: translateY(var(--vt-drop-shift-y, 0px));
      transition: transform 0.25s var(--vt-drag-spring) var(--vt-ripple-delay, 0ms);
      will-change: transform;
    }

    /* Expanded category drag start: rows below the source glide up in lockstep
       with the folding items skirt over 480ms ease-out instead of jumping or
       using the spring curve. --vt-source-fold-extra is inherited from the
       container; placed after .vt-drop-preview-shift (equal specificity) so it
       also governs gap-shift updates on below-source rows while active. */
    #${SIDEBAR_ID} .vertical-tabs-categories > .vt-source-fold-glide {
      transform: translateY(calc(var(--vt-drop-shift-y, 0px) + var(--vt-source-fold-extra, 0px)));
      transition: transform 0.48s cubic-bezier(0.33, 1, 0.68, 1);
      will-change: transform;
    }

    /* Faint, thin insertion line (~15% of the text color), growing from its
       middle and gliding to each new gap. Absolute in the scroll container,
       so it scrolls with the content. */
    #${SIDEBAR_ID} .vertical-tabs-category-gap-indicator {
      position: absolute;
      left: 8px;
      right: 8px;
      top: var(--vt-drop-indicator-top, 0px);
      height: 1px;
      background: rgba(120, 120, 120, 0.18);
      background: color-mix(in srgb, var(--material-text, #222) 15%, transparent);
      opacity: 0;
      transform: translateY(-50%) scaleX(var(--vt-indicator-scale, 0));
      transform-origin: 50% 50%;
      transition:
        top 0.18s var(--vt-drag-spring),
        opacity 0.14s ease,
        transform 0.16s cubic-bezier(0.2, 0.8, 0.2, 1);
      pointer-events: none;
      z-index: 10;
    }

    /* Source wrapper of a category reorder drag: pinned to a zero-height,
       zero-margin invisible slot in its original DOM position for the whole
       drag, so transform-based gap previews and fresh-DOM natural positions
       share identical geometry (no slow height collapse during drag). */
    #${SIDEBAR_ID} .vertical-tabs-category.vt-catdrag-source {
      height: 0 !important;
      min-height: 0 !important;
      margin-top: 0 !important;
      margin-bottom: 0 !important;
      overflow: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: none !important;
    }

    #${SIDEBAR_ID} .vertical-tabs-chevron {
      width: 14px;
      height: 14px;
      /* Never let the flex row squeeze the chevron box. In the 35px collapsed
         sidebar a shrinking box would shift the arrow left of the item-icon
         column center (17px) — the old text "<" suffered from exactly this. */
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #6C6C6C;
      transition: transform 0.15s ease-out;
      /* The inline SVG is a right-pointing ">": expanded shows it rotated
         down, collapsed shows it unrotated (right). */
      transform: rotate(90deg);
      transform-origin: 50% 50%;
    }

    #${SIDEBAR_ID} .vertical-tabs-chevron svg {
      display: block;
    }

    #${SIDEBAR_ID} .vertical-tabs-category.collapsed .vertical-tabs-chevron {
      transform: rotate(0deg);
    }

    /* Drag preview expands even a collapsed category: point the chevron down
       while the preview class is present. Equal specificity with the
       .collapsed rule above, so this must come after it. The transform
       transition on .vertical-tabs-chevron animates the rotation both ways. */
    #${SIDEBAR_ID} .vertical-tabs-category.vt-category-preview .vertical-tabs-chevron {
      transform: rotate(90deg);
    }

    #${SIDEBAR_ID} .vertical-tabs-category-name {
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-weight: 500;
    }

    #${SIDEBAR_ID} .vertical-tabs-count {
      font-size: 11px;
      color: var(--material-text-muted, #666);
      background: var(--material-chip, rgba(0, 0, 0, 0.06));
      padding: 1px 6px;
      border-radius: 10px;
    }

    #${SIDEBAR_ID} .vertical-tabs-items {
      /* No container padding band between header and first row / last row and
         next header — Hit Areas touch with gap:0. */
      padding: 0;
      box-sizing: border-box;
      overflow: hidden;
      opacity: 1;
      transition: height 0.45s ease-out, opacity 0.15s ease-out;
      position: relative;
    }

    #${SIDEBAR_ID} .vertical-tabs-category.collapsed .vertical-tabs-items {
      height: 0;
      padding: 0;
      opacity: 0;
      /* overflow:hidden clips the rows visually, but does not reliably stop
         them from becoming the event target while another header overlaps
         their old layout rectangle. */
      pointer-events: none;
      transition: opacity 0.15s ease-out;
    }

    /* Must come AFTER the .collapsed rule: both selectors have equal
       specificity, so the later one wins while a category is both collapsed
       and animating. The transition shorthand must repeat the full list —
       writing only "opacity 0s" here would replace the whole list and kill
       the height transition from the base rule. */
    #${SIDEBAR_ID} .vertical-tabs-category.vt-height-animating .vertical-tabs-items {
      opacity: 1;
      pointer-events: auto;
      transition:
        height 0.3s ease-out,
        padding-top 0.3s ease-out,
        padding-bottom 0.3s ease-out,
        opacity 0s;
    }

    #${SIDEBAR_ID} .vertical-tabs-category.vt-category-preview .vertical-tabs-items {
      opacity: 1;
      pointer-events: auto;
      transition: height 0.3s ease-out, opacity 0.15s ease-out;
    }

    #${SIDEBAR_ID} .vertical-tabs-item {
      display: flex;
      flex-direction: row;
      align-items: center;
      /* Outer box is the Hit Area (margin:0, seamless with neighbours). It is
         4px taller than the visual card so .vt-row-surface (2px top/bottom
         inset) keeps the exact preferred visual card height and 4px visual
         gap; horizontal padding (13+4=17px icon left, 16px right inset)
         keeps icon position unchanged. */
      min-height: calc(var(--vt-item-min-height, 36px) + 4px);
      margin: 0;
      padding: 4px 16px 4px 13px;
      cursor: default;
      gap: 8px;
      position: relative;
      border-radius: 5px;
      box-sizing: border-box;
      /* background/box-shadow must transition too: tab selection moves the
         .active class via a targeted update (no re-render), and without a
         transition the white highlight snaps on/off — a visible white flash.
         Freshly rendered rows start with their final class, so renders never
         trigger this transition. */
      transition: padding 0.2s ease-out, gap 0.2s ease-out, margin 0.2s ease-out, transform 0.25s var(--vt-drag-spring), background 0.2s ease, box-shadow 0.2s ease;
    }

    #${SIDEBAR_ID} .vertical-tabs-item:hover,
    #${SIDEBAR_ID} .vertical-tabs-item.vt-sidebar-row-hover {
      background: var(--material-hover, rgba(0, 0, 0, 0.04));
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item:hover,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.vt-sidebar-row-hover {
      background: transparent;
      box-shadow: none;
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active:hover,
    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-item.active.vt-sidebar-row-hover {
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
    }

    #${SIDEBAR_ID}.vertical-tabs-sidebar-resize-handle-hover .vertical-tabs-category-header:hover {
      background: transparent;
    }

    #${SIDEBAR_ID}.vt-sidebar-row-band-hover {
      cursor: default;
    }

    /* Category headers get the same hover block in light mode (the dark
       @media block already groups them with items/home button). */
    #${SIDEBAR_ID} .vertical-tabs-category-header:hover {
      background: var(--material-hover, rgba(0, 0, 0, 0.04));
    }

    /* Tab exit animation: the class only carries the transition (height,
       opacity, vertical padding); geometry is driven inline by tabExit.ts
       (content-box + min-height would otherwise block height: 0). The fade
       finishes first (0.2s); the collapse keeps easing out to 0.3s so the
       slide-up of the rows below stays visible. */
    #${SIDEBAR_ID} .vertical-tabs-item.vt-tab-exit {
      overflow: hidden;
      pointer-events: none;
      transition:
        height 0.3s ease-out,
        opacity 0.2s ease-out,
        padding-top 0.3s ease-out,
        padding-bottom 0.3s ease-out,
        margin-top 0.3s ease-out,
        margin-bottom 0.3s ease-out;
    }

    /* Multi-select overlay: a real child element (the row's ::before/::after
       are taken by the drop indicator bars). Always present so selecting /
       deselecting fades opacity over 0.2s; the class only flips opacity.
       Deliberately deeper than the hover block so selection reads clearly. */
    #${SIDEBAR_ID} .vertical-tabs-item-selection-overlay {
      position: absolute;
      inset: 0;
      background: rgba(0, 0, 0, 0.08);
      border-radius: 5px;
      opacity: 0;
      transition: opacity 0.2s ease;
      pointer-events: none;
      z-index: 1;
    }
`;
