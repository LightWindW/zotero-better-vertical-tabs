import { config } from "../../package.json";
import { getPref, setPref } from "../utils/prefs";
import { dispatchVtEvent } from "../modules/core/events";
import { initPrefsVersionUI } from "../modules/prefs/index";
import { openSubtitleDialog } from "../modules/prefs/subtitle/index";
import {
  applyTabHeightToAllWindows,
  getTabHeightValue,
  type TabHeight,
} from "../modules/render/tabHeight";
import { clearSavedCategories } from "../modules/save/savedCategoryStore";
import { promptDeleteAllSavedWindows } from "../modules/track/closedWindowRestore";
import {
  createDefaultData,
  getDataFilePathForReset,
} from "../modules/track/dataStore";
import { clearCardFigures } from "../modules/ui/cardFigure";
import { initSyncPreferencesUI } from "../modules/sync/syncPreferences";

export async function registerPrefsScripts(_window: Window) {
  // This function is called when the prefs window is opened
  // See addon/content/preferences.xhtml onload
  addon.data.prefs = {
    window: _window,
  };
  // Drop the reference when the preferences window closes: a strong ref to the
  // whole XUL document would otherwise stay reachable until the next open or a
  // plugin reload.
  _window.addEventListener(
    "unload",
    () => {
      if (addon.data.prefs?.window === _window) {
        addon.data.prefs = undefined;
      }
    },
    { once: true },
  );
  bindPrefEvents();
  initPrefsVersionUI(_window);
  bindSubtitleDialogButton(_window);
  initSyncPreferencesUI(_window);
}

/** 「自定义副标题」按钮 → 打开弹窗（弹窗自身负责持久化与广播）。 */
function bindSubtitleDialogButton(win: Window): void {
  const button = win.document?.getElementById(
    `${config.addonRef}-custom-subtitle`,
  );
  if (!button) return;
  button.addEventListener("click", () => openSubtitleDialog(win));
}

function bindPrefEvents() {
  // The XUL `preference="..."` attributes in preferences.xhtml already write the
  // real pref branch for: enabled, showExtra, enableBlur, autoExpandEmbedded,
  // applyExpandCollapseAnimation, releaseReaderEnabled, autoCloseEnabled and
  // protectCategorizedTabs. Their duplicated manual handlers (which wrote the
  // double-prefixed ghost branch) were removed — do NOT re-add them; the
  // observers in lazyInit.ts / autoClose.ts / readerReleaseTimer.ts now watch the
  // real branch instead.
  // Kept handlers below add behaviour the binding cannot: an immediate re-render
  // (reader indicator), value clamping (minutes/days), layout apply (tab height)
  // and the CSV aggregation (category colors).

  // showReaderLoadedIndicator checkbox
  const showReaderLoadedIndicatorCheckbox =
    addon.data.prefs!.window.document?.querySelector(
      `#zotero-prefpane-${config.addonRef}-show-reader-loaded-indicator`,
    );
  if (showReaderLoadedIndicatorCheckbox) {
    showReaderLoadedIndicatorCheckbox.addEventListener(
      "command",
      (e: Event) => {
        setPref(
          "verticalTabs.showReaderLoadedIndicator",
          (e.target as XUL.Checkbox).checked,
        );
        // Re-render VT sidebars so the indicator visibility updates immediately.
        for (const win of Zotero.getMainWindows()) {
          dispatchVtEvent(win.document, "vertical-tabs:data-changed");
        }
      },
    );
  }

  // releaseReaderMinutes input: clamp to 1-1440 and set pref
  const releaseReaderMinutesInput =
    addon.data.prefs!.window.document?.getElementById(
      `${config.addonRef}-release-reader-minutes`,
    ) as HTMLInputElement | null;
  if (releaseReaderMinutesInput) {
    releaseReaderMinutesInput.addEventListener("change", () => {
      let minutes = parseInt(releaseReaderMinutesInput.value, 10);
      if (Number.isNaN(minutes)) minutes = 30;
      minutes = Math.max(1, Math.min(1440, minutes));
      releaseReaderMinutesInput.value = String(minutes);
      setPref("verticalTabs.releaseReaderMinutes", minutes);
    });
  }

  // autoCloseDays input: clamp to 1-365 and set pref
  const autoCloseDaysInput = addon.data.prefs!.window.document?.getElementById(
    `${config.addonRef}-auto-close-days`,
  ) as HTMLInputElement | null;
  if (autoCloseDaysInput) {
    autoCloseDaysInput.addEventListener("change", () => {
      let days = parseInt(autoCloseDaysInput.value, 10);
      if (Number.isNaN(days)) days = 7;
      days = Math.max(1, Math.min(365, days));
      autoCloseDaysInput.value = String(days);
      setPref("verticalTabs.autoCloseDays", days);
    });
  }

  // Tab height dropdown: set pref and immediately update all VT sidebars.
  const tabHeightMenulist = addon.data.prefs!.window.document?.getElementById(
    `zotero-prefpane-${config.addonRef}-tab-height`,
  ) as XUL.MenuList | null;
  if (tabHeightMenulist) {
    tabHeightMenulist.value = getTabHeightValue();
    tabHeightMenulist.addEventListener("command", () => {
      const value = tabHeightMenulist.value as TabHeight;
      setPref("verticalTabs.tabHeight", value);
      applyTabHeightToAllWindows(value);
    });
  }

  // Category color inputs (2-6)
  const savedColors = getPref("verticalTabs.categoryColors");
  const colorInputs: HTMLInputElement[] = [];
  for (let i = 2; i <= 6; i++) {
    const input = addon.data.prefs!.window.document?.getElementById(
      `${config.addonRef}-cat-color-${i}`,
    ) as HTMLInputElement | null;
    if (input) {
      // Load saved value
      if (savedColors) {
        const parts = savedColors.split(",").map((s) => s.trim());
        if (parts[i - 2]) input.value = parts[i - 2];
      }
      input.addEventListener("change", () => {
        colorInputs[i - 2] = input;
        const values = colorInputs.map((inp) => inp?.value || "").join(",");
        if (values.split(",").filter(Boolean).length === 5) {
          setPref("verticalTabs.categoryColors", values);
        }
      });
      colorInputs[i - 2] = input;
    }
  }

  // Clear VT data button
  const clearBtn = addon.data.prefs!.window.document?.getElementById(
    `${config.addonRef}-clear-vt-data`,
  ) as HTMLButtonElement | null;
  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      try {
        // Use the data layer's own default object + path so the reset file can
        // never drift from what `loadData()` expects (it used to duplicate a
        // partial default without `lastReadTimes`).
        await IOUtils.writeUTF8(
          getDataFilePathForReset(),
          JSON.stringify(createDefaultData(), null, 2),
        );

        // Force reload VT data from JSON
        for (const win of Zotero.getMainWindows()) {
          dispatchVtEvent(win.document, "vertical-tabs:force-reload");
        }
      } catch {
        // ignore
      }
    });
  }

  const clearCardFiguresBtn = addon.data.prefs!.window.document?.getElementById(
    `${config.addonRef}-clear-card-figures`,
  ) as HTMLButtonElement | null;
  if (clearCardFiguresBtn) {
    clearCardFiguresBtn.addEventListener("click", async () => {
      try {
        await clearCardFigures();
        for (const win of Zotero.getMainWindows()) {
          dispatchVtEvent(win.document, "vertical-tabs:card-figures-cleared");
        }
      } catch (error) {
        ztoolkit.log("Failed to clear card figures:", error);
      }
    });
  }

  // Delete saved categories button
  const deleteSavedBtn = addon.data.prefs!.window.document?.getElementById(
    `${config.addonRef}-delete-saved-categories`,
  ) as HTMLButtonElement | null;
  if (deleteSavedBtn) {
    deleteSavedBtn.addEventListener("click", async () => {
      try {
        await clearSavedCategories();
      } catch {
        // ignore
      }
    });
  }

  const deleteSavedWindowsBtn = addon.data.prefs!.window.document?.getElementById(
    `${config.addonRef}-delete-saved-windows`,
  ) as HTMLButtonElement | null;
  if (deleteSavedWindowsBtn) {
    deleteSavedWindowsBtn.addEventListener("click", () => {
      void promptDeleteAllSavedWindows(addon.data.prefs!.window).catch(
        (error) => {
          ztoolkit.log("Failed to delete saved windows:", error);
        },
      );
    });
  }
}
