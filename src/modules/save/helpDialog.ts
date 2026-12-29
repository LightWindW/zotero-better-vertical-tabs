import { getString } from "../../utils/locale";
import { config } from "../../../package.json";
import { createEl } from "../render/dom";
import { setDialogOpen } from "../sidebar/sidebar";
import {
  closeModal,
  createModalShell,
  getModalThemeColors,
} from "../ui/modalShell";

const OVERLAY_ID = "vt-help-dialog-overlay";
// WeakMap: a closed main window's Document must not be kept alive by this map
// (a strong Map kept every window that ever opened help alive until reload).
const escListeners = new WeakMap<Document, (e: KeyboardEvent) => void>();

const HELP_SECTIONS = [
  {
    titleKey: "vertical-tabs-help-section-1-title",
    contentKey: "vertical-tabs-help-section-1-content",
  },
  {
    titleKey: "vertical-tabs-help-section-2-title",
    contentKey: "vertical-tabs-help-section-2-content",
  },
  {
    titleKey: "vertical-tabs-help-section-3-title",
    contentKey: "vertical-tabs-help-section-3-content",
  },
  {
    titleKey: "vertical-tabs-help-section-4-title",
    contentKey: "vertical-tabs-help-section-4-content",
  },
  {
    titleKey: "vertical-tabs-help-section-5-title",
    contentKey: "vertical-tabs-help-section-5-content",
  },
  {
    titleKey: "vertical-tabs-help-section-6-title",
    contentKey: "vertical-tabs-help-section-6-content",
  },
  {
    titleKey: "vertical-tabs-help-section-7-title",
    contentKey: "vertical-tabs-help-section-7-content",
  },
] as const;

function detachEscListener(doc: Document): void {
  const escListener = escListeners.get(doc);
  if (!escListener) return;
  doc.removeEventListener("keydown", escListener, true);
  escListeners.delete(doc);
}

export function closeHelpDialog(doc: Document): void {
  const overlay = doc.getElementById(OVERLAY_ID) as HTMLElement | null;
  if (!overlay) return;
  closeModal({
    doc,
    overlay,
    id: OVERLAY_ID,
    // The Esc listener belongs to this dialog layer, so it must go away with it.
    onClosed: () => detachEscListener(doc),
  });
}

export function showHelpDialog(doc: Document): void {
  closeHelpDialog(doc);
  setDialogOpen(doc, true);

  const colors = getModalThemeColors(doc);
  const shell = createModalShell(doc, {
    id: OVERLAY_ID,
    className: "vt-help-dialog",
    label: getString("vertical-tabs-help-dialog-title"),
    headerClassName: "vt-help-dialog-header",
    closeClassName: "vt-help-dialog-close",
    contentClassName: "vt-help-dialog-content",
    iconSrc: `chrome://${config.addonRef}/content/icons/favicon.png`,
    contentCss: `
      padding: 16px 20px;
      overflow-y: auto;
      flex: 1;
      max-height: 60vh;
      color: ${colors.text};
    `,
    onRequestClose: () => closeHelpDialog(doc),
  });

  for (let i = 0; i < HELP_SECTIONS.length; i++) {
    const { titleKey, contentKey } = HELP_SECTIONS[i];
    const section = createEl(doc, "div");
    section.className = "vt-help-dialog-section";
    if (i > 0) {
      section.style.marginTop = "16px";
    }

    const sectionTitle = createEl(doc, "div");
    sectionTitle.className = "vt-help-dialog-section-title";
    sectionTitle.textContent = getString(titleKey);
    sectionTitle.style.cssText = `
      font-size: 14px;
      font-weight: 600;
      margin-bottom: 6px;
    `;
    section.appendChild(sectionTitle);

    const sectionContent = createEl(doc, "div");
    sectionContent.className = "vt-help-dialog-section-content";
    sectionContent.innerHTML = getString(contentKey);
    sectionContent.style.cssText = `
      font-size: 13px;
      line-height: 1.6;
      color: ${colors.muted};
    `;
    section.appendChild(sectionContent);

    shell.content.appendChild(section);
  }

  doc.documentElement?.appendChild(shell.overlay);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    closeHelpDialog(doc);
  };
  escListeners.set(doc, onKeyDown);
  doc.addEventListener("keydown", onKeyDown, true);
}
