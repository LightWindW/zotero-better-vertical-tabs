import { assert } from "chai";
import {
  assignItemToCategory,
  findItemIdForTab,
  reorderItemInCategory,
  type VerticalTabsData,
} from "../src/modules/track/dataStore";

// Regression tests for the reorder-item path (categoryManager.handleReorderItem).
// The handler used to read `itemIds[0]` instead of the itemId paired with the
// dragged tabId, so reordering any non-first row persisted a wrong
// tabId <-> itemId pair and the restore after a Zotero restart opened/labelled
// the wrong item.

function makeData(): VerticalTabsData {
  return {
    version: 3,
    categories: [
      {
        id: "cat1",
        name: "Category 1",
        order: 0,
        itemIds: [101, 102, 103],
        tabIds: ["tA", "tB", "tC"],
      },
      {
        id: "cat2",
        name: "Category 2",
        order: 1,
        itemIds: [201],
        tabIds: ["tD"],
      },
    ],
    uncategorizedOrder: [],
    uncategorizedItemIds: [],
    lastReadTimes: {},
  };
}

describe("reorderItemId", function () {
  describe("findItemIdForTab", function () {
    it("returns the paired itemId of the first row", function () {
      assert.equal(findItemIdForTab(makeData(), "tA"), 101);
    });

    it("returns the paired itemId of a non-first row", function () {
      assert.equal(findItemIdForTab(makeData(), "tB"), 102);
      assert.equal(findItemIdForTab(makeData(), "tC"), 103);
    });

    it("does not fall back to the first row for another category", function () {
      assert.equal(findItemIdForTab(makeData(), "tD"), 201);
    });

    it("returns undefined for a tab that is not in any category", function () {
      assert.isUndefined(findItemIdForTab(makeData(), "tMissing"));
    });
  });

  describe("reorder flow keeps the tabId/itemId pairing", function () {
    // Mirrors handleReorderItem: resolve the moved itemId, append the pair to
    // the target category, then reorder inside it.
    function moveToCategory(
      data: VerticalTabsData,
      tabId: string,
      categoryId: string,
      beforeTabId: string | null,
    ): VerticalTabsData {
      const movedItemId = findItemIdForTab(data, tabId);
      assert.isNumber(movedItemId);
      const assigned = assignItemToCategory(
        data,
        movedItemId as number,
        categoryId,
        tabId,
      );
      return reorderItemInCategory(assigned, categoryId, tabId, beforeTabId);
    }

    it("moves a non-first row with its own itemId (tB to cat2)", function () {
      const data = moveToCategory(makeData(), "tB", "cat2", null);
      const cat1 = data.categories.find((c) => c.id === "cat1");
      const cat2 = data.categories.find((c) => c.id === "cat2");

      // cat1 keeps its untouched pairs, minus the moved tabId.
      assert.deepEqual(cat1?.tabIds, ["tA", "tC"]);
      assert.deepEqual(cat1?.itemIds, [101, 103]);

      // cat2 gets tB paired with itemId 102, not cat1's first itemId (101).
      assert.deepEqual(cat2?.tabIds, ["tD", "tB"]);
      assert.deepEqual(cat2?.itemIds, [201, 102]);
    });

    it("reorders a non-first row inside its own category with its itemId", function () {
      const data = moveToCategory(makeData(), "tC", "cat1", "tA");
      const cat1 = data.categories.find((c) => c.id === "cat1");
      assert.deepEqual(cat1?.tabIds, ["tC", "tA", "tB"]);
      assert.deepEqual(cat1?.itemIds, [103, 101, 102]);
    });
  });
});
