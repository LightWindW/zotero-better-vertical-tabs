import { assert } from "chai";
import { applyCategoryPreview } from "../src/modules/drag/categoryPreview";
import {
  setDraggedRowHeight,
  setDragSourceCategoryId,
} from "../src/modules/drag/itemDragState";

/**
 * Reproducing tests for the "show extra" drag-height bug.
 *
 * With `verticalTabs.showExtra` enabled, reader-tab rows carrying an extra
 * field render one line taller than the tab-height baseline, so the container
 * preview must not be derived from a row count. It is:
 *   current rendered height (already contains the taller rows)
 * + ONE placeholder slot (the dragged row's real height, plus one collapsed
 *   inter-row gap only when the row is inserted into ANOTHER container)
 *
 * Current box model (Hit Area gap:0):
 * - Rows carry `margin: 0` and `.vertical-tabs-items` carries `padding: 0`.
 *   Visual breathing room is drawn by the inset `.vt-row-surface` inside each
 *   row's own box, so removing a row removes exactly its rect height and
 *   inserting one adds exactly one row rect height (no margin/gap term).
 * - Measured with 3 rows 47/55/47 in `.vertical-tabs-items`: container height
 *   is 149px; collapsing the 55px source leaves 94px and re-inserting restores
 *   149px; inserting from another container adds 55px → 204px.
 */

const ROW_MARGIN = 0;
const ITEMS_PADDING = 0;

class FakeClassList {
  private classes: Set<string>;
  constructor(initial: string[]) {
    this.classes = new Set(initial);
  }
  contains(c: string): boolean {
    return this.classes.has(c);
  }
  add(...cs: string[]): void {
    cs.forEach((c) => this.classes.add(c));
  }
  remove(...cs: string[]): void {
    cs.forEach((c) => this.classes.delete(c));
  }
}

function fakeStyle() {
  return {
    height: "",
    setProperty(_key: string, _value: string) {},
    removeProperty(_key: string) {},
  };
}

interface FakeRowInit {
  /** Rendered (border-box) height of the row, as getBoundingClientRect reports. */
  height: number;
  /** Collapsed as a drag source: no layout box, no margins. */
  collapsed?: boolean;
}

function fakeRow(init: FakeRowInit): any {
  const classList = new FakeClassList(["vertical-tabs-item"]);
  if (init.collapsed) classList.add("vt-drag-source-collapsed");
  return {
    __kind: "row",
    __collapsed: !!init.collapsed,
    classList,
    dataset: {},
    style: fakeStyle(),
    getBoundingClientRect: () => ({
      height: init.collapsed ? 0 : init.height,
    }),
  };
}

/**
 * The items wrapper is faked with EXPLICIT rendered/scroll heights measured
 * from the real CSS, so the tests assert the preview formula itself rather
 * than re-deriving the browser's margin collapsing in the fake.
 */
function fakeItems(
  rows: any[],
  sizes: { naturalHeight?: number; scrollHeight?: number } = {},
): any {
  const findCollapsed = () =>
    rows.find(
      (row) =>
        row.classList.contains("vt-drag-source-collapsed") ||
        row.classList.contains("vt-multi-source-collapse"),
    ) ?? null;
  return {
    __kind: "items",
    classList: new FakeClassList(["vertical-tabs-items"]),
    style: fakeStyle(),
    offsetHeight: 0,
    get scrollHeight() {
      return sizes.scrollHeight ?? 0;
    },
    getBoundingClientRect: () => ({ height: sizes.naturalHeight ?? 0 }),
    querySelector: (sel: string) =>
      sel.includes("vt-drag-source-collapsed") ||
      sel.includes("vt-multi-source-collapse")
        ? findCollapsed()
        : null,
    querySelectorAll: (sel: string) =>
      sel.includes("vertical-tabs-item") ? rows : [],
  };
}

function fakeCategoryWrapper(items: any): any {
  return {
    __kind: "wrapper",
    classList: new FakeClassList(["vertical-tabs-category"]),
    style: fakeStyle(),
    dataset: { categoryId: "cat-1" },
    offsetHeight: 0,
    getBoundingClientRect: () => ({ height: 0 }),
    querySelector: (sel: string) =>
      sel.includes("vertical-tabs-items") ? items : items.querySelector(sel),
    querySelectorAll: () => [],
  };
}

function fakeComputed(el: any) {
  if (el.__kind === "row") {
    const margin = el.__collapsed ? "0px" : `${ROW_MARGIN}px`;
    return {
      boxSizing: "border-box",
      marginTop: margin,
      marginBottom: margin,
      paddingTop: "0px",
      paddingBottom: "0px",
      getPropertyValue: () => "",
    };
  }
  return {
    boxSizing: "border-box",
    marginTop: "0px",
    marginBottom: "0px",
    paddingTop: `${ITEMS_PADDING}px`,
    paddingBottom: `${ITEMS_PADDING}px`,
    getPropertyValue: (property: string) =>
      property === "--vt-item-min-height" ? "36px" : "",
  };
}

function fakeDoc(): Document {
  return {
    defaultView: {
      setTimeout: () => 0,
      clearTimeout: () => {},
      getComputedStyle: (el: any) => fakeComputed(el),
    },
  } as unknown as Document;
}

/** A plain row: rect 47. */
const PLAIN = 47;
/** A row with the extra field: one line taller. */
const WITH_EXTRA = 55;

describe("category drag preview height with mixed row heights", function () {
  it("adds exactly one placeholder to the container's real height", function () {
    const doc = fakeDoc();
    // Plain / extra-tall / plain: the first row is NOT the tallest one, which
    // is exactly the case the old count × first-row formula under-allocated.
    const rows = [
      fakeRow({ height: PLAIN }),
      fakeRow({ height: WITH_EXTRA }),
      fakeRow({ height: PLAIN }),
    ];
    const items = fakeItems(rows, { naturalHeight: 149 });
    const wrapper = fakeCategoryWrapper(items);
    // Dragging the extra-tall row in from ANOTHER container.
    setDraggedRowHeight(doc, WITH_EXTRA);

    applyCategoryPreview(doc, wrapper);

    // 149 + (row 55 + gap 0) = 204 (one extra row's exact rect height).
    assert.equal(items.style.height, "204px");
  });

  it("keeps the ORIGINAL height when reordering inside the SAME category", function () {
    const doc = fakeDoc();
    const rows = [
      fakeRow({ height: PLAIN }),
      fakeRow({ height: WITH_EXTRA, collapsed: true }),
      fakeRow({ height: PLAIN }),
    ];
    // After the middle row (height:0; margin:0) collapsed, the container
    // shrank by exactly its 55px height: 149 - 55 = 94px.
    const items = fakeItems(rows, { naturalHeight: 94 });
    const wrapper = fakeCategoryWrapper(items);
    setDraggedRowHeight(doc, WITH_EXTRA);
    setDragSourceCategoryId(doc, "cat-1");

    applyCategoryPreview(doc, wrapper);

    // Same container → placeholder is row 55 + gap 0 = 55:
    // 94 + 55 = 149, exactly the original height (no upward drift, no blank).
    assert.equal(items.style.height, "149px");
  });

  it("does not grow when the first dragover beats the collapse rAF", function () {
    const doc = fakeDoc();
    // Browser timeline: dragstart → first dragover (same task) → rAF collapse.
    // Here the source row is NOT collapsed yet, so the measured height is the
    // ORIGINAL one (149) and the target must stay 149 — the old class-based
    // "is this my source?" check misfired here and reserved one extra row.
    const rows = [
      fakeRow({ height: PLAIN }),
      fakeRow({ height: WITH_EXTRA }),
      fakeRow({ height: PLAIN }),
    ];
    const items = fakeItems(rows, { naturalHeight: 149 });
    const wrapper = fakeCategoryWrapper(items);
    setDraggedRowHeight(doc, WITH_EXTRA);
    setDragSourceCategoryId(doc, "cat-1");

    applyCategoryPreview(doc, wrapper);

    assert.equal(items.style.height, "149px");
  });

  it("preview-expands a COLLAPSED category to the full content height", function () {
    const doc = fakeDoc();
    const rows = [
      fakeRow({ height: PLAIN }),
      fakeRow({ height: WITH_EXTRA }),
      fakeRow({ height: PLAIN }),
    ];
    // scrollHeight of the 3-row content (no padding, no margins): rows 149.
    const items = fakeItems(rows, { scrollHeight: 149 });
    const wrapper = fakeCategoryWrapper(items);
    wrapper.classList.add("collapsed");
    setDraggedRowHeight(doc, WITH_EXTRA);

    applyCategoryPreview(doc, wrapper);

    // 149 + (55 + 0) = 204.
    assert.equal(items.style.height, "204px");
  });

  it("falls back to the first visible row for external library drags", function () {
    const doc = fakeDoc();
    const rows = [
      fakeRow({ height: PLAIN }),
      fakeRow({ height: WITH_EXTRA }),
      fakeRow({ height: PLAIN }),
    ];
    const items = fakeItems(rows, { naturalHeight: 149 });
    const wrapper = fakeCategoryWrapper(items);

    applyCategoryPreview(doc, wrapper);

    // 149 + (first row 47 + gap 0) = 196.
    assert.equal(items.style.height, "196px");
  });

  it("reserves a full row slot when previewing an EMPTY category", function () {
    const doc = fakeDoc();
    const items = fakeItems([], { naturalHeight: 0 });
    const wrapper = fakeCategoryWrapper(items);

    applyCategoryPreview(doc, wrapper);

    // Empty container rect = 0 (padding 0). Placeholder for a row with no
    // neighbours = baseline 36 + both margins 0 → 0 + 36 = 36.
    assert.equal(items.style.height, "36px");
  });

  it("restores the original height when a ONE-ROW category drags its only row", function () {
    const doc = fakeDoc();
    const rows = [fakeRow({ height: WITH_EXTRA, collapsed: true })];
    // The only row collapsed: with padding 0 / margin 0 the wrapper is 0px.
    const items = fakeItems(rows, { naturalHeight: 0 });
    const wrapper = fakeCategoryWrapper(items);
    setDraggedRowHeight(doc, WITH_EXTRA);
    setDragSourceCategoryId(doc, "cat-1");

    applyCategoryPreview(doc, wrapper);

    // 0 + (55 + gap/margins 0) = 55 = the original one-row category height.
    assert.equal(items.style.height, "55px");
  });
});
