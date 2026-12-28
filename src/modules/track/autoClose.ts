/**
 * Auto-close tabs that haven't been read for a configurable number of days.
 */
import { config } from "../../../package.json";
import { getBoolPref, getIntPref } from "../../utils/prefs";
import { createPeriodicTask } from "./periodicTask";
import {
  getMainWindows,
  getOpenedPDFs,
  getSelectedTabId,
  getZoteroTabs,
} from "./itemTracker";
import { getData } from "./categoryManager";

const PREF_NAMESPACE = config.prefsPrefix;
const CHECK_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

function vtLog(msg: string): void {
  Zotero.logError(new Error("[BVT-autoClose] " + msg));
}

function isEnabled(): boolean {
  return getBoolPref("verticalTabs.autoCloseEnabled", false);
}

function getDays(): number {
  const days = getIntPref("verticalTabs.autoCloseDays", 7);
  return Math.max(1, Math.min(365, days));
}

function protectCategorizedTabs(): boolean {
  return getBoolPref("verticalTabs.protectCategorizedTabs", true);
}

function closeTab(tabId: string, doc: Document): void {
  const tabs = getZoteroTabs(doc);
  if (!tabs) return;
  try {
    tabs.close(tabId);
  } catch (err) {
    vtLog("closeTab failed: " + String(err));
  }
}

function runAutoCloseForWindow(doc: Document): void {
  const days = getDays();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const selectedTabId = getSelectedTabId(doc);

  const categorizedTabIds = protectCategorizedTabs()
    ? new Set(getData(doc).categories.flatMap((category) => category.tabIds))
    : null;

  const pdfs = getOpenedPDFs(doc);
  const toClose: string[] = [];
  for (const pdf of pdfs) {
    if (!pdf.tabId) continue;
    if (pdf.tabId === selectedTabId) continue;
    if (categorizedTabIds?.has(pdf.tabId)) continue;
    if (pdf.openedAt < cutoff) {
      toClose.push(pdf.tabId);
    }
  }

  if (toClose.length === 0) return;

  vtLog(`auto-closing ${toClose.length} tab(s) older than ${days} day(s)`);
  for (const tabId of toClose) {
    closeTab(tabId, doc);
  }
}

function runAutoClose(): void {
  if (!isEnabled()) return;
  for (const win of getMainWindows()) {
    runAutoCloseForWindow(win.document);
  }
}

const task = createPeriodicTask({
  enabledPref: `${PREF_NAMESPACE}.verticalTabs.autoCloseEnabled`,
  rerunPrefs: [
    `${PREF_NAMESPACE}.verticalTabs.autoCloseDays`,
    `${PREF_NAMESPACE}.verticalTabs.protectCategorizedTabs`,
  ],
  intervalMs: CHECK_INTERVAL_MS,
  isEnabled,
  run: runAutoClose,
});

export function initAutoClose(): void {
  task.init();
}

export function destroyAutoClose(): void {
  task.destroy();
}
