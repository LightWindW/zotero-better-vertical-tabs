/** Reserve the sidebar's layout width for Zotero's fixed stacked context pane. */
const OFFSET_PROPERTY = "--vt-context-pane-offset";
const cleanups = new WeakMap<Document, () => void>();

export function observeContextPaneOffset(
  doc: Document,
  wrapper: HTMLElement,
  splitter: HTMLElement,
): void {
  if (cleanups.has(doc)) return;
  const win = doc.defaultView;
  const root = doc.documentElement as HTMLElement | null;
  if (!win || !root) return;

  const sync = () => {
    // Measure reserved space, not the floating panel that can expand over it.
    // Hidden elements have no rects; include borders and the pinned splitter.
    const width = [wrapper, splitter].reduce(
      (sum, element) => sum + element.getBoundingClientRect().width,
      0,
    );
    root.style.setProperty(OFFSET_PROPERTY, `${width}px`);
  };
  const RO = (win as any).ResizeObserver as typeof ResizeObserver | undefined;
  let disconnect: () => void;
  if (RO) {
    const observer = new RO(sync);
    observer.observe(wrapper);
    observer.observe(splitter);
    disconnect = () => observer.disconnect();
  } else {
    // Older hosts still need to follow pinning, width animations and resizing.
    const observer = new MutationObserver(sync);
    for (const element of [wrapper, splitter]) {
      observer.observe(element, {
        attributes: true,
        attributeFilter: ["style", "width", "hidden", "class"],
      });
    }
    win.addEventListener("resize", sync);
    disconnect = () => {
      observer.disconnect();
      win.removeEventListener("resize", sync);
    };
  }
  sync();
  cleanups.set(doc, () => {
    disconnect();
    root.style.removeProperty(OFFSET_PROPERTY);
  });
}

export function clearContextPaneOffset(doc: Document): void {
  cleanups.get(doc)?.();
  cleanups.delete(doc);
}
