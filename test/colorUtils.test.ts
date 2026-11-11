import { assert } from "chai";
import { isDarkMode, watchDarkMode } from "../src/modules/render/colorUtils";

type ChangeHandler = (event: MediaQueryListEvent) => void;

interface FakeDocHandle {
  doc: Document;
  /** `defaultView.matchMedia` 的构造次数（热路径只允许构造一次）。 */
  matchMediaCalls: () => number;
  queries: string[];
  addTypes: string[];
  removeTypes: string[];
  /** 改伪造的 `matches`，模拟系统主题切换后同一个 MQL 的实时更新。 */
  setMatches: (next: boolean) => void;
  /** 触发一次 change 事件（与浏览器一致：先更新 matches 再派发）。 */
  emit: (next: boolean) => void;
  added: ChangeHandler[];
  removed: ChangeHandler[];
}

function fakeDoc(
  options: { withMatchMedia?: boolean; matches?: boolean } = {},
): FakeDocHandle {
  const { withMatchMedia = true, matches: initialMatches = false } = options;
  const added: ChangeHandler[] = [];
  const removed: ChangeHandler[] = [];
  const queries: string[] = [];
  const addTypes: string[] = [];
  const removeTypes: string[] = [];
  let calls = 0;
  let matches = initialMatches;

  const mql = {
    get matches() {
      return matches;
    },
    addEventListener: (type: string, handler: ChangeHandler) => {
      addTypes.push(type);
      added.push(handler);
    },
    removeEventListener: (type: string, handler: ChangeHandler) => {
      removeTypes.push(type);
      removed.push(handler);
    },
  };

  const view = {
    matchMedia: (query: string) => {
      calls++;
      queries.push(query);
      return mql as unknown as MediaQueryList;
    },
  };

  const win = withMatchMedia ? { defaultView: view } : { defaultView: {} };
  const doc = win as unknown as Document;

  return {
    doc,
    matchMediaCalls: () => calls,
    queries,
    addTypes,
    removeTypes,
    setMatches: (next: boolean) => {
      matches = next;
    },
    emit: (next: boolean) => {
      matches = next;
      for (const handler of added) {
        handler({ matches: next } as MediaQueryListEvent);
      }
    },
    added,
    removed,
  };
}

describe("colorUtils dark mode", function () {
  it("constructs the MQL once across repeated calls", function () {
    const { doc, matchMediaCalls, queries } = fakeDoc();
    assert.isFalse(isDarkMode(doc));
    assert.isFalse(isDarkMode(doc));
    assert.isFalse(isDarkMode(doc));
    assert.equal(matchMediaCalls(), 1);
    assert.deepEqual(queries, ["(prefers-color-scheme: dark)"]);
  });

  it("reads the live matches of the cached MQL", function () {
    const { doc, setMatches, matchMediaCalls } = fakeDoc();
    assert.isFalse(isDarkMode(doc));
    // 切换系统主题：同一个 MQL 的 matches 自动更新（缓存的是 MQL，不是 boolean）。
    setMatches(true);
    assert.isTrue(isDarkMode(doc));
    setMatches(false);
    assert.isFalse(isDarkMode(doc));
    assert.equal(matchMediaCalls(), 1);
  });

  it("keeps a separate MQL per document", function () {
    const light = fakeDoc();
    const dark = fakeDoc({ matches: true });
    assert.isFalse(isDarkMode(light.doc));
    assert.isTrue(isDarkMode(dark.doc));
    assert.equal(light.matchMediaCalls(), 1);
    assert.equal(dark.matchMediaCalls(), 1);
  });

  it("reuses the cached MediaQueryList in watchDarkMode", function () {
    const { doc, matchMediaCalls, addTypes } = fakeDoc();
    isDarkMode(doc);
    const off = watchDarkMode(doc, () => {});
    assert.equal(matchMediaCalls(), 1);
    assert.deepEqual(addTypes, ["change"]);
    off();
  });

  it("unregisters exactly the handler it registered", function () {
    const { doc, added, removed, removeTypes } = fakeDoc();
    const off = watchDarkMode(doc, () => {});
    assert.equal(added.length, 1);
    assert.equal(removed.length, 0);
    off();
    assert.equal(removed.length, 1);
    assert.strictEqual(removed[0], added[0]);
    assert.deepEqual(removeTypes, ["change"]);
  });

  it("forwards the new matches value to the callback", function () {
    const { doc, emit } = fakeDoc();
    const seen: boolean[] = [];
    const off = watchDarkMode(doc, (isDark) => seen.push(isDark));
    emit(true);
    emit(false);
    off();
    assert.deepEqual(seen, [true, false]);
  });

  it("falls back to false without matchMedia and does not retry", function () {
    const { doc, matchMediaCalls } = fakeDoc({ withMatchMedia: false });
    assert.doesNotThrow(() => isDarkMode(doc));
    assert.isFalse(isDarkMode(doc));
    // 缺失 matchMedia 的文档把 null 缓存下来，不会每次抛错重试。
    assert.equal(matchMediaCalls(), 0);
  });

  it("returns a no-op cleanup without matchMedia", function () {
    const { doc } = fakeDoc({ withMatchMedia: false });
    const off = watchDarkMode(doc, () => {});
    assert.doesNotThrow(() => off());
  });

  it("handles a document without defaultView", function () {
    const doc = {} as Document;
    assert.doesNotThrow(() => isDarkMode(doc));
    assert.isFalse(isDarkMode(doc));
  });
});
