import { config } from "../../../package.json";

/** Absolute pref key for the "应用新阴影效果" toggle (default OFF). */
export const LAYERED_SHADOW_PREF = `${config.prefsPrefix}.verticalTabs.applyLayeredShadow`;

/** Root class gating all new four-layer CSS box-shadow overrides. */
export const LAYERED_SHADOW_ROOT_CLASS = "vt-layered-shadow";

/**
 * Whether the new four-layer progressive shadows are enabled.
 * Defaults to `false` (legacy shadows) when unset or outside Zotero (tests).
 */
export function isLayeredShadowEnabled(): boolean {
  try {
    return Zotero.Prefs.get(LAYERED_SHADOW_PREF, true) === true;
  } catch {
    return false;
  }
}

/** Keep `<html>`'s `.vt-layered-shadow` class in sync with the preference. */
export function syncLayeredShadowClass(doc: Document): void {
  const root = doc.documentElement;
  if (!root) return;
  root.classList?.toggle(LAYERED_SHADOW_ROOT_CLASS, isLayeredShadowEnabled());
}
