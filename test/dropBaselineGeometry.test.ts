import { assert } from "chai";
import {
  applyDropPreview,
  clearItemShiftPreview,
} from "../src/modules/drag/dropPreview";
import {
  clearAllItemDropIndicators,
  setEmptyDropZoneIndicator,
  setItemDropIndicator,
  setTopGapIndicator,
} from "../src/modules/drag/dropZoneIndicator";
import {
  getContainerPreviewDelta,
  getPlaceholderHeight,
  invalidateRowHeightCache,
} from "../src/modules/drag/dragRowMetrics";
import {
  setDragSourceCategoryId,
  setDraggedRowHeight,
  setDraggedTabId,
} from "../src/modules/drag/itemDragState";

(globalThis as any).CSS = { escape: (value: string) => value };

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
  const props = new Map<string, string>();
  return {
    setProperty(k: string, v: string) {
      props.set(k, v);
    },
    getPropertyValue(k: string) {
      return props.get(k) ?? "";
    },
    removeProperty(k: string) {
      props.delete(k);
    },
  };
}

function fakeRow(tabId: string, height = 47): any {
  const row: any = {
    classList: new FakeClassList(["vertical-tabs-item"]),
    style: fakeStyle(),
    dataset: { tabId },
    nextElementSibling: null,
    getBoundingClientRect: () => ({ height }),
  };
  row.matches = (sel: string) => {
    const m = sel.match(/data-tab-id="([^"]+)"/);
    return (
      !!m && m[1] === tabId && row.classList.contains("vertical-tabs-item")
    );
  };
  return row;
}

function fakeContainer(cls: string, rows: any[], paddingTop = "2px"): any {
  rows.forEach((row, i) => {
    row.parentElement = null;
    row.nextElementSibling = rows[i + 1] ?? null;
    row.style.__paddingTop = paddingTop;
  });
  return {
    classList: new FakeClassList([cls]),
    style: fakeStyle(),
    dataset: { categoryId: "cat-1" },
    querySelectorAll: (sel: string) =>
      sel === ":scope > .vertical-tabs-item" ? rows.slice() : [],
    querySelector: (sel: string) => {
      if (
        sel.includes("vt-drag-source-collapsed") ||
        sel.includes("vt-multi-source-collapse")
      ) {
        return (
          rows.find(
            (r) =>
              r.classList.contains("vt-drag-source-collapsed") ||
              r.classList.contains("vt-multi-source-collapse"),
          ) ?? null
        );
      }
      return rows[0] ?? null;
    },
    getBoundingClientRect: () => ({ height: 0 }),
    __rows: rows,
  };
}

function fakeDoc(container: any): any {
  const doc: any = {
    defaultView: {
      getComputedStyle: () => ({
        paddingTop: "2px",
        marginTop: "4px",
        marginBottom: "4px",
      }),
    },
    querySelectorAll: (sel: string) => {
      if (sel.includes(".vt-drop-indicator")) return [];
      return (container?.__rows ?? []).filter(
        (r: any) =>
          r.classList.contains("drop-before") ||
          r.classList.contains("drop-after"),
      );
    },
  };
  for (const r of container?.__rows ?? []) r.ownerDocument = doc;
  return doc;
}

describe("drop preview baseline geometry (gap height + line position)", function () {
  beforeEach(function () {
    invalidateRowHeightCache();
  });

  it("shifts ONLY rows below the gap by the exact placeholder height; rows above stay clean", function () {
    const rows = [fakeRow("a", 47), fakeRow("b", 47), fakeRow("c", 47)];
    const items = fakeContainer("vertical-tabs-items", rows);
    const doc = fakeDoc(items);
    setDraggedTabId(doc, "drag");
    setDraggedRowHeight(doc, 55);
    setDragSourceCategoryId(doc, "other-cat");

    const height = applyDropPreview(doc, {
      type: "item",
      container: items,
      targetRow: rows[1],
      before: true,
      draggedTabId: "drag",
    });

    assert.equal(height, 59); // dragged 55 + 4px inter-row gap
    assert.isFalse(rows[0].classList.contains("vt-drop-preview-shift"));
    assert.equal(rows[0].style.getPropertyValue("--vt-drop-shift-y"), "");
    assert.isTrue(rows[1].classList.contains("vt-drop-preview-shift"));
    assert.isTrue(rows[2].classList.contains("vt-drop-preview-shift"));
    assert.equal(rows[1].style.getPropertyValue("--vt-drop-shift-y"), "59px");
    assert.equal(rows[2].style.getPropertyValue("--vt-drop-shift-y"), "59px");
    // Ripple is a delay cadence only — never a Y displacement property.
    assert.equal(rows[1].style.getPropertyValue("--vt-ripple-delay"), "0ms");
    assert.equal(rows[2].style.getPropertyValue("--vt-ripple-delay"), "24ms");
    for (const r of rows) {
      assert.equal(r.style.getPropertyValue("--vt-ripple-y"), "");
    }

    // Moving the gap down to index 2 releases row 1 completely.
    applyDropPreview(doc, {
      type: "item",
      container: items,
      targetRow: rows[2],
      before: true,
      draggedTabId: "drag",
    });
    assert.isFalse(rows[0].classList.contains("vt-drop-preview-shift"));
    assert.isFalse(rows[1].classList.contains("vt-drop-preview-shift"));
    assert.equal(rows[1].style.getPropertyValue("--vt-ripple-delay"), "");
    assert.isTrue(rows[2].classList.contains("vt-drop-preview-shift"));

    clearItemShiftPreview(doc);
    assert.isFalse(rows[2].classList.contains("vt-drop-preview-shift"));
  });

  it("same-container collapsed proxy reserves rowHeight + collapsed margin gap (no 4px upward drift)", function () {
    const rows = [fakeRow("a", 47), fakeRow("b", 47), fakeRow("c", 47)];
    const proxy = fakeRow("a", 0);
    proxy.classList.add("vt-drag-source-collapsed");
    proxy.setAttribute = () => {};
    proxy.hasAttribute = (k: string) => k === "data-vt-source-proxy";
    // Proxy occupies no layout height; include it in container DOM children.
    const domChildren = [rows[0], proxy, rows[1], rows[2]];
    domChildren.forEach((r, i) => {
      r.nextElementSibling = domChildren[i + 1] ?? null;
    });
    const items = fakeContainer("vertical-tabs-items", domChildren);
    (items as any).querySelector = (sel: string) =>
      sel.includes("vt-drag-source-collapsed") ? proxy : (rows[0] ?? null);
    const doc = fakeDoc(items);
    setDraggedTabId(doc, "a");
    setDraggedRowHeight(doc, 47);
    setDragSourceCategoryId(doc, "cat-1"); // SAME container as items

    invalidateRowHeightCache();
    const placeholder = getPlaceholderHeight(doc, items);
    assert.equal(placeholder, 51); // 47 + 4px collapsed margin gap

    // Once proxy is collapsed in DOM, container preview adds exactly that back.
    assert.equal(getContainerPreviewDelta(doc, items), 51);

    const height = applyDropPreview(doc, {
      type: "item",
      container: items,
      targetRow: rows[1],
      before: true,
      draggedTabId: "a",
    });
    assert.equal(height, 51);
    assert.equal(rows[1].style.getPropertyValue("--vt-drop-shift-y"), "51px");
  });

  it("same-container before source collapse adds zero container delta", function () {
    const rows = [fakeRow("a", 47), fakeRow("b", 47)];
    const items = fakeContainer("vertical-tabs-items", rows);
    const doc = fakeDoc(items);
    setDraggedTabId(doc, "a");
    setDraggedRowHeight(doc, 47);
    setDragSourceCategoryId(doc, "cat-1");
    invalidateRowHeightCache();
    // No collapsed proxy in DOM yet -> container height must not grow early.
    assert.equal(getContainerPreviewDelta(doc, items), 0);
  });

  it("append-after-last shifts no rows and reports the exact placeholder height", function () {
    const rows = [fakeRow("a", 47), fakeRow("b", 47)];
    const items = fakeContainer("vertical-tabs-items", rows);
    const doc = fakeDoc(items);
    setDraggedTabId(doc, "drag");
    setDraggedRowHeight(doc, 47);
    setDragSourceCategoryId(doc, "other-cat");

    const height = applyDropPreview(doc, {
      type: "item",
      container: items,
      targetRow: rows[1],
      before: false,
      draggedTabId: "drag",
    });
    assert.equal(height, 51);
    for (const r of rows) {
      assert.isFalse(r.classList.contains("vt-drop-preview-shift"));
      assert.equal(r.style.getPropertyValue("--vt-drop-shift-y"), "");
    }
  });

  it("positions indicators with the exact baseline CSS offset variables", function () {
    const rows = [fakeRow("a", 47), fakeRow("b", 47)];
    const items = fakeContainer("vertical-tabs-items", rows);
    const doc = fakeDoc(items);

    setItemDropIndicator(rows[0], false, 59);
    assert.isTrue(rows[0].classList.contains("drop-after"));
    assert.equal(
      rows[0].style.getPropertyValue("--vt-drop-indicator-offset"),
      "-29px",
    );

    clearAllItemDropIndicators(doc);
    assert.isFalse(rows[0].classList.contains("drop-after"));

    (items as any).ownerDocument = doc;
    setTopGapIndicator(items as any, 51);
    assert.isTrue(items.classList.contains("vt-drop-preview-top-gap"));
    assert.equal(
      items.style.getPropertyValue("--vt-drop-indicator-top-offset"),
      "27px", // paddingTop 2 + floor(51/2)=25
    );

    const dropZone = fakeContainer("vertical-tabs-drop-zone", [], "4px");
    (dropZone as any).ownerDocument = doc;
    setEmptyDropZoneIndicator(dropZone as any, 48);
    assert.isTrue(dropZone.classList.contains("vt-drop-preview-empty"));
    assert.equal(
      dropZone.style.getPropertyValue("--vt-drop-indicator-top-offset"),
      "26px", // mock paddingTop 2 + floor(48/2)=24
    );
  });
});
