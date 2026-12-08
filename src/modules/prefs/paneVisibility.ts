/**
 * Watch whether a preferences pane is currently hidden.
 *
 * Both the version/changelog bar and the custom-subtitle dialog must close when
 * Zotero switches away from their pane (the pane container gets the `hidden`
 * attribute). The plugin sandbox has no global MutationObserver constructor, so
 * use `win.MutationObserver` and fail soft when it is unavailable.
 */
interface WindowWithConstructors extends Window {
  MutationObserver?: typeof MutationObserver;
}

/**
 * Observe `hostId`'s pane container and call `onHidden` whenever it becomes
 * hidden. Returns a disconnect function (idempotent, safe to call twice).
 */
export function observePaneHidden(
  win: Window,
  hostId: string,
  onHidden: () => void,
): () => void {
  const doc = win.document;
  const host = doc?.getElementById(hostId);
  const paneContainer = host?.closest(".pane-container") as HTMLElement | null;
  const Observer = (win as WindowWithConstructors).MutationObserver;
  if (!paneContainer || !Observer) return () => {};
  const observer = new Observer(() => {
    if (paneContainer.hidden) onHidden();
  });
  observer.observe(paneContainer, {
    attributes: true,
    attributeFilter: ["hidden"],
  });
  return () => observer.disconnect();
}
