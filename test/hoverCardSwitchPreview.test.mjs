import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadTsModule(path, requireMap = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(code, {
    exports,
    require: (id) => {
      if (id in requireMap) return requireMap[id];
      throw new Error(`Unexpected require: ${id}`);
    },
    Promise,
    Math,
  });
  return exports;
}

const motion = loadTsModule("src/modules/ui/hoverCardMotion.ts");

function makeStyle() {
  const style = { padding: "", backdropFilter: "", border: "1px solid #ccc" };
  Object.defineProperty(style, "cssText", {
    get() {
      return "";
    },
    set(v) {
      const m = /(?:^|;)\s*transition:\s*([^;]+)/.exec(String(v));
      style.transition = m ? m[1].trim() : "";
      if (String(v).includes("padding:")) style.padding = "12px";
    },
    enumerable: false,
  });
  return style;
}

function makeEl(tag = "div", naturalHeight = 0) {
  const el = {
    tagName: tag.toUpperCase(),
    id: "",
    style: makeStyle(),
    dataset: {},
    childNodes: [],
    parentElement: null,
    isConnected: false,
    textContent: "",
    naturalHeight,
    _rowTop: 0,
    get children() {
      return this.childNodes.filter((n) => n.tagName);
    },
    get childElementCount() {
      return this.children.length;
    },
    get firstElementChild() {
      return this.children[0] || null;
    },
    get lastElementChild() {
      return this.children[this.children.length - 1] || null;
    },
    get firstChild() {
      return this.childNodes[0] || null;
    },
    get clientWidth() {
      return this.offsetWidth - 2;
    },
    get offsetWidth() {
      return parseFloat(this.style.width) || 320;
    },
    get offsetHeight() {
      if (this.style.height) return parseFloat(this.style.height);
      const kidsH = this.childNodes.reduce(
        (sum, child) => sum + (child.offsetHeight || 0),
        0,
      );
      return kidsH + (this.naturalHeight || 26);
    },
    setAttribute(name, value) {
      if (name === "id") this.id = value;
    },
    appendChild(node) {
      if (node.parentElement) {
        const idx = node.parentElement.childNodes.indexOf(node);
        if (idx >= 0) node.parentElement.childNodes.splice(idx, 1);
      }
      node.parentElement = this;
      node.isConnected = this.isConnected;
      this.childNodes.push(node);
      return node;
    },
    replaceChildren(...nodes) {
      for (const child of this.childNodes) {
        child.parentElement = null;
        child.isConnected = false;
      }
      this.childNodes = [];
      for (const n of nodes) this.appendChild(n);
    },
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.childNodes.indexOf(this);
        if (idx >= 0) this.parentElement.childNodes.splice(idx, 1);
      }
      this.parentElement = null;
      this.isConnected = false;
    },
    cloneNode(deep = false) {
      const copy = makeEl(this.tagName.toLowerCase(), this.naturalHeight);
      copy.textContent = this.textContent;
      Object.assign(copy.style, this.style);
      copy.dataset = { ...this.dataset };
      if (deep) {
        for (const child of this.childNodes)
          copy.appendChild(child.cloneNode(true));
      }
      return copy;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      const width = this.offsetWidth;
      const height = this.offsetHeight;
      const left =
        this._rowLeft != null
          ? this._rowLeft
          : parseFloat(this.style.left) || 0;
      const top =
        this._rowTop != null ? this._rowTop : parseFloat(this.style.top) || 0;
      return {
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
      };
    },
  };
  return el;
}

function findById(root, id) {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function makeDoc() {
  const docEl = makeEl("html");
  docEl.isConnected = true;
  const doc = {
    documentElement: docEl,
    defaultView: {
      innerWidth: 1200,
      innerHeight: 900,
      getComputedStyle: (el) => ({
        backdropFilter: el.style.backdropFilter || "none",
      }),
    },
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => findById(docEl, id),
  };
  return doc;
}

function textOf(el) {
  return el.childNodes
    .map((n) => `${n.textContent || ""}${n.childNodes.length ? textOf(n) : ""}`)
    .join("|");
}

function makeRow(doc, top) {
  const row = doc.createElement("div");
  row._rowTop = top;
  row._rowLeft = 10;
  doc.documentElement.appendChild(row);
  return row;
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const shell = loadTsModule("src/modules/ui/hoverCardShell.ts", {
  "../render/popupStyleUtils": {
    getPopupColors: () => ({
      background: "#fff",
      text: "#111",
      border: "1px solid #ccc",
      shadow: "none",
      backdropFilter: "none",
    }),
    getPopupStyleSheet: () => "",
  },
  "../render/colorUtils": { isDarkMode: () => false },
  "../render/dom": { createEl: (doc, tag) => doc.createElement(tag) },
  "./cardTargetResolver": {
    resolveLiveCardTarget: (t) => (t?.isConnected ? t : null),
  },
  "./hoverCardMotion": motion,
});

const opts = { width: 320, alignTop: true };

test("visible switch swaps synchronous text immediately and never lets stale renders overwrite newer hover", async () => {
  const doc = makeDoc();
  const rowA = makeRow(doc, 100);
  const rowB = makeRow(doc, 150);
  const rowC = makeRow(doc, 220);

  await shell.showCard(doc, "item", rowA, opts, (inner) => {
    inner.appendChild(
      Object.assign(doc.createElement("div"), { textContent: "title-A" }),
    );
  });
  const card = doc.getElementById(shell.HOVER_CARD_ID);
  assert.ok(textOf(card).includes("title-A"));

  const slowB = deferred();
  const pB = shell.showCard(doc, "item", rowB, opts, (inner) => {
    inner.appendChild(
      Object.assign(doc.createElement("div"), { textContent: "title-B" }),
    );
    return slowB.promise.then(() => {
      const extra = doc.createElement("div");
      extra.dataset.final = "B";
      extra.textContent = "fig-B";
      inner.appendChild(extra);
    });
  });

  // Synchronous stage-1: B's text is already in the visible card while B's
  // "image" promise is still unresolved; height is pinned, transition omits height.
  assert.ok(
    textOf(card).includes("title-B"),
    "B text must show without waiting for async figure",
  );
  assert.ok(!textOf(card).includes("title-A"));
  const lockedHeight = card.style.height;
  assert.ok(!card.style.transition.includes("height"));
  assert.ok(card.style.height === lockedHeight);

  // Rapidly move on to C before B's figure resolves.
  const slowC = deferred();
  const pC = shell.showCard(doc, "item", rowC, opts, (inner) => {
    inner.appendChild(
      Object.assign(doc.createElement("div"), { textContent: "title-C" }),
    );
    return slowC.promise.then(() => {
      // Final figure render keeps the same outer height as current card.
      inner.firstElementChild.dataset.final = "C";
    });
  });
  assert.ok(textOf(card).includes("title-C"));

  // B's render finishes late (stale) — it must NOT overwrite C's content or position.
  slowB.resolve();
  await pB;
  assert.ok(
    textOf(card).includes("title-C"),
    "stale B render must be discarded",
  );
  assert.ok(!textOf(card).includes("fig-B"));
  assert.ok(!textOf(card).includes("title-B"));

  // C's render finishes — same height target → pure move, height stays locked.
  slowC.resolve();
  await pC;
  const inner = card.firstElementChild;
  assert.ok(textOf(card).includes("title-C"));
  assert.equal(
    inner.firstElementChild.dataset.final,
    "C",
    "final staging nodes adopted",
  );
  assert.ok(!card.style.transition.includes("height"));
  assert.ok(
    Math.abs(parseFloat(card.style.top) - 220) < 1,
    "card positioned at C's row",
  );

  shell.hideCardNow(doc, null);
});
