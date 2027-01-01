/**
 * 第 8/12 层 — 08-workspace
 *
 * 职责：工作台骨架：dock / 横向滑动 / 创作区「一屏」 / 微动效 / 工作台 / 底部 dock / 内页统一 / 模型配置页。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：18-dock.ts + 19-dock-slide.ts + 20-compact.ts + 21-motion.ts + 22-studio.ts + 23-dock-bottom.ts + 24-unify.ts + 25-mcfg.ts（原第 18–25 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层移除了 112 条被覆盖声明、17 条整规则。依据：同一选择器列表 + 同一上下文（@media/@supports/@layer/@container 链）下，
 * 同一属性后写胜出、!important 恒胜（不论先后），因此被覆盖的早声明永远不会生效；
 * 只删这种声明，不改值、不换选择器、不跨上下文推断，最终有效声明集合逐条不变
 * （scripts/style-audit.mjs --verify scripts/style-baseline.css 校验）。文内 `[去重]` 注释即被删处。
 */
export const WORKSPACE_CSS = `
/* ═══════════════════════════════════════════════════════════════════════
   0 · 容器底色：紫青双向的雾面，比纯黑有层次（对齐稿子的底）
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) {
  background:
    radial-gradient(780px 470px at 80% -10%, rgba(129, 102, 241, 0.30), transparent 62%),
    radial-gradient(660px 420px at 4% 98%, rgba(236, 72, 153, 0.15), transparent 66%),
    radial-gradient(620px 380px at 98% 94%, rgba(20, 184, 166, 0.16), transparent 68%),
    radial-gradient(1.2px 1.2px at 16% 24%, rgba(255, 255, 255, 0.42), transparent),
    radial-gradient(1px 1px at 62% 16%, rgba(255, 255, 255, 0.28), transparent),
    linear-gradient(158deg, #141327 0%, #121322 52%, #0d0e16 100%);
}

/* ═══════════════════════════════════════════════════════════════════════
   1 · 骨架：内容在上，dock 在下
   ═══════════════════════════════════════════════════════════════════════ */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 画布容器：内容铺满，参数卡绝对定位压在右侧 */
[data-dsh-agnes-studio] .agnes-body {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  flex: 1;
  min-height: 0;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* ═══════════════════════════════════════════════════════════════════════
   2 · 画布与浮起的参数卡
   ═══════════════════════════════════════════════════════════════════════ */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-preview-area {
  border-radius: 22px;
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  top: 12px;
  right: 12px;
  bottom: 12px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  z-index: 6;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* ═══════════════════════════════════════════════════════════════════════
   3 · 底部 dock-bar（主操作）与 dock（功能入口）
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-action-bar {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  backdrop-filter: blur(26px) saturate(1.1);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* 导航 rail：竖条 → 底部横向 dock */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

[data-dsh-agnes-studio] .agnes-rail-group {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 2px;
}
[data-dsh-agnes-studio] .agnes-rail-group + .agnes-rail-group {
  margin-left: 8px;
  padding-left: 8px;
  border-left: 1px solid rgba(255, 255, 255, 0.08);
}
/* dock 里不显示分组标题：图标 + 文字已经能读，标题只会把 dock 撑高 */
[data-dsh-agnes-studio] .agnes-rail-group-label { display: none; }
[data-dsh-agnes-studio] .agnes-rail-spacer { display: none; }

[data-dsh-agnes-studio] .agnes-rail-item {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-weight: 500;
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-icon {
  width: 26px;
  height: 26px;
  border-radius: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 150ms ease, box-shadow 150ms ease;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item:hover .agnes-rail-icon {
  background: rgba(255, 255, 255, 0.06);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item.active .agnes-rail-icon {
  background: rgba(255, 255, 255, 0.12);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item.active {
  background: transparent;
  box-shadow: none;
  color: #eef0f7;
}

/* dock 尾部主操作：与导航之间用发丝线隔开，按钮比导航项宽一档 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-dock-go {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  letter-spacing: 0.02em;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 空状态图标：渐变底 + 深色字形，对比度才够 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-empty-icon {
  color: #06070f;
  border: 1px solid rgba(255, 255, 255, 0.45);
  box-shadow:
    0 24px 50px -20px rgba(129, 140, 248, 0.8),
    inset 0 1px 0 rgba(255, 255, 255, 0.55);
}

/* 全宽面板的内容列：别让表单横着摊满 1400px，收到一个读得动的宽度 */
[data-dsh-agnes-studio] .agnes-vpt {
  max-width: 880px;
  margin: 0 auto;
  padding: 20px 24px 28px;
}

/* 全宽面板（转提示词 / 短剧 / 画布…）在画布里自带留白 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 外层：浮层定位的锚点，同时负责 dock 居中 */
[data-dsh-agnes-studio] .agnes-dock-wrap {
  position: relative;
  flex: 0 0 auto;
  display: flex;
  justify-content: center;
  padding: 0;
}

/* dock：可滑动的胶囊，宽度随内容但不超过画布 */
[data-dsh-agnes-studio] .agnes-rail {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  scroll-behavior: smooth;
  overscroll-behavior-x: contain;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  user-select: none;
  -webkit-user-select: none;
}
[data-dsh-agnes-studio] .agnes-rail[data-dragging="true"] {
  cursor: grabbing;
  scroll-behavior: auto;
}
/* 两侧渐隐，暗示"还能滑" */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 「更多」：浮在 dock 上方的小格子面板 */
[data-dsh-agnes-studio] .agnes-dock-more-wrap {
  position: relative;
  display: flex;
  align-items: center;
  align-self: center;
  margin: 8px 0 12px;
}

/* 1.4.0 · A3：浮层的底座样式（浅色可读；暗色由下方 dark 规则覆盖精修）。
   位置相对「更多」按钮容器，向上弹出，不参与 rail 的横向滚动。 */
[data-dsh-agnes-studio] .agnes-dock-more {
  position: absolute;
  bottom: calc(100% + 14px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  width: 340px;
  max-width: calc(100vw - 24px);
  padding: 10px;
  border-radius: 20px;
  background: var(--ag-panel-strong);
  border: 1px solid var(--ag-line-2);
  box-shadow: 0 24px 60px -24px rgba(24, 50, 100, 0.45);
  color: var(--ag-text);
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-dock-more {
  position: absolute;
  bottom: calc(100% + 14px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  width: 340px;
  padding: 10px;
  border-radius: 20px;
  background: rgba(24, 23, 38, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(28px) saturate(1.12);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    0 34px 80px -30px rgba(0, 0, 0, 0.98);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-dock-more::after {
  /* 与 dock 之间的小三角，指明来源 */
  content: "";
  position: absolute;
  bottom: -6px;
  left: 50%;
  width: 12px;
  height: 12px;
  margin-left: -6px;
  transform: rotate(45deg);
  background: rgba(24, 23, 38, 0.86);
  border-right: 1px solid rgba(255, 255, 255, 0.16);
  border-bottom: 1px solid rgba(255, 255, 255, 0.16);
}

[data-dsh-agnes-studio] .agnes-dock-more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 10px;
  border-radius: 12px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ag-text-2);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}
[data-dsh-agnes-studio] .agnes-dock-more-item:hover {
  background: var(--ag-surface-2);
  color: var(--ag-text);
}
[data-dsh-agnes-studio] .agnes-dock-more-item.active {
  background: var(--ag-surface-3);
  color: var(--ag-text);
  box-shadow: inset 0 0 0 1px var(--ag-line-2);
}
[data-dsh-agnes-studio] .agnes-dock-more-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: inherit;
}

/* 1.4.0 · A5：顶条更新 chip 旁边的「稍后」小按钮。 */
[data-dsh-agnes-studio] .agnes-titlebar-upd-later {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--ag-text-3);
  font: inherit;
  font-size: 10px;
  line-height: 1.2;
  padding: 2px 4px;
  margin-left: 2px;
  cursor: pointer;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-titlebar-upd-later:hover {
  color: var(--ag-text);
  text-decoration: underline;
}

[data-dsh-agnes-studio] .agnes-right-scroll {
  padding: 12px 12px 14px;
}

[data-dsh-agnes-studio] .agnes-right .agnes-section {
  padding: 0 0 8px;
  margin: 0 0 8px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-section:last-child {
  padding-bottom: 0;
  margin-bottom: 0;
}
[data-dsh-agnes-studio] .agnes-right .agnes-section-title {
  padding: 0 0 5px;
  font-size: 12px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-section-title::before {
  height: 11px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-divider {
  margin: 2px 0 10px;
}

/* 提示词输入：够用就好，别把半屏吃掉 */
[data-dsh-agnes-studio] .agnes-right .agnes-textarea {
  height: 60px;
  min-height: 60px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.55;
}

/* 尺寸 / 宽高比：三列小胶囊，两行装完 */
[data-dsh-agnes-studio] .agnes-right .agnes-size-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-ratio-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-size-btn,
[data-dsh-agnes-studio] .agnes-right .agnes-ratio-btn {
  height: 24px;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}

/* 模型下拉与标签 */
[data-dsh-agnes-studio] .agnes-right .agnes-model-select {
  height: 34px;
  padding: 0 10px;
  font-size: 12px;
  border-radius: 12px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-model-info { display: none; }
[data-dsh-agnes-studio] .agnes-right .agnes-model-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 8px;
}

/* 参考图：一行缩略图，别占一整块 */
[data-dsh-agnes-studio] .agnes-right .agnes-ref-chips {
  gap: 6px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-ref-chip,
[data-dsh-agnes-studio] .agnes-right .agnes-ref-chip-add {
  width: 44px;
  height: 44px;
  border-radius: 11px;
}

/* 建议词胶囊 */
[data-dsh-agnes-studio] .agnes-right .agnes-chip {
  height: 24px;
  padding: 0 9px;
  font-size: 11px;
  letter-spacing: 0;
  text-transform: none;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-right .agnes-chip-row,
[data-dsh-agnes-studio] .agnes-right [class*="chip-row"] {
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
}
[data-dsh-agnes-studio] .agnes-right [class*="chip-row"]::-webkit-scrollbar { display: none; }

/* 模型信息：不是主流程，压成两行灰字 */
[data-dsh-agnes-studio] .agnes-right .agnes-section:last-child > div:last-child {
  font-size: 11px !important;
  line-height: 1.5 !important;
}

/* ── 悬停放大 ─────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-rail-item {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  transition:
    transform 180ms cubic-bezier(0.22, 0.61, 0.36, 1),
    background 150ms ease,
    box-shadow 180ms ease,
    color 150ms ease;
  will-change: transform;
}
[data-dsh-agnes-studio] .agnes-rail-item:hover {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  z-index: 2;
}
[data-dsh-agnes-studio] .agnes-rail-item:active {
  transform: translateY(-1px) scale(1.02);
}
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 图标跟着放大一点点，标签别跟着抖 */
[data-dsh-agnes-studio] .agnes-rail-icon {
  transition: transform 180ms cubic-bezier(0.22, 0.61, 0.36, 1), background 150ms ease;
}
[data-dsh-agnes-studio] .agnes-rail-item:hover .agnes-rail-icon {
  transform: scale(1.08);
}

/* ── dock 视窗：只露 5 个，其余靠滑动 ───────────────────────────── */
/* 6 × 58px + 5 × 2px 间距 + 左右内边距 = 约 380px，正好剪出"还有更多"的暗示 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 尾部主操作紧跟在 dock 右侧，永远可见（不参与滚动） */
[data-dsh-agnes-studio] .agnes-dock-wrap {
  gap: 10px;
}
[data-dsh-agnes-studio] .agnes-dock-wrap > .agnes-dock-primary {
  margin-left: 0;
  padding-left: 0;
  border-left: none;
}

/* ── 逐格滚动 ─────────────────────────────────────────────────────── */
/* 不用 scroll-snap：它会和 JS 的逐格滚动抢滚动位置，首屏会莫名跳到中段 */

/* ── 「更多」浮层：逐条淡入 ───────────────────────────────────────── */
@keyframes ag-dock-pop {
  from { opacity: 0; transform: translateY(6px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
/* 浮层本体只淡入、不改 transform：否则 animation 的 fill-mode 会覆盖
   translateX(-50%) 居中，桌面端也会整体右移、窄屏溢出。 */
@keyframes ag-dock-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
[data-dsh-agnes-studio] .agnes-dock-more {
  animation: ag-dock-fade 180ms cubic-bezier(0.22, 0.61, 0.36, 1) both;
}
[data-dsh-agnes-studio] .agnes-dock-more-item {
  animation: ag-dock-pop 200ms cubic-bezier(0.22, 0.61, 0.36, 1) both;
}
[data-dsh-agnes-studio] .agnes-dock-more-item:hover {
  transform: translateY(-1px) scale(1.03);
}

/* ── 减少动效 ─────────────────────────────────────────────────────── */
@media (prefers-reduced-motion: reduce) {
  [data-dsh-agnes-studio] .agnes-rail-item:hover,
  [data-dsh-agnes-studio] .agnes-rail-item:active,
  [data-dsh-agnes-studio] .agnes-rail-item.active {
    transform: none;
  }
  [data-dsh-agnes-studio] .agnes-rail { scroll-behavior: auto; }
  [data-dsh-agnes-studio] .agnes-dock-more,
  [data-dsh-agnes-studio] .agnes-dock-more-item { animation: none; }
}

/* ═══════════════════════════════════════════════════════════════════════
   1 · 外壳：横向 = 图标栏 | 工作区
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-shell {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  gap: 0;
  padding: 0;
  overflow: hidden;
}

/* 图标栏：竖向、全列出、不换行不轮播 */
[data-dsh-agnes-studio] .agnes-rail {
  position: relative;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  max-height: none;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* ═══════════════════════════════════════════════════════════════════════
   2 · 工作区：展示区 | 参数区
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-main {
  flex: 1;
  min-height: 0;
  min-width: 0;
  padding: 12px 12px 12px 10px;
}

[data-dsh-agnes-studio] .agnes-body {
  display: flex;
  flex-direction: row;
  align-items: stretch;
  gap: 12px;
  height: 100%;
  padding: 0;
  position: relative;
}

/* 展示区：占满剩余宽度 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-center {
  flex: 1;
  min-width: 0;
  border-radius: 22px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background:
    radial-gradient(680px 380px at 50% -10%, rgba(99, 102, 241, 0.14), transparent 68%),
    rgba(255, 255, 255, 0.018);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10);
  overflow: hidden;
}

/* 参数区：右侧固定宽度的一列，不再是绝对定位的浮卡 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right {
  position: static;
  flex: 0 0 320px;
  width: 320px;
  margin: 0;
  border-radius: 22px;
  transform: none;
  background: rgba(24, 23, 38, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.12);
  backdrop-filter: blur(26px) saturate(1.1);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 24px 60px -40px rgba(0, 0, 0, 0.9);
}

/* 展示区底部的操作条：贴底、不浮 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-action-bar {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 8px 10px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.10);
}

/* ═══════════════════════════════════════════════════════════════════════
   3 · 统一内页外框：全宽面板（转提示词/设置/短剧…）用同一套留白与卡片
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-main > div {
  min-height: 0;
}
[data-dsh-agnes-studio] .agnes-vpt,
[data-dsh-agnes-studio] .agnes-toolbox,
[data-dsh-agnes-studio] .agnes-novel,
[data-dsh-agnes-studio] .agnes-wechat {
  max-width: 920px;
  margin: 0 auto;
  padding: 4px 4px 16px;
}

/* 外壳：内容在上、dock 在下 */
[data-dsh-agnes-studio] .agnes-shell {
  flex-direction: column-reverse;
  align-items: stretch;
}

/* dock：横向、全列出、居中；宽度超出时内部横滑（不换行、不隐藏条目） */
[data-dsh-agnes-studio] .agnes-rail {
  display: flex;
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  width: max-content;
  max-width: calc(100% - 24px);
  flex: 0 0 auto;
  align-self: center;
  margin: 8px auto 12px;
  padding: 8px 10px;
  border-radius: 22px;
  overflow-x: auto;
  overflow-y: hidden;
  cursor: default;
  mask-image: none;
  -webkit-mask-image: none;
  scrollbar-width: none;
}
[data-dsh-agnes-studio] .agnes-rail::-webkit-scrollbar { display: none; }

/* 每一项：图标在上、文字在下 —— 原来 9px 被用户嫌小（2026-12-17），提到 12px；
   1.4.0 起 dock 只常驻 7 项 + 「更多」，宽度放宽到 62px，英文 Settings / Library
   也能完整显示（其余入口在「更多」浮层里）。不换行、超长才省略。 */
[data-dsh-agnes-studio] .agnes-rail-item {
  flex: 0 0 auto;
  width: 62px;
  padding: 6px 2px;
  gap: 3px;
  border-radius: 12px;
  font-size: 12px;
  transform-origin: 50% 78%;
}
[data-dsh-agnes-studio] .agnes-rail-item:hover {
  transform: translateY(-2px) scale(1.07);
}
[data-dsh-agnes-studio] .agnes-rail-item.active {
  transform: translateY(-1px) scale(1.02);
}
[data-dsh-agnes-studio] .agnes-rail-icon {
  width: 22px;
  height: 22px;
}
[data-dsh-agnes-studio] .agnes-rail-label {
  font-size: 12px;
  line-height: 1.15;
  letter-spacing: 0;
}

/* 右侧主操作：与导航之间一条发丝线 */
[data-dsh-agnes-studio] .agnes-dock-primary {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  margin-left: 10px;
  padding-left: 12px;
  border-left: 1px solid rgba(255, 255, 255, 0.10);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-dock-go {
  height: 36px;
  padding: 0 22px;
  border-radius: 13px;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-dock-params {
  height: 36px;
  padding: 0 12px;
  border-radius: 13px;
  font-size: 12px;
}

/* 展示区底部的次要操作条：dock 也在底部时，别让两条贴太近 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-action-bar {
  margin: 6px 8px 4px;
}

/* ═══════════════════════════════════════════════════════════════════════
   1 · 页面框架
   ═══════════════════════════════════════════════════════════════════════ */
/* 全宽面板的容器（工作区自己的 .agnes-body 不算） */
[data-dsh-agnes-studio] .agnes-main > div:not(.agnes-body) {
  padding: 10px 16px 16px;
}
[data-dsh-agnes-studio] .agnes-main > div:not(.agnes-body) > * {
  max-width: 960px;
  margin-left: auto;
  margin-right: auto;
  width: 100%;
}
/* 画布 / 创作台这类自己管布局的页面，不要再套 960 的限制 */
[data-dsh-agnes-studio] .agnes-main > div:not(.agnes-body)[style*="flex: 1"] > * {
  max-width: none;
}

/* ═══════════════════════════════════════════════════════════════════════
   2 · 标题层级
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-main h3,
[data-dsh-agnes-studio] .agnes-main h4 {
  margin: 0 0 10px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #eef0f7;
}
[data-dsh-agnes-studio] .agnes-main h3::before {
  content: "";
  display: inline-block;
  width: 3px;
  height: 12px;
  margin-right: 8px;
  border-radius: 99px;
  vertical-align: -1px;
  background: linear-gradient(180deg, #818cf8, #22d3ee);
  box-shadow: 0 0 12px rgba(129, 140, 248, 0.65);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-setting-group-title {
  margin: 14px 0 6px;
  color: rgba(238, 240, 247, 0.62) !important;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-form-label,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-setting-label {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
  color: rgba(238, 240, 247, 0.55);
}

/* ═══════════════════════════════════════════════════════════════════════
   3 · 表单度量
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-main .agnes-input,
[data-dsh-agnes-studio] .agnes-main .agnes-select {
  height: 32px;
  padding: 0 10px;
  font-size: 12px;
  border-radius: 10px;
}
[data-dsh-agnes-studio] .agnes-main .agnes-textarea {
  padding: 9px 11px;
  font-size: 12px;
  line-height: 1.6;
  border-radius: 12px;
}
/* 旧面板里有大量裸 <input>/<select>/<textarea>。
   注意：08-light.ts 里那条 background: #ffffff !important 是给浅色主题写的，
   但它**没有限定主题**，于是暗色下也生效 —— 白底 + 近白字 = 看不见的输入框。
   这里用同等的 !important 把它按主题收回来。 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"]),
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main select,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main textarea {
  background: rgba(255, 255, 255, 0.06) !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
  color: #eef0f7 !important;
  border-radius: 10px !important;
  box-shadow: none !important;
  height: 32px;
  padding: 0 10px;
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main textarea {
  height: auto;
  padding: 9px 11px;
  line-height: 1.6;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main input::placeholder,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main textarea::placeholder {
  color: rgba(238, 240, 247, 0.34) !important;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main select option {
  background: #1b1a2b;
  color: #eef0f7;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main input:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main select:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main textarea:focus {
  border-color: rgba(129, 140, 248, 0.55) !important;
  box-shadow: 0 0 0 3px rgba(129, 140, 248, 0.16) !important;
}

[data-dsh-agnes-studio] .agnes-main .agnes-form-group { margin-bottom: 10px; }
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main .agnes-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 12px;
  height: 38px;
  margin-bottom: 6px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  font-size: 12px;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main .agnes-setting-value {
  color: #eef0f7;
  font-size: 12px;
}
/* 「检测中…」这种整宽按钮别撑成一条 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main .agnes-btn-full {
  width: auto;
  align-self: flex-start;
  padding: 0 16px;
}

/* ═══════════════════════════════════════════════════════════════════════
   4 · 参数列里的一切都改成单列
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-right .agnes-input-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
[data-dsh-agnes-studio] .agnes-right .agnes-input-row > div { width: 100%; }
[data-dsh-agnes-studio] .agnes-right .agnes-btn {
  height: 32px;
  border-radius: 10px;
  font-size: 12px;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right .agnes-btn-primary {
  width: 100%;
}

/* 短剧左列（任务列表）与右列同高、同圆角 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left {
  flex: 0 0 210px;
  width: 210px;
  margin: 0;
  border-radius: 20px;
  background: rgba(24, 23, 38, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.10);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left-header {
  padding: 12px 12px 8px;
  font-size: 12px;
  font-weight: 600;
  color: #eef0f7;
}

/* ═══════════════════════════════════════════════════════════════════════
   5 · 撤掉旧设计语言的装饰（封面色卡 / 口播侧栏上的 HUD 角标）
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agcv-card::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agcv-card::after,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agcv-preview::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agcv-preview::after,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-anchor-card::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-anchor-card::after,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-anchor-side::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-anchor-side::after,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agc-viewport::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agc-viewport::after {
  display: none;
}

/* ═══════════════════════════════════════════════════════════════════════
   6 · 空状态与状态条
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-main .agnes-empty-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
[data-dsh-agnes-studio] .agnes-main .agnes-empty-desc {
  font-size: 11.5px;
  color: rgba(238, 240, 247, 0.45);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-statusbar {
  margin: 0 12px 10px;
  padding: 7px 12px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
  font-size: 11px;
  color: rgba(238, 240, 247, 0.5);
}

[data-dsh-agnes-studio] .agnes-mcfg {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 0 24px;
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg .agnes-section {
  padding: 14px 16px;
  margin: 0 0 12px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.028);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg-vendor,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg-custom,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg-dsh {
  padding: 10px 12px;
  margin-bottom: 8px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.022);
}
[data-dsh-agnes-studio] .agnes-mcfg-custom,
[data-dsh-agnes-studio] .agnes-mcfg-dsh {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

[data-dsh-agnes-studio] .agnes-mcfg-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

[data-dsh-agnes-studio] .agnes-mcfg-name {
  font-size: 12.5px;
  font-weight: 600;
  color: #eef0f7;
  letter-spacing: -0.01em;
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg .agnes-badge {
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: none;
  padding: 2px 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(238, 240, 247, 0.6);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mcfg .agnes-badge.agnes-mcfg-ok {
  color: #9ae6b4;
  background: rgba(126, 224, 168, 0.12);
}

[data-dsh-agnes-studio] .agnes-mcfg-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

[data-dsh-agnes-studio] .agnes-mcfg-row > input,
[data-dsh-agnes-studio] .agnes-mcfg-row > select {
  min-width: 0;
}

/* 窄屏：每个控件独占一行，不要挤成三条 10px 宽 */
@media (max-width: 1100px) {
  [data-dsh-agnes-studio] .agnes-mcfg-row > input,
  [data-dsh-agnes-studio] .agnes-mcfg-row > select {
    flex: 1 1 100% !important;
  }
}

/* 1.4.0 · A3：393px 级窄屏下「更多」浮层贴近面板两侧，避免溢出视口；dock 自身
   仍靠 rail 横向滚动保留全部常驻入口，「更多」按钮固定在 rail 外侧永远可见。 */
@media (max-width: 520px) {
  [data-dsh-agnes-studio] .agnes-dock-wrap {
    flex-wrap: wrap !important;
    justify-content: flex-start !important;
    row-gap: 4px !important;
    padding: 0 8px !important;
  }
  [data-dsh-agnes-studio] .agnes-rail {
    flex: 1 1 0% !important;
    width: 0 !important;
    min-width: 0 !important;
    max-width: calc(100% - 84px) !important;
    margin: 4px 0 !important;
  }
  [data-dsh-agnes-studio] .agnes-dock-more-wrap {
    flex: 0 0 auto !important;
    margin: 4px 0 !important;
  }
  /* 尾部主操作（参数 / 生成 / 队列）在窄屏独占一行，导航与「更多」完整保留在上方 */
  [data-dsh-agnes-studio] .agnes-dock-trailing {
    flex: 1 1 100%;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  [data-dsh-agnes-studio] .agnes-dock-more {
    position: fixed !important;
    left: 12px !important;
    right: 12px !important;
    bottom: 84px !important;
    top: auto !important;
    width: auto !important;
    max-width: none !important;
    transform: none !important;
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
  }
  [data-dsh-agnes-studio] .agnes-dock-more::after {
    display: none;
  }
}

/* ═══════════════════════════════════════════════════════════════════════
   1.5.0 · 社区优化：手机 / 窄屏适配
   手机上的 DSH（dsh-mobile / dsh-pocket 等）把插件面板当桌面浮层来看会挤成两条：
   右栏固定 320px 后预览区只剩几十像素。≤720px 时：
     · 面板成为全屏页（贴边、无圆角、100dvh 适配地址栏）；
     · 生图/生视频/短剧的「展示区 | 参数区」改成上下单列，整页纵向滚动；
     · 底部 dock、标题栏按钮加大触摸区，弹窗/灯箱按钮同样不小于 40px。
   ═══════════════════════════════════════════════════════════════════════ */
@media (max-width: 720px) {
  [data-dsh-agnes-studio]:where(.agnes-root) {
    position: fixed !important;
    top: 0 !important;
    left: 0 !important;
    right: 0 !important;
    bottom: 0 !important;
    transform: none !important;
    width: 100vw !important;
    height: 100vh !important;
    max-width: none !important;
    max-height: none !important;
    border-radius: 0 !important;
    border: none !important;
    animation: none !important;
    --agnes-sidebar-w: 0px;
  }
  /* 移动浏览器地址栏伸缩时 100vh 会裁掉底部 dock，支持 dvh 就跟着视口走 */
  @supports (height: 100dvh) {
    [data-dsh-agnes-studio]:where(.agnes-root) { height: 100dvh !important; }
  }
  /* 面板根的直接子元素都是 z-index:1（.agnes-root > *），状态栏排在 shell 之后会
     盖住全屏灯箱（灯箱在 shell 的层叠上下文里）. 手机端把 shell 抬到状态栏之上。 */
  [data-dsh-agnes-studio] .agnes-shell { z-index: 2 !important; }
  [data-dsh-agnes-studio] .agnes-main {
    padding: 6px 8px !important;
    /* 暗色主题给 .agnes-main 加了 perspective（fixed 的包含块会变成主区而不是视口），
       手机全屏灯箱要铺满视口就必须去掉 */
    perspective: none !important;
  }
  [data-dsh-agnes-studio] .agnes-body {
    flex-direction: column !important;
    align-items: stretch !important;
    height: 100% !important;
    overflow-y: auto !important;
    overflow-x: hidden !important;
    gap: 8px !important;
    -webkit-overflow-scrolling: touch;
  }
  [data-dsh-agnes-studio] .agnes-center {
    flex: 0 0 auto !important;
    width: 100% !important;
    height: 44vh !important;
    min-height: 260px !important;
    max-height: 520px !important;
  }
  [data-dsh-agnes-studio] .agnes-left {
    flex: 0 0 auto !important;
    width: 100% !important;
    max-height: 34vh !important;
    margin: 0 !important;
    border-radius: 16px !important;
  }
  [data-dsh-agnes-studio] .agnes-right {
    flex: 0 0 auto !important;
    width: 100% !important;
    max-width: 100% !important;
    max-height: none !important;
    margin: 0 !important;
    border-radius: 16px !important;
    overflow: visible !important;
  }
  [data-dsh-agnes-studio] .agnes-right-scroll {
    overflow: visible !important;
    max-height: none !important;
    padding: 10px !important;
  }
  [data-dsh-agnes-studio] .agnes-preview-area {
    padding: 8px !important;
  }
  [data-dsh-agnes-studio] .agnes-main > div:not(.agnes-body) {
    padding: 6px 8px 12px !important;
  }
  [data-dsh-agnes-studio] .agnes-dock-wrap {
    flex-wrap: wrap !important;
    row-gap: 4px !important;
    padding: 0 6px !important;
  }
  [data-dsh-agnes-studio] .agnes-rail {
    flex: 1 1 0% !important;
    width: 0 !important;
    min-width: 0 !important;
    max-width: calc(100% - 80px) !important;
    margin: 4px 0 !important;
  }
  [data-dsh-agnes-studio] .agnes-dock-trailing {
    flex: 1 1 100%;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  [data-dsh-agnes-studio] .agnes-dock-more {
    position: fixed !important;
    left: 10px !important;
    right: 10px !important;
    bottom: 88px !important;
    top: auto !important;
    width: auto !important;
    max-width: none !important;
    transform: none !important;
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
  }
  [data-dsh-agnes-studio] .agnes-dock-more::after { display: none; }
  /* 标题栏在手机上放不下全部控件：隐藏「浮层/停靠」「尺寸」「模块」「免费」徽标
     与更新芯片，只留 图标 + 标题 + 版本 + 关闭；按钮不换行，标题可省略。 */
  [data-dsh-agnes-studio] .agnes-titlebar {
    height: 52px !important;
    flex: 0 0 52px !important;
    gap: 6px !important;
    padding: 0 8px !important;
  }
  [data-dsh-agnes-studio] .agnes-titlebar-text {
    font-size: 14px !important;
    min-width: 0;
  }
  [data-dsh-agnes-studio] .agnes-titlebar-module,
  [data-dsh-agnes-studio] .agnes-titlebar-upd,
  [data-dsh-agnes-studio] .agnes-titlebar .agnes-size-toggle,
  [data-dsh-agnes-studio] .agnes-titlebar .agnes-badge-free {
    display: none !important;
  }
  [data-dsh-agnes-studio] .agnes-titlebar .agnes-badge-version {
    flex: 0 0 auto;
    white-space: nowrap;
    font-size: 10px;
    padding: 2px 6px;
  }
  [data-dsh-agnes-studio] .agnes-titlebar-btn {
    width: 40px !important;
    height: 40px !important;
    flex: 0 0 auto;
  }
  [data-dsh-agnes-studio] .agnes-rail-item {
    width: 58px;
    padding: 6px 2px;
  }
  [data-dsh-agnes-studio] .agnes-modal { width: min(480px, 94vw); max-height: 86vh; }
}

`
