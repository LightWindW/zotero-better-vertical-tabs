/**
 * Prevents segfaults when Zotero's React 18 `ItemTree` (or any other DOM code)
 * performs `element.innerHTML = ...` on a window whose `nsDocument` has already
 * been destroyed / whose NodeInfoManager has been released.
 *
 * Crash evidence (official Zotero 11, minidump unwind + strings):
 *   nsINode::operator new(size=0x78, aNodeInfo=NULL) at xul.dll+0x3da52fa
 *   <- nsHtml5 fragment factory (xul.dll+0x6565835)
 *   <- nsContentUtils::CreateContextualFragment ("notacustomelement", xul.dll+0xba50c0)
 *   <- Element.innerHTML setter ("Element.innerHTML setter", xul.dll+0x3df1640)
 *   <- React `dangerouslySetInnerHTML` commit (`div.innerHTML = html`)
 *
 * `ItemTree` (`zotero/itemTree.js`) renders `_itemsPaneMessage` via
 * `ReactDOM.createRoot(...)` with `dangerouslySetInnerHTML` and updates it from
 * `setItemsPaneMessage()` / `clearItemsPaneMessage()` through `this.forceUpdate()`.
 * React 18 schedules commits asynchronously; `win.close()` destroys the document
 * synchronously, so a queued commit can run `div.innerHTML = ...` afterwards.
 *
 * Two complementary layers (neither touches the DOM proactively):
 *  1. Guard `Element.prototype` `innerHTML` / `outerHTML` setters for the target
 *     window's Realm: when the element belongs to a closing/closed document, drop
 *     the write instead of invoking Gecko's parser. Normal windows are unaffected.
 *  2. Disarm the window's `ItemTree` instance `forceUpdate` / message setters on
 *     close so new React renders are not enqueued at all.
 */

import {
  isDocWindowClosing,
  markDocWindowClosing,
} from "../track/windowSessionOrder";

const INNER_HTML_GUARD_KEY = Symbol.for(
  "bvt-vt-dying-document-innerhtml-guard-installed",
);
const ITEM_TREE_DISARM_KEY = Symbol.for("bvt-vt-itemtree-close-disarmed");

function waiveXrays<T>(value: T): T {
  try {
    const cu = (globalThis as any).Components?.utils;
    if (cu?.waiveXrays) return cu.waiveXrays(value) as T;
  } catch {
    // Ignore.
  }
  return value;
}

function isElementDying(el: any): boolean {
  let doc: Document | null | undefined = null;
  try {
    doc = el?.ownerDocument;
  } catch {
    return true;
  }
  if (!doc) return false;
  return isDocWindowClosing(doc);
}

function installHtmlPropertyGuard(
  realProto: object,
  propName: "innerHTML" | "outerHTML",
): void {
  try {
    const desc = Object.getOwnPropertyDescriptor(realProto, propName);
    if (!desc || typeof desc.get !== "function" || typeof desc.set !== "function") {
      return;
    }
    const nativeGet = desc.get;
    const nativeSet = desc.set;
    Object.defineProperty(realProto, propName, {
      configurable: true,
      enumerable: desc.enumerable ?? true,
      get(this: any) {
        return nativeGet.call(this);
      },
      set(this: any, value: string) {
        // Never run Gecko fragment/XML parsing on a dying XML document.
        if (isElementDying(this)) return;
        nativeSet.call(this, value);
      },
    });
  } catch (error) {
    try {
      ztoolkit.log(
        `[BVT] Failed to install ${propName} close guard:`,
        error,
      );
    } catch {
      // Ignore logging failure.
    }
  }
}

/**
 * Install per-window `Element.prototype` innerHTML/outerHTML guards. Safe to call
 * repeatedly; installs at most once per window Realm's prototype object.
 */
export function installWindowInnerHTMLGuard(win: Window): void {
  try {
    if (!win || !win.Element?.prototype) return;
    const realProto = waiveXrays(win.Element.prototype);
    if (!realProto || typeof realProto !== "object") return;
    if ((realProto as any)[INNER_HTML_GUARD_KEY]) return;
    installHtmlPropertyGuard(realProto, "innerHTML");
    installHtmlPropertyGuard(realProto, "outerHTML");
    try {
      Object.defineProperty(realProto, INNER_HTML_GUARD_KEY, {
        value: true,
        configurable: true,
        enumerable: false,
      });
    } catch {
      (realProto as any)[INNER_HTML_GUARD_KEY] = true;
    }
  } catch {
    // Best-effort safety net.
  }
}

/**
 * Stop a closing window's `ItemTree` React component and library controller from
 * scheduling new `forceUpdate()` renders or loading-pane messages.
 */
export function disarmWindowItemTreeUpdates(win: Window): void {
  try {
    if (!win) return;
    const doc = win.document;
    if (doc) markDocWindowClosing(doc);

    const zp = (win as any).ZoteroPane;
    if (!zp) return;

    const guardObj = (obj: any) => {
      if (!obj) return;
      const target = waiveXrays(obj) || obj;
      if (target[ITEM_TREE_DISARM_KEY]) return;
      target[ITEM_TREE_DISARM_KEY] = true;

      const isClosing = () => {
        try {
          return isDocWindowClosing(doc) || (win as any).closed === true;
        } catch {
          return true;
        }
      };

      for (const methodName of ["setItemsPaneMessage", "clearItemsPaneMessage"]) {
        try {
          const orig = target[methodName];
          if (typeof orig === "function") {
            target[methodName] = function (this: any, ...args: any[]) {
              if (isClosing()) return Promise.resolve(false);
              return orig.apply(this, args);
            };
          }
        } catch {
          // Ignore per-method failure.
        }
      }

      try {
        const origForceUpdate = target.forceUpdate;
        if (typeof origForceUpdate === "function") {
          target.forceUpdate = function (this: any, callback?: any) {
            if (isClosing()) {
              if (typeof callback === "function") {
                try {
                  callback.call(this);
                } catch {
                  // Ignore callback failure while tearing down.
                }
              }
              return;
            }
            return origForceUpdate.call(this, callback);
          };
        }
      } catch {
        // Ignore.
      }
    };

    guardObj(zp);
    try {
      if (zp.itemsView) guardObj(zp.itemsView);
    } catch {
      // Ignore.
    }
  } catch {
    // Best-effort only.
  }
}
