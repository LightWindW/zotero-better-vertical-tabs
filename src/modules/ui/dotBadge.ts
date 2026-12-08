/**
 * Shared implementation for the sidebar "⋯" button badges:
 * the red "new version" dot (`data-vt-update`) and the green
 * "unread features" dot (`data-vt-features`).
 *
 * Both used to duplicate the same init/destroy/apply plumbing; only the CSS
 * attribute, the event list and the on/off predicate differ.
 */

const MORE_BTN_CLASS = "vertical-tabs-more-btn";

export interface DotBadgeOptions {
  /** Attribute set to "1" while the badge is on. */
  attr: string;
  /** Document events that should re-apply the badge. */
  events: readonly string[];
  /** Current on/off state (read from the module that owns the data). */
  isOn: () => boolean;
}

interface BadgeState {
  handler: () => void;
}

export interface DotBadge {
  init(doc: Document): void;
  destroy(doc: Document): void;
  apply(doc: Document): void;
}

export function createDotBadge(options: DotBadgeOptions): DotBadge {
  // Per-instance state: updateBadge and featuresBadge both initialize on the
  // SAME document, so a module-level WeakMap made the second init() see the
  // first badge's entry, early-return and never register its own listeners
  // (the green dot then never refreshed/cleared).
  const states = new WeakMap<Document, BadgeState>();

  const apply = (doc: Document): void => {
    const on = options.isOn();
    for (const button of doc.querySelectorAll<HTMLElement>(
      `.${MORE_BTN_CLASS}`,
    )) {
      if (on) {
        button.setAttribute(options.attr, "1");
      } else {
        button.removeAttribute(options.attr);
      }
    }
  };

  return {
    apply,
    init(doc: Document): void {
      const existing = states.get(doc);
      if (existing) {
        apply(doc);
        return;
      }
      const handler = (): void => apply(doc);
      for (const type of options.events) doc.addEventListener(type, handler);
      states.set(doc, { handler });
      apply(doc);
    },
    destroy(doc: Document): void {
      const state = states.get(doc);
      if (!state) return;
      for (const type of options.events) {
        doc.removeEventListener(type, state.handler);
      }
      states.delete(doc);
    },
  };
}
