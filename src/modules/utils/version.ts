/**
 * Version helpers shared by update check, changelog and feature notes.
 *
 * `Zotero.Utilities.semverCompare` throws on malformed versions; every caller
 * used to repeat the same try/catch + fallback, so the semantics live here.
 */

/** Compare `a` with `b`; `null` when either side is not a valid version. */
export function compareVersion(a: string, b: string): number | null {
  try {
    return Zotero.Utilities.semverCompare(a, b);
  } catch {
    return null;
  }
}

/** Descending (newest first) comparator with a lexical fallback for junk. */
export function compareVersionDesc(a: string, b: string): number {
  const result = compareVersion(b, a);
  return result === null ? b.localeCompare(a) : result;
}

/** Strip the leading `v` (GitHub tags) and surrounding whitespace. */
export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, "");
}

/** True when `candidate` is a valid version strictly newer than `current`. */
export function isVersionNewer(candidate: string, current: string): boolean {
  const result = compareVersion(candidate, current);
  return result !== null && result > 0;
}
