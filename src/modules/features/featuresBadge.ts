/**
 * 侧边栏「⋯」按钮右上角的「有新功能未读」绿点。
 *
 * 数据来自 `featuresState`（只读本地 pref/数据，不发请求）；状态变化时
 * `featuresState` 会广播 `vertical-tabs:features-changed`，这里据此切换按钮上的
 * `data-vt-features` 属性。红绿双点布局（红左绿右）由 styles.ts 的 CSS 负责。
 */

import { createDotBadge } from "../ui/dotBadge";
import { FEATURES_CHANGED_EVENT, hasUnreadFeatures } from "./featuresState";

const badge = createDotBadge({
  attr: "data-vt-features",
  events: [FEATURES_CHANGED_EVENT, "vertical-tabs:visibility-changed"],
  isOn: () => hasUnreadFeatures(),
});

export function initFeaturesBadge(doc: Document): void {
  badge.init(doc);
}

export function destroyFeaturesBadge(doc: Document): void {
  badge.destroy(doc);
}
