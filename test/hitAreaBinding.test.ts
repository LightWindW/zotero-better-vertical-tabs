import { assert } from "chai";
import { getStyles, injectStyles } from "../src/modules/render/styles";
import { SIDEBAR_ID, STYLE_ID } from "../src/modules/render/styles/tokens";

/**
 * Visual breathing room + gap:0 Hit Area contract:
 * - Outer buttons carry margin:0 / background:transparent and their container
 *   wrappers carry padding:0, so adjacent Hit Area rects share an exact edge.
 * - Visual fills live on an inset `.vt-row-surface` child that is absolutely
 *   positioned (out of flex flow) and pointer-events:none (never the target).
 * - injectStyles refreshes an existing stylesheet node so hot reload never
 *   leaves the previous CSS text behind.
 */

const cleanCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** First flat rule (skipping @media/@keyframes preludes) containing all parts. */
function findRuleBody(css: string, parts: string[]): string | null {
  for (const m of cleanCss(css).matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const selector = m[1].replace(/\s+/g, " ").trim();
    if (parts.every((part) => selector.includes(part))) return m[2];
  }
  return null;
}

/** Rule whose normalised selector equals `selector` verbatim. */
function findExactRuleBody(css: string, selector: string): string | null {
  for (const m of cleanCss(css).matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    if (m[1].replace(/\s+/g, " ").trim() === selector) return m[2];
  }
  return null;
}

describe("sidebar Hit Area / visual surface separation", function () {
  let css = "";

  before(function () {
    css = getStyles();
  });

  it("appends hitAreaStyles last so outer-box neutralisation wins over legacy fills", function () {
    assert.isAbove(css.lastIndexOf(".vt-row-surface"), 0);
    const outerRule = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-item, #${SIDEBAR_ID} .vertical-tabs-category-header, #${SIDEBAR_ID} .vertical-tabs-home-btn`,
    );
    assert.isNotNull(outerRule);
    assert.match(outerRule!, /margin:\s*0\s*;/);
    assert.match(outerRule!, /background:\s*transparent\s*!important\s*;/);
    assert.match(outerRule!, /box-shadow:\s*none\s*!important\s*;/);
    assert.match(outerRule!, /background-image:\s*none\s*!important\s*;/);
    assert.isAbove(
      css.indexOf(outerRule!),
      css.lastIndexOf(
        `#${SIDEBAR_ID} .vertical-tabs-item.vt-sidebar-row-hover {`,
      ),
    );
  });

  it("keeps all row containers free of margin/padding dead strips", function () {
    const containersRule = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-items, #${SIDEBAR_ID} .vertical-tabs-categories, #${SIDEBAR_ID} .vertical-tabs-drop-zone`,
    );
    assert.isNotNull(containersRule);
    assert.match(containersRule!, /padding:\s*0\s*;/);

    const categoryRule = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-category`,
    );
    assert.isNotNull(categoryRule);
    assert.match(categoryRule!, /margin-bottom:\s*0\s*;/);
  });

  it("preserves visual card heights inside the gapless outer boxes", function () {
    const baseItem = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-item`,
    );
    assert.isNotNull(baseItem);
    assert.match(
      baseItem!,
      /min-height:\s*calc\(var\(--vt-item-min-height,\s*36px\)\s*\+\s*4px\)\s*;/,
    );
    assert.match(baseItem!, /margin:\s*0\s*;/);
    assert.match(baseItem!, /padding:\s*4px 16px 4px 13px\s*;/);

    const headerRule = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-category-header`,
    );
    assert.isNotNull(headerRule);
    assert.match(headerRule!, /height:\s*40px\s*;/);

    const homeRule = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-home-btn`,
    );
    assert.isNotNull(homeRule);
    assert.match(homeRule!, /height:\s*44px\s*;/);
    assert.match(homeRule!, /margin:\s*0\s*;/);
  });

  it("positions surfaces out of flow and never lets them receive pointer events", function () {
    const unscoped = findExactRuleBody(css, ".vt-row-surface");
    assert.isNotNull(unscoped);
    assert.match(unscoped!, /position:\s*absolute\s*!important\s*;/);
    assert.match(unscoped!, /pointer-events:\s*none\s*!important\s*;/);

    const sharedSurface = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-item > .vt-row-surface, #${SIDEBAR_ID} .vertical-tabs-category-header > .vt-row-surface, #${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface`,
    );
    assert.isNotNull(sharedSurface);
    assert.match(sharedSurface!, /top:\s*2px\s*;/);
    assert.match(sharedSurface!, /bottom:\s*2px\s*;/);
    assert.match(sharedSurface!, /left:\s*4px\s*;/);
    assert.match(sharedSurface!, /right:\s*4px\s*;/);
    assert.match(sharedSurface!, /pointer-events:\s*none\s*!important\s*;/);

    const headerSurface = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-category-header > .vt-row-surface`,
    );
    assert.isNotNull(headerSurface);
    assert.match(headerSurface!, /left:\s*0\s*;/);
    assert.match(headerSurface!, /right:\s*0\s*;/);

    const homeSurface = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-home-btn > .vt-row-surface`,
    );
    assert.isNotNull(homeSurface);
    assert.match(homeSurface!, /top:\s*4px\s*;/);
    assert.match(homeSurface!, /bottom:\s*4px\s*;/);
  });

  it("keeps row/header text and icons above the z-index:0 surface", function () {
    const headerChildren = findExactRuleBody(
      css,
      `#${SIDEBAR_ID} .vertical-tabs-category-header > *`,
    );
    assert.isNotNull(headerChildren);
    assert.match(headerChildren!, /z-index:\s*2\s*;/);

    const itemContent = findRuleBody(css, [
      `#${SIDEBAR_ID} .vertical-tabs-item > .vertical-tabs-item-icon,`,
      `.vertical-tabs-item-content`,
    ]);
    assert.isNotNull(itemContent);
    assert.match(itemContent!, /z-index:\s*2\s*;/);
  });

  it("refreshes an existing style element instead of leaving stale CSS", function () {
    const node: any = { id: STYLE_ID, textContent: "stale css" };
    const doc = {
      getElementById: (id: string) => (id === STYLE_ID ? node : null),
      createElementNS: () => {
        throw new Error("must reuse existing node");
      },
      documentElement: { appendChild: () => {} },
    } as unknown as Document;

    injectStyles(doc);

    assert.equal(node.textContent, getStyles());
    assert.include(node.textContent, ".vt-row-surface");
  });
});
