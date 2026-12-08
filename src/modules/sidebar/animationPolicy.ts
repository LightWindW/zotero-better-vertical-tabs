/**
 * Sidebar expand/collapse animation policy.
 *
 * `verticalTabs.applyExpandCollapseAnimation` is the single gate for every
 * sidebar expand/collapse transition: embedded automatic expansion, normal
 * hover expansion, manual (pin-button) expansion and the minimal/compact
 * strip. Keep the decision pure so the gating matrix stays testable.
 *
 * Regression: the gate used to be `!embeddedAutoExpansion || prefEnabled`,
 * which ignored the preference in normal hover/manual/minimal mode and made
 * the preference look like it only controlled automatic expansion.
 */

export interface SidebarAnimationContext {
  /** `verticalTabs.applyExpandCollapseAnimation`. */
  prefEnabled: boolean;
  /** autoExpand + autoExpandEmbedded (embedded automatic expansion). */
  embeddedAutoExpansion: boolean;
  /** `verticalTabs.autoExpand` (hover expands the collapsed strip). */
  autoExpand: boolean;
  /** `verticalTabs.compactStrip` (20px minimal strip). */
  compactStrip: boolean;
}

export function shouldAnimateSidebarTransition(
  context: SidebarAnimationContext,
): boolean {
  // The expand mode must not matter: disabling the preference settles every
  // expand/collapse immediately.
  return context.prefEnabled;
}
