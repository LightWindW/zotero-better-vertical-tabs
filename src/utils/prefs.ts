import { config } from "../../package.json";

type PluginPrefsMap = _ZoteroTypes.Prefs["PluginPrefsMap"];

const PREFS_PREFIX = config.prefsPrefix;

/**
 * Get preference value.
 * Wrapper of `Zotero.Prefs.get`.
 * @param key
 */
export function getPref<K extends keyof PluginPrefsMap>(key: K) {
  return Zotero.Prefs.get(`${PREFS_PREFIX}.${key}`, true) as PluginPrefsMap[K];
}

/**
 * Set preference value.
 * Wrapper of `Zotero.Prefs.set`.
 * @param key
 * @param value
 */
export function setPref<K extends keyof PluginPrefsMap>(
  key: K,
  value: PluginPrefsMap[K],
) {
  return Zotero.Prefs.set(`${PREFS_PREFIX}.${key}`, value, true);
}

/**
 * Boolean preference with a fallback value (read through the global branch,
 * i.e. the absolute pref name).
 */
export function getBoolPref(
  key: keyof PluginPrefsMap,
  defaultValue: boolean,
): boolean {
  return (getPref(key) as boolean | undefined) ?? defaultValue;
}

/**
 * Integer preference with a fallback value. Zotero stores int prefs as numbers,
 * but a string form can appear (e.g. after a manual prefs.js edit), so both are
 * accepted.
 */
export function getIntPref(
  key: keyof PluginPrefsMap,
  defaultValue: number,
): number {
  const raw = getPref(key);
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const parsed = parseInt(raw, 10);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return defaultValue;
}
