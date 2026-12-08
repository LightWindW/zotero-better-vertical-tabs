import { assert } from "chai";
import { createDotBadge } from "../src/modules/ui/dotBadge";

// Regression test: the two "⋯" badges (update red dot / features green dot) are
// created by the same shared factory. Each badge instance must register its own
// document event handlers; a single module-level per-document state map made the
// second badge's init() early-return and never listen, so the green dot stayed
// on after the unread state changed.

interface FakeButton {
  attributes: Map<string, string>;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
}

interface FakeDoc {
  buttons: FakeButton[];
  handlers: Map<string, Array<() => void>>;
  querySelectorAll(selector: string): FakeButton[];
  addEventListener(type: string, handler: () => void): void;
  removeEventListener(type: string, handler: () => void): void;
  dispatch(type: string): void;
}

function makeDoc(): FakeDoc {
  const button: FakeButton = {
    attributes: new Map(),
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
    removeAttribute(name) {
      this.attributes.delete(name);
    },
    hasAttribute(name) {
      return this.attributes.has(name);
    },
  };
  const handlers = new Map<string, Array<() => void>>();
  return {
    buttons: [button],
    handlers,
    querySelectorAll: () => [button],
    addEventListener(type, handler) {
      const list = handlers.get(type) ?? [];
      list.push(handler);
      handlers.set(type, list);
    },
    removeEventListener(type, handler) {
      handlers.set(
        type,
        (handlers.get(type) ?? []).filter((item) => item !== handler),
      );
    },
    dispatch(type) {
      for (const handler of handlers.get(type) ?? []) handler();
    },
  };
}

describe("dotBadge", function () {
  it("registers a listener for each badge instance on the same document", function () {
    const doc = makeDoc() as unknown as Document;
    let updateOn = true;
    let featuresOn = true;
    const updateBadge = createDotBadge({
      attr: "data-vt-update",
      events: ["update-changed"],
      isOn: () => updateOn,
    });
    const featuresBadge = createDotBadge({
      attr: "data-vt-features",
      events: ["features-changed"],
      isOn: () => featuresOn,
    });

    updateBadge.init(doc);
    featuresBadge.init(doc);

    const fakeDoc = doc as unknown as FakeDoc;
    assert.isTrue(fakeDoc.buttons[0].hasAttribute("data-vt-update"));
    assert.isTrue(fakeDoc.buttons[0].hasAttribute("data-vt-features"));

    // Both events must have their own handler registered.
    updateOn = false;
    featuresOn = false;
    fakeDoc.dispatch("update-changed");
    assert.isFalse(fakeDoc.buttons[0].hasAttribute("data-vt-update"));
    // The features badge must NOT be updated by the update event.
    assert.isTrue(fakeDoc.buttons[0].hasAttribute("data-vt-features"));

    fakeDoc.dispatch("features-changed");
    assert.isFalse(fakeDoc.buttons[0].hasAttribute("data-vt-features"));
  });

  it("destroys only its own listeners", function () {
    const doc = makeDoc() as unknown as Document;
    let updateOn = true;
    let featuresOn = true;
    const updateBadge = createDotBadge({
      attr: "data-vt-update",
      events: ["update-changed"],
      isOn: () => updateOn,
    });
    const featuresBadge = createDotBadge({
      attr: "data-vt-features",
      events: ["features-changed"],
      isOn: () => featuresOn,
    });
    updateBadge.init(doc);
    featuresBadge.init(doc);

    const fakeDoc = doc as unknown as FakeDoc;
    updateBadge.destroy(doc);
    updateOn = false;
    featuresOn = false;
    // Update badge is gone: its event no longer changes anything.
    fakeDoc.dispatch("update-changed");
    assert.isTrue(fakeDoc.buttons[0].hasAttribute("data-vt-update"));
    // Features badge still works.
    fakeDoc.dispatch("features-changed");
    assert.isFalse(fakeDoc.buttons[0].hasAttribute("data-vt-features"));
  });
});
