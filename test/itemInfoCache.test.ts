import { assert } from "chai";
import {
  clearItemInfoCache,
  clearItemTypeImageSrc,
  computeItemInfo,
  getCreatorFamilyName,
  getItemInfo,
  getItemTypeImageSrc,
  invalidateItemInfo,
  ITEM_INFO_CACHE_LIMIT,
} from "../src/modules/render/itemInfoCache";

interface FakeItem {
  item: Zotero.Item;
  getFieldCallCount: () => number;
  getTagsCallCount: () => number;
}

function fakeItem(
  id: number,
  fields: Record<string, string>,
  creators: Array<{
    lastName: string;
    firstName: string;
    fieldMode?: number;
  }> = [],
  itemType?: string,
): FakeItem {
  let getFieldCalls = 0;
  let getTagsCalls = 0;
  const item = {
    id,
    itemType,
    getField: (name: string) => {
      getFieldCalls++;
      return fields[name] ?? "";
    },
    getCreators: () => creators,
    // tags 已不再是 ItemInfo 字段：这里只计数，用来断言生产代码不再读取它。
    getTags: () => {
      getTagsCalls++;
      return [];
    },
  } as unknown as Zotero.Item;
  return {
    item,
    getFieldCallCount: () => getFieldCalls,
    getTagsCallCount: () => getTagsCalls,
  };
}

describe("itemInfoCache", function () {
  afterEach(function () {
    clearItemInfoCache();
  });

  describe("computeItemInfo", function () {
    it("reads title/date/journal/extra from the item", function () {
      const { item, getTagsCallCount } = fakeItem(1, {
        title: "Deep Learning",
        date: "2020-05-01",
        publicationTitle: "Nature",
        extra: "note",
      });
      const info = computeItemInfo(item);
      assert.equal(info.title, "Deep Learning");
      // year 保持既有 YYYY-MM 语义（纯年份用 yearOnly）。
      assert.equal(info.year, "2020-05");
      assert.equal(info.journal, "Nature");
      assert.equal(info.extra, "note");
      // tags 是死字段（生产代码零读取），computeItemInfo 不得再调用 getTags。
      assert.equal(getTagsCallCount(), 0);
    });

    it("falls back: Untitled, proceedingsTitle, institution", function () {
      const { item } = fakeItem(2, {
        proceedingsTitle: "CVPR",
        institution: "MIT",
      });
      const info = computeItemInfo(item);
      assert.equal(info.title, "Untitled");
      assert.equal(info.journal, "CVPR");
      assert.equal(info.university, "MIT");
      assert.equal(info.year, "");
    });

    it("formats up to 3 creators and appends et al. beyond that", function () {
      const creators = [
        { lastName: "A", firstName: "a" },
        { lastName: "B", firstName: "b" },
        { lastName: "C", firstName: "c" },
        { lastName: "D", firstName: "d" },
      ];
      const { item } = fakeItem(3, {}, creators);
      const info = computeItemInfo(item);
      assert.equal(info.authors, "A a, B b, C c et al.");
    });

    it("uses lastName only for single-field (fieldMode 1) creators", function () {
      const { item } = fakeItem(4, {}, [
        { lastName: "Plato", firstName: "", fieldMode: 1 },
      ]);
      const info = computeItemInfo(item);
      assert.equal(info.authors, "Plato");
      // 副标题字段复用同一套 creator 显示名规则。
      assert.equal(info.firstAuthorLastName, "Plato");
      assert.equal(info.firstAuthor, "Plato");
      assert.equal(info.allAuthors, "Plato");
    });

    it("computes the custom subtitle fields", function () {
      const { item } = fakeItem(
        5,
        {
          date: "2020-05-01",
          publicationTitle: "Nature",
          journalAbbreviation: "Nat.",
          shortTitle: "DL",
        },
        [
          { lastName: "Zhang", firstName: "San" },
          { lastName: "Li", firstName: "Si" },
        ],
      );
      const info = computeItemInfo(item);
      assert.equal(info.firstAuthorLastName, "Zhang");
      assert.equal(info.firstAuthor, "Zhang San");
      assert.equal(info.allAuthors, "Zhang San, Li Si");
      assert.equal(info.venue, "Nature");
      assert.equal(info.journalShort, "Nat.");
      assert.equal(info.shortTitle, "DL");
      assert.equal(info.dateRaw, "2020-05-01");
      assert.equal(info.yearOnly, "2020");
    });

    it("uses conferenceName as venue for conference papers", function () {
      const { item } = fakeItem(
        6,
        { conferenceName: "CVPR", proceedingsTitle: "Proc. CVPR" },
        [],
        "conferencePaper",
      );
      const info = computeItemInfo(item);
      assert.equal(info.venue, "CVPR");
      // 会议论文没有 journalAbbreviation：刊名简称回落到 venue。
      assert.equal(info.journalShort, "CVPR");
    });

    it("uses university as venue for theses", function () {
      const { item } = fakeItem(7, { university: "MIT" }, [], "thesis");
      const info = computeItemInfo(item);
      assert.equal(info.venue, "MIT");
      assert.equal(info.journalShort, "MIT");
    });
  });

  describe("getItemInfo cache", function () {
    it("serves the second call from cache without touching the item", function () {
      const { item, getFieldCallCount } = fakeItem(10, { title: "Cached" });
      const first = getItemInfo(item);
      const callsAfterFirst = getFieldCallCount();
      const second = getItemInfo(item);
      assert.strictEqual(first, second);
      assert.equal(getFieldCallCount(), callsAfterFirst);
    });

    it("recomputes after invalidateItemInfo", function () {
      const fields: Record<string, string> = { title: "Old" };
      const { item } = fakeItem(11, fields);
      assert.equal(getItemInfo(item).title, "Old");
      fields.title = "New";
      // Still cached before invalidation.
      assert.equal(getItemInfo(item).title, "Old");
      invalidateItemInfo(11);
      assert.equal(getItemInfo(item).title, "New");
    });

    it("recomputes after clearItemInfoCache", function () {
      const fields: Record<string, string> = { title: "One" };
      const { item } = fakeItem(12, fields);
      getItemInfo(item);
      fields.title = "Two";
      clearItemInfoCache();
      assert.equal(getItemInfo(item).title, "Two");
    });

    it("caches per itemId independently", function () {
      const a = fakeItem(20, { title: "A" });
      const b = fakeItem(21, { title: "B" });
      assert.equal(getItemInfo(a.item).title, "A");
      assert.equal(getItemInfo(b.item).title, "B");
      invalidateItemInfo(20);
      a.item = fakeItem(20, { title: "A2" }).item;
      assert.equal(getItemInfo(a.item).title, "A2");
      assert.equal(getItemInfo(b.item).title, "B");
    });

    it("evicts the least recently used entry at the cache limit", function () {
      getItemInfo(fakeItem(1, { title: "One" }).item);
      for (let id = 2; id <= ITEM_INFO_CACHE_LIMIT + 1; id++) {
        getItemInfo(fakeItem(id, { title: `T${id}` }).item);
      }
      // id 1 是最旧条目，写入第 ITEM_INFO_CACHE_LIMIT+1 条时被淘汰 →
      // 用同 id 的新 item 再取会重新计算，而不是命中旧缓存。
      assert.equal(
        getItemInfo(fakeItem(1, { title: "One again" }).item).title,
        "One again",
      );
    });

    it("refreshes the LRU order on a cache hit", function () {
      for (let id = 1; id <= ITEM_INFO_CACHE_LIMIT; id++) {
        getItemInfo(fakeItem(id, { title: `T${id}` }).item);
      }
      // 命中 id 1 会把它 delete+set 到队尾（最近使用），id 2 变成最旧。
      assert.equal(getItemInfo(fakeItem(1, { title: "hit" }).item).title, "T1");
      // 再写入一条超限：被淘汰的应是 id 2，id 1 必须存活。
      getItemInfo(fakeItem(ITEM_INFO_CACHE_LIMIT + 1, { title: "new" }).item);
      assert.equal(getItemInfo(fakeItem(1, { title: "hit" }).item).title, "T1");
      assert.equal(
        getItemInfo(fakeItem(2, { title: "evicted" }).item).title,
        "evicted",
      );
    });
  });

  describe("getItemTypeImageSrc cache", function () {
    afterEach(function () {
      clearItemTypeImageSrc();
      delete (globalThis as any).Zotero;
    });

    it("caches per type and refreshes after clearItemTypeImageSrc", function () {
      // Zotero's getImageSrc returns theme-aware icons; the cache must be
      // clearable on theme switch or dark-mode icons stay frozen.
      let theme = "light";
      let calls = 0;
      (globalThis as any).Zotero = {
        ItemTypes: {
          getImageSrc: (t: string) => {
            calls++;
            return `src://${theme}/${t}`;
          },
        },
      };
      assert.equal(
        getItemTypeImageSrc("journalArticle"),
        "src://light/journalArticle",
      );
      theme = "dark";
      // Without a clear, the cached (old-theme) src is served.
      assert.equal(
        getItemTypeImageSrc("journalArticle"),
        "src://light/journalArticle",
      );
      clearItemTypeImageSrc();
      assert.equal(
        getItemTypeImageSrc("journalArticle"),
        "src://dark/journalArticle",
      );
      assert.equal(calls, 2);
    });

    it("returns empty string when the lookup throws", function () {
      (globalThis as any).Zotero = {
        ItemTypes: {
          getImageSrc: () => {
            throw new Error("unknown type");
          },
        },
      };
      assert.equal(getItemTypeImageSrc("bogusType"), "");
    });
  });

  describe("getCreatorFamilyName", function () {
    it("uses lastName directly in two-field mode", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "Zhang",
          firstName: "San",
          fieldMode: 0,
        }),
        "Zhang",
      );
    });

    it("takes the last word for single-field western names", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "John Smith",
          firstName: "",
          fieldMode: 1,
        }),
        "Smith",
      );
      assert.equal(
        getCreatorFamilyName({
          lastName: "Jean van der Waals",
          firstName: "",
          fieldMode: 1,
        }),
        "Waals",
      );
    });

    it("supports the Last, First single-field form", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "Smith, John",
          firstName: "",
          fieldMode: 1,
        }),
        "Smith",
      );
    });

    it("takes the first character for single-field Chinese names", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "张三",
          firstName: "",
          fieldMode: 1,
        }),
        "张",
      );
      // 按用户约定：中文单栏默认第一个字为姓（复姓也取第一字）。
      assert.equal(
        getCreatorFamilyName({
          lastName: "欧阳修",
          firstName: "",
          fieldMode: 1,
        }),
        "欧",
      );
    });

    it("takes the first segment for CJK names containing a space", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "山田 太郎",
          firstName: "",
          fieldMode: 1,
        }),
        "山田",
      );
      assert.equal(
        getCreatorFamilyName({
          lastName: "张 三",
          firstName: "",
          fieldMode: 1,
        }),
        "张",
      );
    });

    it("falls back to the whole single-word name", function () {
      assert.equal(
        getCreatorFamilyName({
          lastName: "Plato",
          firstName: "",
          fieldMode: 1,
        }),
        "Plato",
      );
    });

    it("returns empty string when lastName is empty", function () {
      assert.equal(
        getCreatorFamilyName({ lastName: "", firstName: "San", fieldMode: 1 }),
        "",
      );
      assert.equal(
        getCreatorFamilyName({ lastName: "", firstName: "", fieldMode: 0 }),
        "",
      );
    });

    it("is used for the firstAuthorLastName subtitle field", function () {
      const { item } = fakeItem(6, {}, [
        { lastName: "John Smith", firstName: "", fieldMode: 1 },
      ]);
      assert.equal(computeItemInfo(item).firstAuthorLastName, "Smith");
    });
  });
});
