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
  let saveTimer: number | null = null;
  const flushSave = () => {
    if (saveTimer !== null) {
      win.clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveWidth(lastWidth);
  };
  const save = () => {
    const w = wrapper.clientWidth;
    if (w > 0 && w !== lastWidth) {
      lastWidth = w;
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
    const ro = new RO(save);
    ro.observe(wrapper);
    getDocState(doc).widthObserverCleanup = () => {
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
    save();
  }, 500);
  getDocState(doc).widthObserverCleanup = () => {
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
    splitter.style.display = "";
    setupWidthObserver(doc, wrapper);
  } else {
    const stripWidth = getCollapsedStripWidth();
    wrapper.style.width = `${stripWidth}px`;
    wrapper.style.minWidth = `${stripWidth}px`;
    wrapper.style.maxWidth = `${stripWidth}px`;
    wrapper.removeAttribute("hidden");
    splitter.setAttribute("hidden", "true");
    splitter.style.display = "none";
    clearWidthObserver(doc);
  }
}
