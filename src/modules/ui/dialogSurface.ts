/**
 * Make a ztoolkit.Dialog surface fill its whole window edge-to-edge.
 *
 * ztoolkit opens `about:blank` and appends its root `<vbox>` to `<body>`, but never
 * resets `<body>`'s UA default `margin: 8px`. Zotero's `zotero.css` paints `<body>`
 * with `--material-sidepane` grey, so the grey content box ends up surrounded by
 * an 8px window-colored (white/cream) ring.
 *
 * Call from `dialogData.loadCallback` (after ztoolkit appends the DOM, before its
 * 300ms `sizeToContent()`). Padding is placed on `body` rather than the inner
 * container so that the padding area is painted with the same background.
 */
export function fillDialogSurface(doc: Document): void {
  const html = doc.documentElement as HTMLElement | null;
  if (html) {
    html.style.margin = "0";
    html.style.padding = "0";
    html.style.background = "var(--material-sidepane)";
  }
  const body = doc.body as HTMLElement | null;
  if (body) {
    body.style.margin = "0";
    body.style.border = "none";
    body.style.boxSizing = "border-box";
    body.style.padding = "8px 6px 2px";
    body.style.background = "var(--material-sidepane)";
  }
}
