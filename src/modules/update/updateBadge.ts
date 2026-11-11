/**
 * 侧边栏「⋯」按钮右上角的新版本红点。
 *
 * 数据只读 `versionInfo` 的本地缓存（不发请求）；`versionInfo` 每次检查完会向
 * 所有主窗口广播 `vertical-tabs:update-state-changed`，这里据此切换按钮上的
 * `data-vt-update` 属性，红点样式在 styles.ts 里。
 */

import { createDotBadge } from "../ui/dotBadge";
import { UPDATE_STATE_EVENT, getCachedStatus } from "./versionInfo";

const badge = createDotBadge({
  attr: "data-vt-update",
  events: [UPDATE_STATE_EVENT, "vertical-tabs:visibility-changed"],
  isOn: () => getCachedStatus().state === "outdated",
});

export function initUpdateBadge(doc: Document): void {
  badge.init(doc);
}

export function destroyUpdateBadge(doc: Document): void {
  badge.destroy(doc);
}
