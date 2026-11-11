/**
 * One-time migration for plugin preferences that older versions wrote to the
 * wrong (double-prefixed) branch.
 *
 * `Zotero.Prefs.get/set(name, global)` treats `name` as an absolute pref name
 * only when `global === true`; with `false`/omitted it prepends
 * `extensions.zotero.`. Older code passed the already-absolute
 * `extensions.zotero.better-vertical-tabs.*` name with `global=false/omitted`,
 * so the value landed in `extensions.zotero.extensions.zotero.*` while the
 * preferences UI binding wrote the real branch. The affected keys are the ones
 * that had no `preference=` binding: tabHeight / pinned / width / categoryColors.
 *
 * Reads have now been switched to the real branch, so this migration copies the
 * last legacy value over once (unless the real branch was already changed by
 * the user after upgrading) and clears the dead branch.
 */
import { config } from "../../../package.json";

interface LegacyPrefMigration {
  /** Pref key relative to `config.prefsPrefix`. */
  key: string;
  /** Install-time default of the real branch (see addon/prefs.js). */
  defaultValue: boolean | string | number;
}

const LEGACY_PREFS: ReadonlyArray<LegacyPrefMigration> = [
  { key: "verticalTabs.tabHeight", defaultValue: "loose" },
  { key: "verticalTabs.pinned", defaultValue: false },
  // `verticalTabs.width` has no prefs.js default in old versions; 260 is the
  // sidebar's DEFAULT_WIDTH at the time this migration was written.
  { key: "verticalTabs.width", defaultValue: 260 },
  { key: "verticalTabs.categoryColors", defaultValue: "" },
];

export function migrateLegacyPluginPrefs(): void {
  for (const { key, defaultValue } of LEGACY_PREFS) {
    const name = `${config.prefsPrefix}.${key}`;
    try {
      const legacy = Zotero.Prefs.get(name, false);
      if (legacy === undefined) continue;
      const current = Zotero.Prefs.get(name, true);
      // Adopt the legacy value only while the real branch still holds the
      // install default: a value the user changed after upgrading must win.
      if (current === undefined || current === defaultValue) {
        Zotero.Prefs.set(name, legacy, true);
      }
      // The legacy branch is dead now; drop it so it cannot mask future reads.
      Zotero.Prefs.clear(name, false);
    } catch (error) {
      Zotero.logError(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
}
