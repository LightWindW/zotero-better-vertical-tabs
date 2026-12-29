/**
 * Sidebar width persistence / observation.
 *
 * Extracted from `sidebar.ts` during the follow-up split. Owns the pinned-mode
 * width pref write (debounced 300ms from the ResizeObserver), the
 * ResizeObserver/500ms-poll fallback, and the wrapper/splitter width layout.
 * Depends on `animation.ts` (width getters), `elements.ts` (wrapper lookup) and
 * `state.ts` (observer cleanup slot); it must not import `sidebar.ts`.
 */
import { config } from "../../../package.json";
import { getCollapsedStripWidth, getSavedWidth } from "./animation";
import { findOrCreateWrapper, MAX_WIDTH, MIN_WIDTH } from "./elements";
import { clearWidthObserver, getDocState } from "./state";

const PREF_NAMESPACE = config.prefsPrefix;
const MIN_ITEM_PANE_WIDTH = 20;
const WIDTH_ADJUSTMENT_MS = 220;

/** Bound the reserved width using visible geometry, not overflowing sizes. */
export function getPinnedMaxWidth(doc: Document, wrapper: HTMLElement): number {
  const win = doc.defaultView;
  const browser = doc.getElementById("browser");
  if (!win || !browser) return MAX_WIDTH;
  const viewportRight = Math.min(
    win.innerWidth,
    browser.getBoundingClientRect().right,
  );
  const rect = wrapper.getBoundingClientRect();
  let available = viewportRight - rect.left - 4 - MIN_ITEM_PANE_WIDTH;
  const pane = doc.getElementById("zotero-item-pane");
  // A bottom pane no longer consumes horizontal space alongside VT.
  if (pane?.getClientRects().length && !pane.closest(".stacked")) {
    const paneRect = pane.getBoundingClientRect();
    if (paneRect.width > 0) {
      available = Math.min(
        available,
        rect.width + viewportRight - paneRect.left - MIN_ITEM_PANE_WIDTH,
      );
    }
  }
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(available)));
}

export function applyPinnedWidth(wrapper: HTMLElement, width: number): void {
  const value = `${width}px`;
  // Clear the legacy splitter's independently persisted size.
  wrapper.removeAttribute("width");
  wrapper.style.width = value;
  wrapper.style.minWidth = value;
}

export function saveWidth(width: number): void {
  Zotero.Prefs.set(
    `${PREF_NAMESPACE}.verticalTabs.width`,
    Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width)),
    true,
  );
}

function setupWidthObserver(doc: Document, wrapper: HTMLElement): void {
  clearWidthObserver(doc);
  const win = doc.defaultView;
  if (!win) return;

  let lastWidth = wrapper.clientWidth;
  let stableWidth = lastWidth;
  const browser = doc.getElementById("browser") as HTMLElement | null;
  let resizeAnimationFrame: number | null = null;
  let animationTarget: number | null = null;

  const stopWidthAnimation = () => {
    if (animationTarget !== null) {
      wrapper.style.width = `${Math.round(wrapper.getBoundingClientRect().width)}px`;
    }
    if (resizeAnimationFrame !== null) {
      win.cancelAnimationFrame(resizeAnimationFrame);
      resizeAnimationFrame = null;
    }
    animationTarget = null;
  };

  const animateWidthTo = (target: number, maxWidth: number) => {
    const current = wrapper.getBoundingClientRect().width;
    if (animationTarget === target) return;
    const from =
      animationTarget === null ? Math.max(current, stableWidth) : current;
    stopWidthAnimation();

    wrapper.removeAttribute("width");
    wrapper.style.minWidth = `${MIN_WIDTH}px`;
    wrapper.style.maxWidth = `${MAX_WIDTH}px`;
    wrapper.style.width = `${Math.round(from)}px`;
    void wrapper.offsetWidth;

    animationTarget = target;
    let startTime: number | null = null;
    const step = (time: number) => {
      if (animationTarget !== target) return;
      if (startTime === null) startTime = time;
      const progress = Math.min(1, (time - startTime) / WIDTH_ADJUSTMENT_MS);
      const eased = 1 - Math.pow(1 - progress, 3);
      const width = Math.round(from + (target - from) * eased);
      wrapper.style.width = `${width}px`;

      if (progress < 1) {
        resizeAnimationFrame = win.requestAnimationFrame(step);
        return;
      }

      resizeAnimationFrame = null;
      animationTarget = null;
      stableWidth = target;
      wrapper.style.width = `${target}px`;
      wrapper.style.maxWidth = `${maxWidth}px`;
      wrapper.style.minWidth = `${MIN_WIDTH}px`;
    };
    resizeAnimationFrame = win.requestAnimationFrame(step);
  };

  const updateMaxWidth = () => {
    if (!browser) return;
    const dynamicMax = getPinnedMaxWidth(doc, wrapper);
    const currentWidth = wrapper.getBoundingClientRect().width;
    const isResizing = getDocState(doc).resizing;
    const targetWidth = Math.max(MIN_WIDTH, Math.min(stableWidth, dynamicMax));

    if (Math.abs(targetWidth - currentWidth) > 1 && !isResizing) {
      // Zotero may have already squeezed the XUL wrapper before its observer
      // callback runs. Restore the last stable width, then animate to the new
      // limit instead of exposing the abrupt change.
      animateWidthTo(targetWidth, dynamicMax);
    } else {
      if (isResizing) {
        stopWidthAnimation();
        stableWidth = currentWidth;
      }
      wrapper.style.maxWidth = `${dynamicMax}px`;
    }
  };
  updateMaxWidth();
  // ResizeObserver reports sizes, not position changes. Check geometry during
  // splitter movement too, including when only the pane's position changes.
  doc.addEventListener("mousemove", updateMaxWidth, true);
  win.addEventListener("resize", updateMaxWidth);
  const clearGeometryListeners = () => {
    doc.removeEventListener("mousemove", updateMaxWidth, true);
    win.removeEventListener("resize", updateMaxWidth);
  };
  let saveTimer: number | null = null;
  const flushSave = () => {
    if (saveTimer !== null) {
      win.clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveWidth(lastWidth);
  };
  const save = () => {
    if (getDocState(doc).resizing || getDocState(doc).pinAnimRaf !== null)
      return;
    const w = wrapper.clientWidth;
    if (w > 0 && w !== lastWidth) {
      lastWidth = w;
      if (getDocState(doc).resizing || animationTarget === null) {
        stableWidth = w;
      }
      // Debounce the pref write: during a window/splitter drag the observer
      // fires continuously, and Zotero.Prefs.set is not free.
      if (saveTimer !== null) win.clearTimeout(saveTimer);
      saveTimer = win.setTimeout(flushSave, 300);
    }
  };
  const cancelPendingSave = () => {
    if (saveTimer !== null) {
      win.clearTimeout(saveTimer);
      saveTimer = null;
    }
  };

  const RO = (win as any).ResizeObserver as
    | (new (cb: () => void) => {
        disconnect: () => void;
        observe: (el: Element) => void;
      })
    | undefined;
  if (RO) {
    const ro = new RO(() => {
      updateMaxWidth();
      save();
    });
    ro.observe(wrapper);
    if (browser) ro.observe(browser);
    getDocState(doc).widthObserverCleanup = () => {
      clearGeometryListeners();
      stopWidthAnimation();
      cancelPendingSave();
      ro.disconnect();
    };
    return;
  }

  // Fallback: poll width every 500ms when wrapper is connected
  const timer = setInterval(() => {
    if (!wrapper.isConnected) {
      clearWidthObserver(doc);
      return;
    }
    updateMaxWidth();
    save();
  }, 500);
  getDocState(doc).widthObserverCleanup = () => {
    clearGeometryListeners();
    stopWidthAnimation();
    cancelPendingSave();
    clearInterval(timer);
  };
}

export function setWrapperAndSplitter(
  doc: Document,
  mode: "pinned" | "floating",
): void {
  const target = findOrCreateWrapper(doc);
  if (!target) return;
  const { wrapper, splitter } = target;
  const savedWidth = getSavedWidth();

  if (mode === "pinned") {
    wrapper.style.width = `${savedWidth}px`;
    wrapper.style.minWidth = `${MIN_WIDTH}px`;
    wrapper.style.maxWidth = `${MAX_WIDTH}px`;
    wrapper.removeAttribute("hidden");
    splitter.removeAttribute("hidden");
    // The sidebar's own edge now handles pinned resizing too. Do not leave
    // a visible native splitter that can launch a second resize algorithm.
    splitter.style.display = "none";
    setupWidthObserver(doc, wrapper);
  } else {
    const stripWidth = getCollapsedStripWidth(doc);
    wrapper.style.width = `${stripWidth}px`;
    wrapper.style.minWidth = `${stripWidth}px`;
    wrapper.style.maxWidth = `${stripWidth}px`;
    wrapper.removeAttribute("hidden");
    splitter.setAttribute("hidden", "true");
    splitter.style.display = "none";
    clearWidthObserver(doc);
  }
}
