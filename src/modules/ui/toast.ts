import { isDarkMode } from "../render/colorUtils";

const TOAST_ID = "vertical-tabs-toast";
/** Fade-out time before the toast element is actually removed. */
const TOAST_REMOVE_FADE_MS = 250;

/**
 * Per-window toast state, keyed by Document.
 *
 * The previous module-level singleton kept a strong reference to the last
 * container node (and therefore to that window's whole document) forever, and
 * its timers were untracked. A WeakMap gives every window its own container
 * and lets a closed window be collected; the timer set makes the pending
 * dismiss/remove callbacks cancellable on teardown.
 */
interface DocToastState {
  container: HTMLElement | null;
  timers: Set<ReturnType<typeof setTimeout>>;
}

const docStates = new WeakMap<Document, DocToastState>();

function getDocState(doc: Document): DocToastState {
  const existing = docStates.get(doc);
  if (existing) return existing;
  const state: DocToastState = { container: null, timers: new Set() };
  docStates.set(doc, state);
  return state;
}

/** setTimeout tracked by document: the handle is dropped when it fires. */
function scheduleToastTimeout(
  doc: Document,
  fn: () => void,
  delayMs: number,
): void {
  const state = getDocState(doc);
  const timer = setTimeout(() => {
    state.timers.delete(timer);
    fn();
  }, delayMs);
  state.timers.add(timer);
}

function ensureContainer(doc: Document, state: DocToastState): HTMLElement {
  if (
    state.container &&
    state.container.ownerDocument === doc &&
    state.container.isConnected
  ) {
    return state.container;
  }

  const container = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  container.id = TOAST_ID;
  container.style.cssText = `
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: 100001;
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: flex-end;
    pointer-events: none;
  `;
  doc.documentElement?.appendChild(container);
  state.container = container;
  return container;
}

function removeToast(doc: Document, el: HTMLElement): void {
  el.style.opacity = "0";
  el.style.transform = "translateY(8px)";
  scheduleToastTimeout(
    doc,
    () => {
      el.remove();
    },
    TOAST_REMOVE_FADE_MS,
  );
}

/**
 * Show a short toast notification at the bottom-right of the document.
 * Multiple calls stack vertically. The toast auto-dismisses after `duration` ms.
 */
export function showToast(
  doc: Document,
  message: string,
  duration = 3000,
): void {
  const container = ensureContainer(doc, getDocState(doc));
  const dark = isDarkMode(doc);

  const toast = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  toast.textContent = message;
  toast.style.cssText = `
    max-width: 320px;
    padding: 10px 14px;
    border-radius: 6px;
    font-family: message-box;
    font-size: 13px;
    line-height: 1.4;
    color: ${dark ? "#F2F2F2" : "#1A1A1A"};
    background: ${dark ? "rgba(50, 50, 50, 0.95)" : "rgba(255, 255, 255, 0.95)"};
    border: 1px solid ${dark ? "#555" : "#DBDBDB"};
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    opacity: 0;
    transform: translateY(8px);
    transition: opacity 200ms ease, transform 200ms ease;
    pointer-events: auto;
  `;

  container.appendChild(toast);

  // Trigger reflow to enable transition
  void toast.offsetWidth;
  toast.style.opacity = "1";
  toast.style.transform = "translateY(0)";

  scheduleToastTimeout(
    doc,
    () => {
      removeToast(doc, toast);
    },
    duration,
  );
}

/**
 * Remove every toast of `doc` and stop its pending timers. Called on window
 * teardown so a closed window cannot stay reachable through the toast state.
 */
export function destroyToasts(doc: Document): void {
  const state = docStates.get(doc);
  if (!state) return;
  for (const timer of state.timers) clearTimeout(timer);
  state.timers.clear();
  state.container?.remove();
  state.container = null;
  docStates.delete(doc);
}
