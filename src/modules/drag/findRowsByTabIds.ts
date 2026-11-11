/**
 * Resolve ordered tabIds to live row elements inside a rendered container.
 *
 * Re-render post-processing (multi-tab cascade release, selection fade replay)
 * resolves the freshly rendered rows by tabId in visual order; ids whose row is
 * not in the DOM are dropped, not reported.
 */
export function findRowsByTabIds(
  container: Element,
  tabIds: readonly string[],
): HTMLElement[] {
  const rows: HTMLElement[] = [];
  for (const tabId of tabIds) {
    const row = container.querySelector(
      `.vertical-tabs-item[data-tab-id="${CSS.escape(tabId)}"]`,
    ) as HTMLElement | null;
    if (row) rows.push(row);
  }
  return rows;
}
