/**
 * Shared library-tab identification helper (Zotero 11+).
 *
 * Zotero 11 exposes `Zotero_Tabs.isLibraryTab(id)`; earlier supported
 * versions have a single library tab with the fixed `zotero-pane` id.
 */
export function isLibraryTabId(
  ztabs: _ZoteroTypes.Zotero_Tabs | undefined,
  id: string,
): boolean {
  if (!ztabs || !id) return false;
  const anyTabs = ztabs as any;
  if (typeof anyTabs.isLibraryTab === "function") {
    try {
      return !!anyTabs.isLibraryTab(id);
    } catch {
      return false;
    }
  }
  return id === "zotero-pane";
}

/**
 * A library tab can be dragged for sidebar reorder when there are at least
 * two library tabs (nothing to reorder with one) and the native tab is
 * movable. Pinned library tabs (including Zotero's default first library tab)
 * ARE draggable; dropping one below unpinned tabs unpins it via setPinned.
 */
export function canDragLibraryTab(
  ztabs: _ZoteroTypes.Zotero_Tabs | undefined,
  entry: { pinned: boolean; movable?: boolean },
  totalLibraryTabs: number,
): boolean {
  return (
    totalLibraryTabs >= 2 &&
    entry.movable !== false &&
    typeof (ztabs as any)?.isLibraryTab === "function"
  );
}

/**
 * A library tab can be closed only when at least two library tabs are open.
 *
 * Do NOT use `Zotero_Tabs.canClose(id)` here: since Zotero 11 beta.15 the
 * first library tab of the first window is pinned and `canClose()` rejects
 * pinned tabs, while `Zotero_Tabs.close()` itself only rejects tabs with
 * `closable === false` (pinned tabs can still be closed). The VT sidebar
 * shows a close button on every library tab once there are >=2 of them,
 * including the pinned one.
 */
export function canCloseLibraryTab(
  ztabs: _ZoteroTypes.Zotero_Tabs | undefined,
  id: string,
  totalLibraryTabs: number,
): boolean {
  if (totalLibraryTabs < 2 || !id) return false;
  const anyTabs = ztabs as any;
  if (typeof anyTabs?.close !== "function") return false;
  const tabs = anyTabs._tabs as any[] | undefined;
  if (tabs) {
    const tab = tabs.find((t) => String(t.id ?? "") === id);
    if (!tab) return false;
    return tab.closable !== false;
  }
  return true;
}
