/**
 * Shared modal shell for the VT full-screen dialogs (help / import category /
 * new features).
 *
 * Each dialog used to re-implement the same five pieces:
 * 1. the full-window overlay (fixed inset:0, dimmed backdrop, centered card),
 * 2. the centered dialog card styled by popupStyleUtils.getDialogStyleSheet(),
 * 3. the header row (title / optional favicon / optional ✕ button),
 * 4. the content area,
 * 5. the leave sequence (leaving class + animationend + 300ms fallback +
 *    dialogOpen guard released only when no newer layer is open).
 *
 * The shell keeps every dialog's EXISTING CSS hooks: the overlay id, the
 * dialog card class, the header/close/content classes and the overlay's
 * `${className}-leaving` class are supplied by the caller, so render/styles.ts
 * and addon/content/preferences.css keep working unchanged. Only the wiring is
 * shared.
 */

import { getString } from "../../utils/locale";
import { isDarkMode } from "../render/colorUtils";
import { createEl } from "../render/dom";
import { getDialogStyleSheet } from "../render/popupStyleUtils";
import { setDialogOpen } from "../sidebar/sidebar";

/** Both existing leave animations run 0.15s; this covers a lost animationend. */
const CLOSE_FALLBACK_MS = 300;

export interface ModalThemeColors {
  text: string;
  muted: string;
  border: string;
}

/** Shared dialog colors: card text / muted text / header+divider border. */
export function getModalThemeColors(doc: Document): ModalThemeColors {
  const dark = isDarkMode(doc);
  return {
    text: dark ? "#eee" : "#333",
    muted: dark ? "#aaa" : "#6C6C6C",
    border: dark
      ? "1px solid rgba(85, 85, 85, 0.5)"
      : "1px solid rgba(182, 182, 182, 0.5)",
  };
}

export interface ModalShellOptions {
  /** Existing overlay element id (CSS hooks + newer-layer lookups). */
  id: string;
  /**
   * Existing CSS class of the centered dialog card. The overlay's leave
   * animation is `${className}-leaving` — that is the class the existing
   * stylesheet keyframes are bound to.
   */
  className: string;
  /** Header title text; also the dialog card's aria-label. */
  label: string;
  /** Dialog max width / max height / min width (inline CSS). */
  maxWidth?: string;
  maxHeight?: string;
  minWidth?: string;
  /** Existing CSS class of the header row (omitted → class-less header). */
  headerClassName?: string;
  /** Existing CSS class of the ✕ button (omitted → class-less button). */
  closeClassName?: string;
  /** Existing CSS class of the content area (omitted → class-less content). */
  contentClassName?: string;
  /** aria-label / title of the ✕ button; defaults to the shared close label. */
  closeLabel?: string;
  /** Render the header ✕ button (default true; the import dialog has none). */
  showCloseButton?: boolean;
  /** Header favicon URL. */
  iconSrc?: string;
  /** Extra inline css appended to the dialog card. */
  dialogCss?: string;
  /** Inline css of the content area. */
  contentCss?: string;
  /** Called by the ✕ button and a backdrop click. The caller wires this to
   * its close wrapper, which also detaches the document-level Esc listener. */
  onRequestClose?: () => void;
}

export interface ModalShell {
  overlay: HTMLElement;
  dialog: HTMLElement;
  header: HTMLElement;
  content: HTMLElement;
  closeBtn: HTMLButtonElement | null;
}

interface ModalShellMeta {
  id: string;
  leavingClassName: string;
}

/**
 * Kept off the DOM: closeModal needs the leave class but the overlay must not
 * carry extra attributes that could affect existing CSS selectors.
 */
const shellMeta = new WeakMap<HTMLElement, ModalShellMeta>();

/**
 * Build the shared parts of a modal dialog. The caller fills `content`, then
 * appends `overlay` to the document itself (the import dialog awaits its data
 * before creating the shell, so the shell must not append on its own).
 */
export function createModalShell(
  doc: Document,
  options: ModalShellOptions,
): ModalShell {
  const colors = getModalThemeColors(doc);

  const overlay = createEl(doc, "div");
  overlay.id = options.id;
  overlay.style.cssText = `
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.3);
    z-index: 100001;
    display: flex;
    align-items: center;
    justify-content: center;
  `;

  const dialog = createEl(doc, "div");
  dialog.className = options.className;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-label", options.label);
  let dialogCss = getDialogStyleSheet(doc);
  if (options.minWidth) dialogCss += `\nmin-width: ${options.minWidth};`;
  if (options.maxWidth) dialogCss += `\nmax-width: ${options.maxWidth};`;
  if (options.maxHeight) dialogCss += `\nmax-height: ${options.maxHeight};`;
  if (options.dialogCss) dialogCss += `\n${options.dialogCss}`;
  dialog.style.cssText = dialogCss;

  const header = createEl(doc, "div");
  if (options.headerClassName) header.className = options.headerClassName;
  header.style.cssText = `
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    font-size: 15px;
    font-weight: 600;
    border-bottom: ${colors.border};
    color: ${colors.text};
  `;

  if (options.iconSrc) {
    const icon = createEl(doc, "img") as HTMLImageElement;
    icon.src = options.iconSrc;
    icon.alt = "";
    icon.style.cssText = `
      width: 18px;
      height: 18px;
      margin-right: 8px;
      flex-shrink: 0;
    `;
    header.appendChild(icon);
  }

  const title = createEl(doc, "span");
  title.textContent = options.label;
  header.appendChild(title);

  let closeBtn: HTMLButtonElement | null = null;
  if (options.showCloseButton !== false) {
    const button = createEl(doc, "button") as HTMLButtonElement;
    if (options.closeClassName) button.className = options.closeClassName;
    const closeLabel = options.closeLabel ?? getString("dialog-close");
    button.setAttribute("aria-label", closeLabel);
    button.title = closeLabel;
    button.textContent = "×";
    button.style.cssText = `
      -moz-appearance: none;
      appearance: none;
      background: transparent;
      border: 0;
      cursor: pointer;
      padding: 4px;
      border-radius: 4px;
      font-size: 18px;
      line-height: 1;
      color: ${colors.muted};
    `;
    button.addEventListener("mouseenter", () => {
      button.style.background =
        "var(--material-button-hover, rgba(0, 0, 0, 0.06))";
    });
    button.addEventListener("mouseleave", () => {
      button.style.background = "transparent";
    });
    if (options.onRequestClose) {
      button.addEventListener("click", () => options.onRequestClose?.());
    }
    header.appendChild(button);
    closeBtn = button;
  }

  dialog.appendChild(header);

  const content = createEl(doc, "div");
  if (options.contentClassName) content.className = options.contentClassName;
  if (options.contentCss) content.style.cssText = options.contentCss;
  dialog.appendChild(content);

  overlay.appendChild(dialog);
  shellMeta.set(overlay, {
    id: options.id,
    leavingClassName: `${options.className}-leaving`,
  });

  overlay.addEventListener("click", (event) => {
    if (event.target !== overlay) return;
    options.onRequestClose?.();
  });

  return { overlay, dialog, header, content, closeBtn };
}

export interface CloseModalOptions {
  doc: Document;
  /** The specific overlay layer to close (features dialog passes its latest). */
  overlay: HTMLElement;
  /** Overlay id, used for the default "newer layer already open" test. */
  id: string;
  /** Run before the leave animation starts (e.g. detach document listeners). */
  onClosed?: () => void;
  /** Run exactly once after the overlay has been removed. */
  onDone?: () => void;
  /**
   * "A newer layer of this dialog is still open" test. Defaults to
   * `!!doc.getElementById(id)` checked AFTER this overlay is removed, which is
   * the original help/import semantics. The features dialog passes its
   * hasActiveOverlay() so a merely-leaving layer does not count.
   */
  hasNewerLayer?: (doc: Document) => boolean;
}

/**
 * Play the dialog's existing leave animation, then remove the overlay and
 * release the dialogOpen guard exactly once. Idempotent: a second close while
 * the leave animation runs is a no-op.
 */
export function closeModal(options: CloseModalOptions): void {
  const { doc, overlay, id } = options;
  const meta = shellMeta.get(overlay);
  const leavingClassName = meta?.leavingClassName;
  if (!leavingClassName) return;
  if (overlay.classList.contains(leavingClassName)) return;

  options.onClosed?.();
  overlay.classList.add(leavingClassName);

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    overlay.removeEventListener("animationend", onLeaveEnd);
    if (overlay.isConnected) overlay.remove();
    options.onDone?.();
    // A newer layer may have been opened while this one was leaving (rapid
    // close→reopen); do not release the sidebar guard it relies on.
    const newerOpen = options.hasNewerLayer
      ? options.hasNewerLayer(doc)
      : !!doc.getElementById(id);
    if (!newerOpen) setDialogOpen(doc, false);
  };
  const onLeaveEnd = (event: AnimationEvent): void => {
    if (event.target !== overlay) return;
    finish();
  };
  overlay.addEventListener("animationend", onLeaveEnd);
  // Some contexts (e.g. no matching keyframes) never fire animationend; the
  // timeout guarantees the overlay and the dialogOpen guard are cleaned up.
  doc.defaultView?.setTimeout(finish, CLOSE_FALLBACK_MS);
}
