/**
 * 弹窗磨砂/背景降级工具
 *
 * 集中处理所有自定义弹窗的背景、边框、阴影与 backdrop-filter 策略：
 * - 主页面 + 支持 backdrop-filter + 用户开启磨砂：半透明背景 + blur
 * - reader 页 / 不支持 backdrop-filter / 用户手动禁用：纯色不透明背景
 *   （reader 页跨 browser 图层无法真正模糊，直接用纯色保证可读性）
 */

import { config } from "../../../package.json";
import { getContextMenuColors, isDarkMode } from "./colorUtils";
import { getHoverTooltipShadow } from "./styles/shadowTokens";
import { isLayeredShadowEnabled } from "./shadowPref";

const PREF_NAMESPACE = config.prefsPrefix;

/** 检测当前运行时是否支持 CSS backdrop-filter。旧版 Zotero 通常不支持。 */
function isBackdropFilterSupported(doc: Document): boolean {
  try {
    const win = doc.defaultView;
    if (!win) return false;
    return win.CSS.supports("backdrop-filter", "blur(1px)");
  } catch {
    return false;
  }
}

/** 用户是否启用了磨砂效果。 */
function isBlurEnabledByUser(): boolean {
  try {
    // `true` = absolute pref name (real branch written by the prefs UI).
    return Zotero.Prefs.get(
      `${PREF_NAMESPACE}.verticalTabs.enableBlur`,
      true,
    ) as boolean;
  } catch {
    return false;
  }
}

/** 判断当前活动 tab 是否为 reader。 */
function isReaderActive(): boolean {
  try {
    const win = Zotero.getMainWindows()[0] as
      | _ZoteroTypes.MainWindow
      | undefined;
    const ztabs = win?.Zotero_Tabs;
    if (!ztabs) return false;
    return ztabs.selectedType === "reader";
  } catch {
    return false;
  }
}

export interface PopupStyleOptions {
  /** 弹窗类型，决定默认模糊半径与背景不透明度。 */
  kind?: "menu" | "hover" | "dialog";
  /** 额外追加到 cssText 的样式，优先级高于工具生成的样式。 */
  extra?: string;
}

interface ResolvedColors {
  background: string;
  border: string;
  text: string;
  shadow: string;
  backdropFilter: string;
}

function resolveColors(
  doc: Document,
  kind: NonNullable<PopupStyleOptions["kind"]>,
): ResolvedColors {
  const base = getContextMenuColors(doc);
  // Hover Tooltip and context/dropdown menus ("menu") only switch to the
  // four-layer stack when the pref `applyLayeredShadow` is enabled (default
  // off); otherwise they use their original `base.shadow`. Borders always
  // keep the original tokens, and dialogs always keep their native shadow.
  const shadow =
    kind !== "dialog" && isLayeredShadowEnabled()
      ? getHoverTooltipShadow(isDarkMode(doc))
      : base.shadow;

  // 纯色不透明背景：对话框、reader 页、不支持/用户禁用 backdrop-filter 共用。
  const solid: ResolvedColors = {
    background: base.solidBackground,
    border: base.solidBorder,
    text: base.text,
    shadow,
    backdropFilter: "none",
  };

  // Dialogs should always be opaque for readability.
  if (kind === "dialog") return solid;

  // 半透明只用于主页面：reader 页在 <browser> 图层上模糊不可得，退回纯色。
  if (!isBackdropFilterSupported(doc) || !isBlurEnabledByUser()) return solid;
  if (isReaderActive()) return solid;

  return {
    background: base.background,
    border: base.border,
    text: base.text,
    shadow,
    backdropFilter: `blur(${kind === "hover" ? "12px" : "20px"})`,
  };
}

/**
 * 返回可直接赋值给 element.style.cssText 的弹窗公共样式字符串。
 * 包含 background、border、box-shadow、backdrop-filter、color、border-radius、font-size。
 * 调用方仍需自行设置 position / left / top / width / z-index / padding 等尺寸与位置样式。
 */
export function getPopupColors(
  doc: Document,
  kind: NonNullable<PopupStyleOptions["kind"]> = "menu",
): ResolvedColors {
  return resolveColors(doc, kind);
}

export function getPopupStyleSheet(
  doc: Document,
  options: PopupStyleOptions = {},
): string {
  const { kind = "menu", extra = "" } = options;
  const colors = resolveColors(doc, kind);

  return `
    background: ${colors.background};
    border: ${colors.border};
    border-radius: ${kind === "dialog" ? "8px" : "6px"};
    box-shadow: ${colors.shadow};
    ${colors.backdropFilter === "none" ? "" : `backdrop-filter: ${colors.backdropFilter};`}
    ${colors.backdropFilter === "none" ? "" : `-webkit-backdrop-filter: ${colors.backdropFilter};`}
    color: ${colors.text};
    font-size: 13px;
    ${extra}
  `.trim();
}

/**
 * 返回导入对话框的完整背景样式字符串（不含位置/尺寸）。
 */
export function getDialogStyleSheet(doc: Document): string {
  return getPopupStyleSheet(doc, {
    kind: "dialog",
    extra:
      "min-width: 400px; max-width: 500px; max-height: 500px; display: flex; flex-direction: column; overflow: hidden;",
  });
}
