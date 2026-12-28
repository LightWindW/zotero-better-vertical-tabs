/**
 * Periodically release PDF reader resources for tabs that haven't been read
 * recently, while keeping the native Zotero tab alive.
 */
import { config } from "../../../package.json";
import { getBoolPref, getIntPref } from "../../utils/prefs";
import { createPeriodicTask } from "./periodicTask";
import {
  getMainWindows,
  getOpenedPDFs,
  getSelectedTabId,
} from "./itemTracker";
import {
  isReaderLoaded,
  isReaderReleased,
  releaseReaderForTab,
} from "./readerRelease";

const PREF_NAMESPACE = config.prefsPrefix;
const CHECK_INTERVAL_MS = 60 * 1000; // 1 minute

export function isReleaseReaderEnabled(): boolean {
  return getBoolPref("verticalTabs.releaseReaderEnabled", false);
}

export function getReleaseReaderMinutes(): number {
  const minutes = getIntPref("verticalTabs.releaseReaderMinutes", 30);
  return Math.max(1, Math.min(1440, minutes));
}

export function runReaderRelease(): void {
  if (!isReleaseReaderEnabled()) return;

  const minutes = getReleaseReaderMinutes();
  const cutoff = Date.now() - minutes * 60 * 1000;

  for (const win of getMainWindows()) {
    const doc = win.document;
    const selectedTabId = getSelectedTabId(doc);
    const pdfs = getOpenedPDFs(doc);
    for (const pdf of pdfs) {
      if (!pdf.tabId) continue;
      if (pdf.tabId === selectedTabId) continue;
      if (!pdf.type?.startsWith("reader")) continue;
      if (isReaderReleased(pdf.tabId)) continue;
      if (!isReaderLoaded(pdf.tabId)) continue;
      if (pdf.openedAt >= cutoff) continue;

      releaseReaderForTab(pdf.tabId);
    }
  }
}

const task = createPeriodicTask({
  enabledPref: `${PREF_NAMESPACE}.verticalTabs.releaseReaderEnabled`,
  rerunPrefs: [`${PREF_NAMESPACE}.verticalTabs.releaseReaderMinutes`],
  intervalMs: CHECK_INTERVAL_MS,
  isEnabled: isReleaseReaderEnabled,
  run: runReaderRelease,
});

export function initReaderReleaseTimer(): void {
  task.init();
}

export function destroyReaderReleaseTimer(): void {
  task.destroy();
}
