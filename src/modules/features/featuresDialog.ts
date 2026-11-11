/**
 * 「新功能介绍」弹窗（主窗口与首选项窗口共用）。
 *
 * 调用方决定展示哪些版本：
 * - 主窗口「更多 → 新功能介绍」只传未读版本，并在打开后把版本记为已读；
 * - 首选项「新功能介绍」传全部版本，且不写已读状态。
 *
 * 壳（overlay / 居中卡片 / header / 关闭动画）由 ui/modalShell 统一提供；
 * 本文件只保留版本内容渲染、远程刷新与「最新一层的寻址」语义。
 */

import { config } from "../../../package.json";
import { getString } from "../../utils/locale";
import { isDarkMode } from "../render/colorUtils";
import {
  closeModal,
  createModalShell,
  getModalThemeColors,
  type ModalThemeColors,
} from "../ui/modalShell";
import { setDialogOpen } from "../sidebar/sidebar";
import { PLUGIN_VERSION } from "../update/versionInfo";
import { isVersionNewer } from "../utils/version";
import {
  getLocalizedText,
  parseInlineSegments,
  sortFeatureVersions,
  type FeatureEntry,
  type FeatureVersion,
} from "./featuresData";

const OVERLAY_ID = "vt-features-dialog-overlay";
// Weak keys: a main window closed while the dialog is open must not leave its
// Document (and the keydown listener closure) reachable from this module.
const escListeners = new WeakMap<Document, (e: KeyboardEvent) => void>();

export interface FeaturesDialogOptions {
  versions: FeatureVersion[];
  /** 主窗口打开时抑制侧栏交互；首选项窗口传 false。 */
  suppressSidebar?: boolean;
  /** 版本之间加分割线（首选项「全部版本」用）。 */
  showDividers?: boolean;
  /** 把 > 当前安装版本的标题标红，最新版本号后加「（待更新）」。 */
  markPendingUpdates?: boolean;
  /** 打开后异步拉取远程数据；成功后整块替换内容，失败保留本地内容并提示。 */
  refresh?: () => Promise<FeatureVersion[]>;
}

interface DialogColors extends ModalThemeColors {
  imageBorder: string;
  pending: string;
}

/**
 * The overlay currently on top for this document. A rapid close→reopen can
 * leave the previous layer connected while its 300ms leave animation runs; it
 * carries the same id, so getElementById() returned the stale node and every
 * close path (Esc / ✕ / backdrop) appeared to do nothing on the new dialog.
 * Always address the LAST layer in document order.
 */
function getLatestOverlay(doc: Document): HTMLElement | null {
  const overlays = Array.from(
    doc.querySelectorAll(`#${OVERLAY_ID}`),
  ) as HTMLElement[];
  return overlays.length ? overlays[overlays.length - 1] : null;
}

/** A layer that is still fully open, i.e. not playing its leave animation. */
function hasActiveOverlay(doc: Document): boolean {
  return (
    Array.from(doc.querySelectorAll(`#${OVERLAY_ID}`)) as HTMLElement[]
  ).some((el) => !el.classList.contains("vt-features-dialog-leaving"));
}

function detachEscListener(doc: Document): void {
  const escListener = escListeners.get(doc);
  if (!escListener) return;
  doc.removeEventListener("keydown", escListener, true);
  escListeners.delete(doc);
}

export function closeFeaturesDialog(doc: Document): void {
  const overlay = getLatestOverlay(doc);
  if (!overlay) return;
  closeModal({
    doc,
    overlay,
    id: OVERLAY_ID,
    // Do not release the sidebar dialog guard when a newer layer has already
    // taken over (rapid close→reopen): the old layer's exit callback must not
    // unlock the dialog that is now on top.
    hasNewerLayer: hasActiveOverlay,
    onClosed: () => detachEscListener(doc),
  });
}

export function showFeaturesDialog(
  doc: Document,
  options: FeaturesDialogOptions,
): void {
  closeFeaturesDialog(doc);
  // A previous layer may still be connected (its 300ms leave animation is
  // running) and would keep a second node with the same id in the document.
  // Drop every leftover node up front so the next close always addresses the
  // layer this call is about to create.
  for (const stale of Array.from(
    doc.querySelectorAll(`#${OVERLAY_ID}`),
  ) as HTMLElement[]) {
    stale.remove();
  }
  const suppressSidebar = options.suppressSidebar !== false;
  if (suppressSidebar) {
    setDialogOpen(doc, true);
  }

  const dark = isDarkMode(doc);
  const colors: DialogColors = {
    ...getModalThemeColors(doc),
    imageBorder: dark
      ? "1px solid rgba(255, 255, 255, 0.16)"
      : "1px solid rgba(0, 0, 0, 0.12)",
    pending: dark ? "#ff8a80" : "#d93025",
  };

  const titleText = getString("vertical-tabs-features-dialog-title");
  const shell = createModalShell(doc, {
    id: OVERLAY_ID,
    className: "vt-features-dialog",
    label: titleText,
    minWidth: "420px",
    maxWidth: "min(620px, calc(100vw - 48px))",
    maxHeight: "74vh",
    contentCss: `
      padding: 16px 20px;
      overflow-y: auto;
      flex: 1;
      color: ${colors.text};
    `,
    onRequestClose: () => closeFeaturesDialog(doc),
  });
  const content = shell.content;

  const renderVersions = (versions: FeatureVersion[]): void => {
    content.textContent = "";
    const sorted = sortFeatureVersions(versions);
    if (!sorted.length) {
      content.appendChild(
        createTextBlock(
          doc,
          getString("vertical-tabs-features-empty"),
          colors.muted,
          "italic",
        ),
      );
      return;
    }
    sorted.forEach((version, index) => {
      content.appendChild(
        buildVersionSection(doc, version, colors, {
          showDivider: options.showDividers === true && index > 0,
          markPending: options.markPendingUpdates === true,
          isLatest: index === 0,
        }),
      );
    });
  };

  renderVersions(options.versions);

  if (options.refresh) {
    const status = createTextBlock(
      doc,
      getString("vertical-tabs-features-loading"),
      colors.muted,
      "italic",
    );
    status.style.marginTop = "4px";
    content.prepend(status);
    void options
      .refresh()
      .then((versions) => {
        if (!shell.dialog.isConnected) return;
        renderVersions(versions);
      })
      .catch(() => {
        if (!status.isConnected) return;
        status.textContent = getString("vertical-tabs-features-offline");
      });
  }

  doc.documentElement?.appendChild(shell.overlay);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    closeFeaturesDialog(doc);
  };
  escListeners.set(doc, onKeyDown);
  doc.addEventListener("keydown", onKeyDown, true);
}

interface VersionSectionOptions {
  showDivider: boolean;
  markPending: boolean;
  isLatest: boolean;
}

function isPendingVersion(version: string): boolean {
  return isVersionNewer(version, PLUGIN_VERSION);
}

function buildVersionSection(
  doc: Document,
  version: FeatureVersion,
  colors: DialogColors,
  options: VersionSectionOptions,
): HTMLElement {
  const section = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  section.style.cssText = options.showDivider
    ? `margin-bottom: 18px; border-top: ${colors.border}; padding-top: 14px;`
    : "margin-bottom: 18px;";

  const pending = options.markPending && isPendingVersion(version.version);
  const heading = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  heading.style.cssText = `
    font-size: 13px;
    font-weight: 600;
    color: ${pending ? colors.pending : colors.text};
    margin-bottom: 8px;
  `;
  heading.textContent = `v${version.version}`;
  if (pending && options.isLatest) {
    const badge = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    badge.textContent = getString("vertical-tabs-features-pending");
    badge.style.cssText = `margin-left: 4px; font-weight: 600; color: ${colors.pending};`;
    heading.appendChild(badge);
  }
  section.appendChild(heading);

  if (!version.entries.length) {
    section.appendChild(
      createTextBlock(
        doc,
        getString("vertical-tabs-features-empty-version"),
        colors.muted,
        "italic",
      ),
    );
    return section;
  }

  for (const entry of version.entries) {
    section.appendChild(buildEntry(doc, entry, colors));
  }
  return section;
}

function buildEntry(
  doc: Document,
  entry: FeatureEntry,
  colors: DialogColors,
): HTMLElement {
  if (entry.type === "image") {
    const image = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "img",
    ) as HTMLImageElement;
    image.src = `chrome://${config.addonRef}/content/figs/${entry.file ?? ""}`;
    image.alt = entry.zh ? getLocalizedText(entry, Zotero.locale) : "";
    image.style.cssText = `
      display: block;
      max-width: 100%;
      height: auto;
      margin: 8px 0 12px;
      border-radius: 6px;
      border: ${colors.imageBorder};
    `;
    return image;
  }

  const row = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  row.style.cssText =
    entry.type === "bullet"
      ? "display: flex; gap: 6px; margin-bottom: 5px; font-size: 13px; line-height: 1.65;"
      : "margin-bottom: 8px; font-size: 13px; line-height: 1.65;";

  if (entry.type === "bullet") {
    const bullet = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "span",
    ) as HTMLElement;
    bullet.textContent = "•";
    bullet.style.cssText = `flex: 0 0 auto; color: ${colors.muted};`;
    row.appendChild(bullet);
  }

  const body = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "span",
  ) as HTMLElement;
  body.style.cssText = "flex: 1 1 auto; min-width: 0;";
  const text = getLocalizedText(entry, Zotero.locale);
  for (const segment of parseInlineSegments(text)) {
    if (segment.bold) {
      const strong = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "strong",
      ) as HTMLElement;
      strong.textContent = segment.text;
      body.appendChild(strong);
    } else if (segment.text) {
      body.appendChild(doc.createTextNode(segment.text));
    }
  }
  row.appendChild(body);
  return row;
}

function createTextBlock(
  doc: Document,
  text: string,
  color: string,
  fontStyle?: string,
): HTMLElement {
  const block = doc.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "div",
  ) as HTMLElement;
  block.textContent = text;
  block.style.cssText = `
    font-size: 13px;
    line-height: 1.6;
    color: ${color};
    ${fontStyle ? `font-style: ${fontStyle};` : ""}
  `;
  return block;
}
