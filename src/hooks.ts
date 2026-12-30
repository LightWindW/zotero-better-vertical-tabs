import { getString, initLocale } from "./utils/locale";
import { registerPrefsScripts } from "./modules/preferenceScript";
import { createZToolkit } from "./utils/ztoolkit";

import { destroyVerticalTabs, initVerticalTabs } from "./modules/core";
import { migrateLegacyPluginPrefs } from "./modules/core/prefMigration";
import { applyNativeTabBarVisibility } from "./modules/sidebar/nativeTabBarToggle";
import { restorePaneAfterReload } from "./modules/update/keepPane";
import { captureStartupSessionSnapshot } from "./modules/track/windowSessionOrder";
import { getWindowLayoutSnapshot } from "./modules/track/categoryManager";
import {
  recordClosedWindowOnUnload,
  restoreClosedWindowsAtStartup,
} from "./modules/track/closedWindowRestore";
import {
  flushSyncBeforeClose,
  registerSyncShutdown,
  unregisterSyncShutdown,
} from "./modules/sync/syncService";
import {
  startFastDragThreshold,
  stopFastDragThreshold,
} from "./modules/drag/dragThreshold";

/** Hide/restore native tab bar without letting layout sync errors abort startup. */
function applyNativeTabBarVisibilitySafely(win: Window): void {
  try {
    applyNativeTabBarVisibility(win.document);
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }
}

async function onStartup() {
  // Must run synchronously before the first `await`: Gecko caches the native
  // drag threshold statically on first drag gesture in the process.
  startFastDragThreshold();

  // Hot reload (especially while Zotero is starting) restores the native tab
  // strip in onShutdown. Re-apply the persisted visibility SYNCHRONOUSLY before
  // waiting on Zotero's initialization/uiReady promises, so the strip does not
  // flash back and stay visible during async startup work.
  for (const win of Zotero.getMainWindows()) {
    applyNativeTabBarVisibilitySafely(win);
  }

  await Promise.all([
    Zotero.initializationPromise,
    Zotero.unlockPromise,
    Zotero.uiReadyPromise,
  ]);

  // Re-assert once Zotero's UI is ready (React may have mounted/replaced the
  // title bar while we were awaiting initialization).
  for (const win of Zotero.getMainWindows()) {
    applyNativeTabBarVisibilitySafely(win);
  }

  initLocale();
  registerSyncShutdown();

  // Older builds wrote tabHeight/pinned/width/categoryColors to the wrong
  // (double-prefixed) pref branch. Move those values to the real branch before
  // any sidebar/preferences code reads them.
  migrateLegacyPluginPrefs();

  // 如果是「一键更新」触发的热重载，把首选项窗口拉回本插件面板（须在 register 前）。
  restorePaneAfterReload();

  // Register the preferences pane — REQUIRED for Zotero 8/9 to show the pane
  Zotero.PreferencePanes.register({
    pluginID: addon.data.config.addonID,
    id: addon.data.config.addonID,
    src: rootURI + "content/preferences.xhtml",
    label: getString("prefs-title"),
    image: `chrome://${addon.data.config.addonRef}/content/icons/favicon.png`,
    stylesheets: [rootURI + "content/preferences.css"],
  });

  await Promise.all(
    Zotero.getMainWindows().map((win) => onMainWindowLoad(win)),
  );

  // Reopen windows that the user closed manually (×) before quitting Zotero,
  // after Zotero's native session restore of open windows has settled.
  restoreClosedWindowsAtStartup();

  addon.data.initialized = true;
}

async function onMainWindowLoad(win: _ZoteroTypes.MainWindow): Promise<void> {
  // Apply native tab bar visibility immediately — never wait for the 500ms
  // VT init timer (or the async PDF/category init inside it).
  applyNativeTabBarVisibilitySafely(win);
  addon.data.ztoolkit = createZToolkit();
  // Snapshot session restore list synchronously before async restore/save runs.
  captureStartupSessionSnapshot();

  // Use setTimeout to defer VT init — gives Zotero DOM time to settle
  // and prevents any VT errors from blocking the rest of window load
  setTimeout(async () => {
    try {
      await initVerticalTabs(win);
    } catch (error) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }, 500);
}

async function onMainWindowUnload(win: Window): Promise<void> {
  // Zotero's destroy() notifies onMainWindowUnload right before
  // Zotero_Tabs.closeAll(), and bootstrap's async hook notification is NOT
  // awaited by Zotero. Do ALL per-window teardown synchronously right now
  // (before closeAll() fires tab-close events or the document starts dying),
  // never after an `await`.
  let closedWindowSave = Promise.resolve();
  try {
    closedWindowSave = recordClosedWindowOnUnload(
      win,
      getWindowLayoutSnapshot(win.document),
    );
  } catch {
    closedWindowSave = Promise.resolve();
  }
  try {
    // Window is being destroyed: detach BVT listeners/timers only, NEVER mutate
    // its DOM or restore native tab bar layout mid ZoteroPane.destroy().
    destroyVerticalTabs(win, { windowClosing: true });
  } catch (error) {
    Zotero.logError(error instanceof Error ? error : new Error(String(error)));
  }

  // Other main windows are still alive (Zotero removes `win` from
  // Zotero.getMainWindows() before calling this hook). A single window closing
  // must NEVER tear down global plugin state shared by the survivors:
  // - ztoolkit.unregisterAll() used to remove every UI.createElement node in
  //   its shared cache — including the OTHER windows' sidebar DOM;
  // - flushSyncBeforeClose() stops global sync polling for surviving windows.
  // Both are reserved for onShutdown() (or the last window unloading).
  const otherWindows = Zotero.getMainWindows().filter((w) => w !== win);
  if (otherWindows.length > 0) {
    void closedWindowSave.catch(() => {});
    return;
  }

  await Promise.allSettled([closedWindowSave, flushSyncBeforeClose()]);
  addon.data.dialog?.window?.close();
}

async function onShutdown(): Promise<void> {
  stopFastDragThreshold();
  await flushSyncBeforeClose();
  unregisterSyncShutdown();
  for (const win of Zotero.getMainWindows()) {
    destroyVerticalTabs(win);
  }
  ztoolkit.unregisterAll();
  addon.data.dialog?.window?.close();
  addon.data.alive = false;
  // @ts-expect-error - Plugin instance is not typed
  delete Zotero[addon.data.config.addonInstance];
}

async function onPrefsEvent(type: string, data: { [key: string]: any }) {
  switch (type) {
    case "load":
      registerPrefsScripts(data.window);
      break;
    default:
      return;
  }
}

export default {
  onStartup,
  onShutdown,
  onMainWindowLoad,
  onMainWindowUnload,
  onPrefsEvent,
};
