/**
 * Auto-close tabs that haven't been read for a configurable number of days.
 */
import { config } from "../../../package.json";
import { getBoolPref, getIntPref } from "../../utils/prefs";
import { createPeriodicTask } from "./periodicTask";
import { getOpenedPDFs, getSelectedTabId, getZoteroTabs } from "./itemTracker";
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

function closeTab(tabId: string): void {
  const tabs = getZoteroTabs();
  if (!tabs) return;
  try {
    tabs.close(tabId);
  } catch (err) {
    vtLog("closeTab failed: " + String(err));
  }
}

function runAutoClose(): void {
  if (!isEnabled()) return;

  const days = getDays();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const selectedTabId = getSelectedTabId();

  const categorizedTabIds = protectCategorizedTabs()
    ? new Set(getData().categories.flatMap((category) => category.tabIds))
    : null;

  const pdfs = getOpenedPDFs();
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
    closeTab(tabId);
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
