/**
 * Native HTML5 drag trigger sensitivity.
 *
 * Gecko decides when a mousedown+move gesture becomes a native drag in
 * `EventStateManager::IsOutsideDragThreshold`:
 *   |dx| > thresholdX || |dy| > thresholdY
 * compared in LAYOUT DEVICE (physical) pixels. Without `ui.dragThresholdX/Y`
 * prefs Windows falls back to `GetSystemMetrics(SM_CXDRAG) - 1` (4 - 1 = 3
 * physical px, i.e. >= 4 physical px of movement before `dragstart` fires).
 *
 * Because Gecko compares `|delta| > threshold`, a pref value of 1 triggers on
 * a movement of 2 physical device pixels (`> 1` ⇔ `>= 2`), roughly 1 CSS pixel
 * on a 2x display — matching browser tab strips.
 *
 * Note: `EventStateManager` caches the resolved threshold in a function-local
 * `static int32_t` once per process. Writing the pref as early as possible in
 * `onStartup` (synchronously, before awaiting startup promises) ensures it is
 * read before the first drag of a fresh Zotero process.
 */

export const DRAG_THRESHOLD_PREF_X = "ui.dragThresholdX";
export const DRAG_THRESHOLD_PREF_Y = "ui.dragThresholdY";
export const FAST_DRAG_THRESHOLD_DEVICE_PX = 1;

export interface DragThresholdPrefStore {
  prefHasUserValue(name: string): boolean;
  getIntPref(name: string): number;
  setIntPref(name: string, value: number): void;
  clearUserPref(name: string): void;
}

export interface SavedDragThresholdPref {
  name: string;
  hadUserValue: boolean;
  value: number;
}

let activeSavedPrefs: SavedDragThresholdPref[] | null = null;

export function applyFastDragThresholdPrefs(
  prefs: DragThresholdPrefStore,
  targetValue: number = FAST_DRAG_THRESHOLD_DEVICE_PX,
): SavedDragThresholdPref[] {
  const saved: SavedDragThresholdPref[] = [];
  for (const name of [DRAG_THRESHOLD_PREF_X, DRAG_THRESHOLD_PREF_Y]) {
    saved.push({
      name,
      hadUserValue: prefs.prefHasUserValue(name),
      value: prefs.prefHasUserValue(name) ? prefs.getIntPref(name) : 0,
    });
    prefs.setIntPref(name, targetValue);
  }
  return saved;
}

export function restoreFastDragThresholdPrefs(
  prefs: DragThresholdPrefStore,
  saved: SavedDragThresholdPref[],
): void {
  for (const entry of saved) {
    if (entry.hadUserValue) {
      prefs.setIntPref(entry.name, entry.value);
    } else {
      prefs.clearUserPref(entry.name);
    }
  }
}

function getGeckoPrefStore(): DragThresholdPrefStore | null {
  const prefs = (globalThis as any).Services?.prefs;
  if (!prefs) return null;
  return {
    prefHasUserValue: (name) => prefs.prefHasUserValue(name),
    getIntPref: (name) => prefs.getIntPref(name),
    setIntPref: (name, value) => prefs.setIntPref(name, value),
    clearUserPref: (name) => prefs.clearUserPref(name),
  };
}

/** Idempotent: apply low native drag threshold and remember prior user values. */
export function startFastDragThreshold(): void {
  if (activeSavedPrefs) return;
  const store = getGeckoPrefStore();
  if (!store) return;
  try {
    activeSavedPrefs = applyFastDragThresholdPrefs(store);
  } catch (e) {
    activeSavedPrefs = null;
    Zotero.logError(e instanceof Error ? e : new Error(String(e)));
  }
}

/** Restore prior user values (or clear the override) on plugin shutdown. */
export function stopFastDragThreshold(): void {
  if (!activeSavedPrefs) return;
  const store = getGeckoPrefStore();
  if (!store) return;
  try {
    restoreFastDragThresholdPrefs(store, activeSavedPrefs);
    activeSavedPrefs = null;
  } catch (e) {
    Zotero.logError(e instanceof Error ? e : new Error(String(e)));
  }
}
