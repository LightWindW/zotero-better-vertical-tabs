/**
 * Category color / theme subsystem (extracted from uiRenderer.ts in a later
 * monolith-slimming wave).
 *
 * Owns the runtime dark/light re-theming of already-rendered category wrappers
 * and close-button gradients, plus the matchMedia subscription that replays it
 * on a system theme switch. The initial colors are applied at wrapper creation
 * time in categoryView.ts; this module only re-syncs the existing DOM.
 */

import { dispatchVtEvent } from "../core/events";
import { watchDarkMode } from "./colorUtils";
import { clearItemTypeImageSrc } from "./itemInfoCache";

/**
 * Update all category wrapper backgrounds based on current dark/light mode.
 * Safe to call on any document (main window or reader sandbox).
 */
function applyCategoryColors(doc: Document, isDark: boolean): void {
  const wrappers = doc.querySelectorAll(".vertical-tabs-category");
  wrappers.forEach((wrapper: Element) => {
    const el = wrapper as HTMLElement;
    const light = el.dataset.vtColorLight;
    const dark = el.dataset.vtColorDark;
    if (isDark && dark) {
      el.style.background = dark;
      el.style.borderRadius = "4px";
    } else if (!isDark && light) {
      el.style.background = light;
      el.style.borderRadius = "4px";
    } else {
      el.style.background = "";
      el.style.borderRadius = "";
    }
  });

  // Sync close-button gradient backgrounds for colored categories.
  doc.querySelectorAll(".vertical-tabs-item-close").forEach((btn: Element) => {
    const el = btn as HTMLElement;
    const light = el.dataset.vtColorLight;
    const dark = el.dataset.vtColorDark;
    if (isDark && dark) {
      el.style.setProperty("--vt-close-bg", dark);
    } else if (!isDark && light) {
      el.style.setProperty("--vt-close-bg", light);
    } else {
      el.style.removeProperty("--vt-close-bg");
    }
  });
}

/**
 * Install a matchMedia listener that keeps category colors in sync with
 * the system dark/light mode. Stores cleanup on `doc.__vtDarkModeCleanup`.
 */
export function setupCategoryDarkMode(doc: Document): void {
  const existing = (doc as any).__vtDarkModeCleanup as (() => void) | undefined;
  if (existing) existing();

  const cleanup = watchDarkMode(doc, (isDark) => {
    applyCategoryColors(doc, isDark);
    // Item-type icons are theme-aware: drop the cached srcs and re-render so
    // every row picks up the new theme's icons (tab selection no longer
    // triggers full re-renders, so nothing else would refresh them).
    clearItemTypeImageSrc();
    dispatchVtEvent(doc, "vertical-tabs:data-changed");
  });
  (doc as any).__vtDarkModeCleanup = cleanup;
}

/**
 * Remove the matchMedia listener installed by setupCategoryDarkMode.
 */
export function teardownCategoryDarkMode(doc: Document): void {
  const cleanup = (doc as any).__vtDarkModeCleanup as (() => void) | undefined;
  if (cleanup) {
    cleanup();
    delete (doc as any).__vtDarkModeCleanup;
  }
}
