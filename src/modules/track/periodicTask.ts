/**
 * Generic periodic maintenance task.
 *
 * Auto-close (`autoClose.ts`) and reader release (`readerReleaseTimer.ts`) used
 * to duplicate the same skeleton: a pref-gated `setInterval`, one "enable"
 * pref observer that re-runs the task and starts/stops the interval, and
 * further pref observers that re-run the task immediately. This factory keeps
 * that exact enable/run/teardown semantics in one place; the callers only pass
 * their pref names, interval and run function.
 *
 * All observers are registered with `global = true` (absolute pref names), the
 * same flag the previous per-module implementations used.
 */

export interface PeriodicTaskOptions {
  /** Absolute pref name of the enable switch. */
  enabledPref: string;
  /** Absolute pref names whose change re-runs the task immediately. */
  rerunPrefs: string[];
  intervalMs: number;
  isEnabled: () => boolean;
  run: () => void;
}

export interface PeriodicTaskHandle {
  init(): void;
  destroy(): void;
}

export function createPeriodicTask(
  options: PeriodicTaskOptions,
): PeriodicTaskHandle {
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let enabledObserverID: symbol | null = null;
  const rerunObserverIDs: Array<symbol | null> = [];

  function startTimer(): void {
    stopTimer();
    intervalId = setInterval(() => options.run(), options.intervalMs);
  }

  function stopTimer(): void {
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  }

  function updateTimerState(): void {
    if (options.isEnabled()) {
      startTimer();
    } else {
      stopTimer();
    }
  }

  return {
    init(): void {
      // Initial run + interval on startup (per-window init calls are idempotent
      // for the observers, but the immediate run/restart is preserved).
      if (options.isEnabled()) {
        options.run();
        startTimer();
      }

      if (!enabledObserverID) {
        enabledObserverID = Zotero.Prefs.registerObserver(
          options.enabledPref,
          () => {
            if (options.isEnabled()) options.run();
            updateTimerState();
          },
          true,
        );
      }

      options.rerunPrefs.forEach((pref, index) => {
        if (rerunObserverIDs[index]) return;
        rerunObserverIDs[index] = Zotero.Prefs.registerObserver(
          pref,
          () => {
            if (options.isEnabled()) options.run();
          },
          true,
        );
      });
    },

    destroy(): void {
      stopTimer();
      if (enabledObserverID) {
        Zotero.Prefs.unregisterObserver(enabledObserverID);
        enabledObserverID = null;
      }
      options.rerunPrefs.forEach((_pref, index) => {
        const id = rerunObserverIDs[index];
        if (!id) return;
        Zotero.Prefs.unregisterObserver(id);
        rerunObserverIDs[index] = null;
      });
    },
  };
}
