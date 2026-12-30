import { assert } from "chai";
import {
  canCloseLibraryTab,
  canDragLibraryTab,
  isLibraryTabId,
} from "../src/modules/utils/libraryTabs";
import { getLibraryTabEntries } from "../src/modules/sidebar/libraryTabsSection";
import {
  computeLibrarySlot,
  computeNativeInsertIndex,
  computeReorderTargetIndex,
} from "../src/modules/drag/libraryTabDrop";
import {
  isInternalVtDrag,
  isLibraryTabDrag,
} from "../src/modules/drag/dropTarget";
import type { LibraryTabEntry } from "../src/modules/sidebar/libraryTabsSection";

function makeEntries(
  specs: Array<[string, number, boolean]>,
): LibraryTabEntry[] {
  return specs.map(([id, nativeIndex, pinned]) => ({
    id,
    nativeIndex,
    pinned,
    title: id,
  }));
}

const REORDER_ENTRIES = makeEntries([
  ["lib-pinned", 0, true],
  ["lib-a", 1, false],
  ["lib-b", 3, false],
  ["lib-c", 5, false],
]);

describe("Zotero 11 library tabs", function () {
  describe("isLibraryTabId", function () {
    it("uses Zotero_Tabs.isLibraryTab when available", function () {
      const ztabs = {
        isLibraryTab: (id: string) => id === "tab-abc" || id === "zotero-pane",
      };
      assert.isTrue(isLibraryTabId(ztabs as any, "tab-abc"));
      assert.isTrue(isLibraryTabId(ztabs as any, "zotero-pane"));
      assert.isFalse(isLibraryTabId(ztabs as any, "tab-reader"));
      assert.isFalse(isLibraryTabId(ztabs as any, ""));
    });

    it("falls back to zotero-pane on older Zotero", function () {
      assert.isTrue(isLibraryTabId({} as any, "zotero-pane"));
      assert.isFalse(isLibraryTabId({} as any, "tab-abc"));
      assert.isFalse(isLibraryTabId(undefined, "zotero-pane"));
    });
  });

  describe("getLibraryTabEntries", function () {
    it("filters library tabs in native order with pinned flags", function () {
      const tabs = [
        { id: "lib-pinned", type: "library", pinned: true, title: "All" },
        { id: "reader-1", type: "reader", pinned: false, title: "Paper" },
        { id: "lib-2", type: "library-unloaded", pinned: false, title: "Proj" },
        { id: "lib-3", type: "library", pinned: false, title: "Drafts" },
      ];
      const ztabs = {
        _tabs: tabs,
        isLibraryTab: (id: string) =>
          tabs.some((t) => t.id === id && t.type.startsWith("library")),
      };
      const doc = {
        defaultView: { Zotero_Tabs: ztabs },
      } as unknown as Document;
      (globalThis as any).Zotero = { getMainWindows: () => [] };

      assert.deepEqual(
        getLibraryTabEntries(doc).map((e) => [e.id, e.nativeIndex, e.pinned]),
        [
          ["lib-pinned", 0, true],
          ["lib-2", 2, false],
          ["lib-3", 3, false],
        ],
      );
    });
  });

  describe("computeNativeInsertIndex", function () {
    it("inserts at pinned boundary when no library tab exists", function () {
      assert.equal(computeNativeInsertIndex([], 0, 2), 2);
    });

    it("uses the anchor library tab's native index and clamps pinned prefix", function () {
      const entries = makeEntries([
        ["lib-pinned", 0, true],
        ["lib-2", 2, false],
        ["lib-3", 4, false],
      ]);
      // Slot 0 is before the pinned tab, which Zotero 11 disallows: clamp to 1.
      assert.equal(computeNativeInsertIndex(entries, 0, 1), 1);
      assert.equal(computeNativeInsertIndex(entries, 1, 1), 2);
      assert.equal(computeNativeInsertIndex(entries, 2, 1), 4);
      assert.equal(computeNativeInsertIndex(entries, 3, 1), 5);
    });

    it("appends after the last library tab and clamps to pinned boundary", function () {
      const entries = makeEntries([
        ["lib-pinned", 0, true],
        ["lib-2", 2, false],
      ]);
      assert.equal(computeNativeInsertIndex(entries, 2, 1), 3);
      assert.equal(computeNativeInsertIndex(entries, 0, 3), 3);
    });
  });

  describe("computeReorderTargetIndex (slot excludes dragged tab)", function () {
    it("returns -1 for unknown dragged id", function () {
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "missing", 1, 1),
        -1,
      );
    });

    it("moves a library tab before an earlier target", function () {
      // Remaining rows for c: [pinned, a, b]; slot 2 = before b -> b(3).
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-c", 2, 1),
        3,
      );
      // Remaining rows for b: [pinned, a, c]; slot 1 = before a -> a(1).
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-b", 1, 1),
        1,
      );
    });

    it("moves a library tab after a later target", function () {
      // Remaining rows for a: [pinned, b, c]; slot 2 = between b and c -> c(5).
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-a", 2, 1),
        5,
      );
      // Slot 1 = before b -> b(3).
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-a", 1, 1),
        3,
      );
    });

    it("appends to the end of the library group", function () {
      // Remaining rows for a: [pinned, b, c]; slot 3 (clamped to 3) appends after c.
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-a", 3, 1),
        6,
      );
      // Overshooting slot (e.g. from an over-clamped drag) clamps to others.length.
      assert.equal(
        computeReorderTargetIndex(REORDER_ENTRIES, "lib-a", 99, 1),
        6,
      );
    });

    it("clamps to the pinned boundary", function () {
      assert.equal(
        computeReorderTargetIndex(
          makeEntries([
            ["lib-pinned", 0, true],
            ["lib-a", 2, false],
          ]),
          "lib-a",
          0,
          1,
        ),
        1,
      );
    });

    it("computes native index for reordering a pinned tab among pinned tabs", function () {
      // _tabs [P1(0), P2(1), U1(2)]; drag P1 to slot 1 of others [P2, U1] -> move(P1, 2)
      // lands P1 at index 1 (after P2, before U1).
      const entries = makeEntries([
        ["P1", 0, true],
        ["P2", 1, true],
        ["U1", 2, false],
      ]);
      assert.equal(computeReorderTargetIndex(entries, "P1", 1, 0), 2);
      // After unpin via setPinned, drag to append after last library tab:
      // entries [P1(0), U1(1), U2(2)] -> target = 3, move() decrements to 2 after splice.
      const unpinned = makeEntries([
        ["P1", 0, true],
        ["P2", 1, false],
        ["U1", 2, false],
      ]);
      assert.equal(computeReorderTargetIndex(unpinned, "P2", 2, 1), 3);
    });
  });

  describe("computeLibrarySlot (collapsed source row excluded)", function () {
    const rects = [
      { top: 100, height: 36 }, // first remaining row
      { top: 144, height: 36 }, // second
    ];

    it("finds slots by row midpoint and clamps below the last row to end", function () {
      assert.equal(computeLibrarySlot(rects, 105), 0);
      assert.equal(computeLibrarySlot(rects, 119), 1);
      assert.equal(computeLibrarySlot(rects, 170), 2);
      // Pointer far below in the normal-tab area clamps to rows.length.
      assert.equal(computeLibrarySlot(rects, 600), 2);
    });

    it("respects the pinned minSlot boundary", function () {
      assert.equal(computeLibrarySlot(rects, 0, 1), 1);
      assert.equal(computeLibrarySlot(rects, 105, 1), 1);
    });
  });

  describe("canDragLibraryTab / canCloseLibraryTab", function () {
    const ztabs = {
      isLibraryTab: () => true,
      close: () => {},
      // Zotero 11 beta.15's canClose() blocks pinned tabs; close() itself
      // only checks tab.closable.
      canClose: (id: string) => id !== "lib-pinned",
      _tabs: [
        { id: "lib-pinned", pinned: true, closable: true },
        { id: "lib-1", pinned: false, closable: true },
        { id: "unclosable", pinned: false, closable: false },
      ],
    };

    it("disallows drag and close with a single library tab", function () {
      assert.isFalse(canDragLibraryTab(ztabs as any, { pinned: false }, 1));
      assert.isFalse(canCloseLibraryTab(ztabs as any, "lib-1", 1));
      assert.isFalse(canCloseLibraryTab(ztabs as any, "lib-pinned", 1));
    });

    it("allows dragging pinned/unpinned tabs and closing both once >=2 exist", function () {
      assert.isTrue(canDragLibraryTab(ztabs as any, { pinned: false }, 2));
      assert.isTrue(canDragLibraryTab(ztabs as any, { pinned: true }, 2));
      assert.isFalse(
        canDragLibraryTab(ztabs as any, { pinned: true, movable: false }, 2),
      );
      assert.isTrue(canCloseLibraryTab(ztabs as any, "lib-1", 2));
      // Pinned library tab must still show a close button (native canClose
      // rejects it, but Zotero_Tabs.close() allows it).
      assert.isTrue(canCloseLibraryTab(ztabs as any, "lib-pinned", 2));
      assert.isFalse(canCloseLibraryTab(ztabs as any, "unclosable", 2));
    });

    it("respects native close availability and missing APIs", function () {
      assert.isFalse(canCloseLibraryTab({} as any, "lib-1", 2));
      assert.isFalse(canDragLibraryTab({} as any, { pinned: false }, 2));
      assert.isTrue(canCloseLibraryTab({ close: () => {} } as any, "lib-1", 2));
    });
  });

  describe("isLibraryTabDrag", function () {
    const dt = (types: string[]) => ({ types }) as unknown as DataTransfer;

    it("recognizes VT library-tab and native Zotero tab drags", function () {
      assert.isTrue(isLibraryTabDrag(dt(["application/x-vt-library-tab"])));
      assert.isTrue(isLibraryTabDrag(dt(["zotero/tab"])));
      assert.isTrue(isLibraryTabDrag(dt(["zotero/pinned-tab"])));
    });

    it("ignores normal tab drags and external item drags", function () {
      assert.isFalse(
        isLibraryTabDrag(
          dt(["application/x-better-vertical-tabs", "text/plain"]),
        ),
      );
      // Collection-tree drags ARE library-section drags by design
      // (LIBRARY_SECTION_COLLECTION_TYPES); external *item* drags are not.
      assert.isFalse(isLibraryTabDrag(dt(["zotero/item"])));
      assert.isFalse(isLibraryTabDrag(null));
    });
  });

  describe("isInternalVtDrag isolation for library tabs", function () {
    const dt = (types: string[]) => ({ types }) as unknown as DataTransfer;

    it("never treats library-tab or native tab drags as internal VT item drags", function () {
      assert.isFalse(isInternalVtDrag(dt(["application/x-vt-library-tab"])));
      assert.isFalse(isInternalVtDrag(dt(["zotero/tab"])));
      assert.isFalse(isInternalVtDrag(dt(["zotero/pinned-tab"])));
      assert.isFalse(isInternalVtDrag(null));
    });

    it("still recognizes ordinary VT item/category drags", function () {
      assert.isTrue(
        isInternalVtDrag(
          dt(["application/x-better-vertical-tabs", "text/plain"]),
        ),
      );
    });
  });
});
