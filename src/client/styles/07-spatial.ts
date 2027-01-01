/**
 * 第 7/12 层 — 07-spatial
 *
 * 职责：空间皮肤与导航：J 空间层叠皮肤（三段）/ VPT 面板 / 左导航 rail 网格 / Spatial Glass 规范。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：14-spatial.ts（原 14 层的三段）+ 15-vpt.ts + 16-rail.ts + 17-spec.ts（原第 14–17 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层移除了 51 条被覆盖声明、12 条整规则。依据：同一选择器列表 + 同一上下文（@media/@supports/@layer/@container 链）下，
 * 同一属性后写胜出、!important 恒胜（不论先后），因此被覆盖的早声明永远不会生效；
 * 只删这种声明，不改值、不换选择器、不跨上下文推断，最终有效声明集合逐条不变
 * （scripts/style-audit.mjs --verify scripts/style-baseline.css 校验）。文内 `[去重]` 注释即被删处。
 */
export const SPATIAL_CSS = `
/* ═══════════════════════════════════════════════════════════════════════
   J — spatial glass
   ═══════════════════════════════════════════════════════════════════════ */

[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) {
  --sp-glass: rgba(255, 255, 255, 0.055);
  --sp-glass-2: rgba(255, 255, 255, 0.095);
  --sp-line: rgba(255, 255, 255, 0.12);
  --sp-line-2: rgba(255, 255, 255, 0.22);
  --sp-ink: #eef0f7;
  --sp-dim: rgba(238, 240, 247, 0.48);
  --sp-indigo: #818cf8;
  --sp-cyan: #22d3ee;

  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border: 1px solid var(--sp-line);
  border-radius: 26px;
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.18) inset,
    0 60px 140px -50px rgba(0, 0, 0, 0.98);
}

/* 标题栏：玻璃条，去掉原有的彩色流光 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar::after { display: none; }

/* 左导航：独立玻璃竖条 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--sp-ink);
}
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 主区与两栏：让玻璃露出容器底色，不再各自铺深色 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-shell,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right {
  background: transparent;
}

/* 卡片：大圆角 + 发丝边 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mode-card,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-storyboard-card,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-anchor-card,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-frame-item {
  border-radius: 16px;
  border-color: rgba(255, 255, 255, 0.1);
}

/* 输入与下拉：玻璃内嵌 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-textarea,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-select {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.12);
  border-radius: 12px;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-textarea:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-select:focus {
  border-color: rgba(129, 140, 248, 0.55);
  box-shadow: 0 0 0 3px rgba(129, 140, 248, 0.16);
}

/* 主按钮：唯一的高饱和元素 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-primary {
  background: linear-gradient(100deg, var(--sp-indigo), var(--sp-cyan));
  border: none;
  color: #06070f;
  border-radius: 12px;
  box-shadow: 0 12px 30px -14px rgba(129, 140, 248, 0.7);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-secondary,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-ghost {
  border-radius: 12px;
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.05);
}

/* 状态栏：贴底，弱化 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-statusbar {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}

/* 滚动条 */
[data-ag-theme="dark"][data-dsh-agnes-studio] ::-webkit-scrollbar { width: 8px; height: 8px; }
[data-ag-theme="dark"][data-dsh-agnes-studio] ::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.16);
  border-radius: 99px;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] ::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.26);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] ::-webkit-scrollbar-track { background: transparent; }

/* 左右两栏：从"切分的面板"变成"浮起的玻璃卡" */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right {
  margin: 10px;
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.10);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.14) inset,
    0 24px 50px -24px rgba(0, 0, 0, 0.85);
  backdrop-filter: blur(18px) saturate(1.1);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left { border-right: none; }
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right { border-left: none; }

/* 左栏标题与内容的内边距，配合圆角 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left-header {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  letter-spacing: 0.08em;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-left-content {
  padding: 0 10px 10px;
}

/* 右栏滚动容器同样圆角收口 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right-scroll {
  border-radius: 18px;
}

/* 缩略图 / 历史卡片 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-thumb {
  border-radius: 14px;
  overflow: hidden;
}
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 标题栏控件：胶囊玻璃 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-btn:hover,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-theme-toggle:hover,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-size-toggle:hover {
  border-color: rgba(129, 140, 248, 0.55);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* 分段按钮 / 比例按钮：玻璃底 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-size-btn,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-ratio-btn,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mode-btn {
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.10);
  background: rgba(255, 255, 255, 0.04);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-size-btn.active,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-ratio-btn.active,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-mode-btn.active {
  background: rgba(129, 140, 248, 0.18);
  border-color: rgba(129, 140, 248, 0.45);
  color: #eef0f7;
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.08);
  border: none;
}

/* 参考图 chip：玻璃胶囊 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-ref-chip {
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: rgba(238, 240, 247, 0.72);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-ref-chip-add {
  border-radius: 999px;
  border: 1px dashed rgba(255, 255, 255, 0.18);
  color: rgba(238, 240, 247, 0.5);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-ref-chip-add:hover {
  border-color: rgba(129, 140, 248, 0.55);
  color: #eef0f7;
}

/* 进度条：唯一允许的第二处渐变 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-progress-bar {
  height: 5px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.09);
  overflow: hidden;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-progress-fill {
  border-radius: 99px;
  background: linear-gradient(100deg, #818cf8, #22d3ee);
  box-shadow: 0 0 12px -2px rgba(129, 140, 248, 0.75);
}

/* 空状态：压低噪音，图标用玻璃圆底 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-empty-title {
  color: rgba(238, 240, 247, 0.62);
  font-weight: 500;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-empty-desc {
  color: rgba(238, 240, 247, 0.38);
}

/* 面板进入：淡入 + 轻微上浮，比原来的纯透明度更有"浮起"感 */
@keyframes ag-spatial-enter {
  from { opacity: 0; transform: translate(-50%, calc(-50% + 10px)) scale(0.99); }
  to   { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) {
  animation: ag-spatial-enter 0.32s cubic-bezier(0.22, 0.61, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  [data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) { animation: none; }
}

.agnes-vpt { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.agnes-vpt .agnes-section { display: flex; flex-direction: column; gap: 12px; }
.agnes-vpt-lead { font-size: 12px; line-height: 1.65; color: var(--ag-text-3, #6e80a3); margin: 0; }

.agnes-vpt-row { display: flex; gap: 6px; }
.agnes-vpt-seg { min-width: 96px; }
.agnes-vpt-seg.active {
  background: var(--ag-accent-soft, rgba(124, 92, 255, 0.16));
  border-color: var(--ag-accent, #7c5cff);
  color: var(--ag-text, #0c1a33);
}

.agnes-vpt-drop {
  min-height: 200px;
  border: 1px dashed var(--ag-line, rgba(255, 255, 255, 0.14));
  border-radius: 14px;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; cursor: pointer; position: relative; overflow: hidden;
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.03));
  transition: border-color 0.16s var(--ag-ease, ease), background 0.16s var(--ag-ease, ease);
}
.agnes-vpt-drop:hover { border-color: var(--ag-accent, #7c5cff); }
.agnes-vpt-drop.has-file { border-style: solid; padding: 10px; }

.agnes-vpt-drop-hint {
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  color: var(--ag-text-3, #6e80a3); font-size: 12px; text-align: center;
}
.agnes-vpt-drop-icon { font-size: 30px; opacity: 0.72; }
.agnes-vpt-drop-sub { font-size: 10.5px; opacity: 0.75; }

.agnes-vpt-thumb {
  max-width: 100%; max-height: 340px; border-radius: 12px; display: block;
  box-shadow: 0 18px 40px -24px rgba(0, 0, 0, 0.8);
}
.agnes-vpt-file {
  position: absolute; left: 12px; bottom: 9px;
  font-size: 10px; color: var(--ag-text-3, #6e80a3);
  font-family: var(--ag-font-mono, ui-monospace, monospace);
}

.agnes-vpt-opts {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px;
}
.agnes-vpt-field { display: flex; flex-direction: column; gap: 5px; font-size: 11px; color: var(--ag-text-3, #6e80a3); }

.agnes-vpt-error { color: #ff6b6b; font-size: 11.5px; line-height: 1.5; }
.agnes-vpt-actions { display: flex; gap: 8px; align-items: center; }
.agnes-vpt-result { display: flex; }
.agnes-vpt-out { width: 100%; min-height: 150px; resize: vertical; font-size: 12.5px; line-height: 1.65; }

.agnes-rail {
  flex: 0 0 132px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-content: start;
  gap: 6px;
  padding: 12px 10px;
  overflow-y: auto;
  scrollbar-width: thin;
}

/* 溢出时给一条可见的细滚动条（此前被完全隐藏，等于没有提示） */
.agnes-rail::-webkit-scrollbar { display: block; width: 4px; }
.agnes-rail::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.16);
  border-radius: 99px;
}
.agnes-rail::-webkit-scrollbar-track { background: transparent; }

/* 分组容器不再自成一块，让组标题与导航项一起进网格 */
.agnes-rail-group { display: contents; }

.agnes-rail-group-label {
  grid-column: 1 / -1;
  padding: 8px 2px 2px;
  text-align: left;
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.agnes-rail-spacer {
  grid-column: 1 / -1;
  flex: none;
  height: 8px;
  min-height: 0;
}

.agnes-rail-item {
  padding: 9px 4px;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 600;
}

.agnes-rail-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 18px;
  filter: none;
}

.agnes-rail-label {
  line-height: 1.1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* 标题栏品牌图标与导航图标一样走 currentColor */
.agnes-titlebar-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.agnes-titlebar-icon svg { display: block; }

/* ═══════════════════════════════════════════════════════════════════════
   1 · 容器与排版基线
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) {
  font-feature-settings: "ss01" 1;
  letter-spacing: -0.005em;
}

/* 标题栏：44px 玻璃条（规范 4.2） */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar {
  height: 44px;
  flex: 0 0 44px;
  padding: 0 16px;
  gap: 9px;
  background: rgba(255, 255, 255, 0.035);
  backdrop-filter: blur(22px) saturate(1.15);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-icon {
  width: 26px;
  height: 26px;
  border-radius: 9px;
  color: #06070f;
  background: linear-gradient(100deg, #818cf8, #22d3ee);
  box-shadow: 0 10px 24px -14px rgba(129, 140, 248, 0.9);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-text {
  flex: none;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #eef0f7;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-module {
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: rgba(238, 240, 247, 0.48);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-btn,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-theme-toggle,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-size-toggle {
  height: 26px;
  padding: 0 10px;
  border-radius: 12px;
  font-size: 11px;
  letter-spacing: 0;
  color: rgba(238, 240, 247, 0.72);
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.10);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar-btn:hover,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-theme-toggle:hover,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-size-toggle:hover {
  background: rgba(255, 255, 255, 0.09);
  color: #eef0f7;
}

/* ═══════════════════════════════════════════════════════════════════════
   2 · 左导航：浮起的玻璃胶囊（不是通栏竖条）
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail {
  align-self: flex-start;
  margin: 14px 4px 14px 14px;
  padding: 10px 8px;
  max-height: calc(100% - 28px);
  border-radius: 22px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(255, 255, 255, 0.10);
  backdrop-filter: blur(24px) saturate(1.15);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 30px 70px -44px rgba(0, 0, 0, 0.95);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-group-label {
  font-size: 9px;
  letter-spacing: 0.16em;
  color: rgba(238, 240, 247, 0.38);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item {
  border-radius: 14px;
  color: rgba(238, 240, 247, 0.55);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail-item.active {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  animation: none;
}

/* 撤掉旧语言：工程网格底纹 + HUD 角标。规范里"画面是主角，界面是玻璃框"，
   这类工程感装饰和极光玻璃是两种语言，混在一起就是"两个皮肤叠着"。 */
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root)::after { display: none; }
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-preview-area::before,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-preview-area::after { display: none; }

/* ═══════════════════════════════════════════════════════════════════════
   3 · 舞台与浮起两栏
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-main {
  perspective: 1600px;
  padding: 14px 16px 14px 6px;
}

/* 舞台：不是深色色块，是一块被光晕托住的空场 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-preview-area {
  background: none;
}

/* 参数栏：浮起层（用更深的柔投影表达 z 距离；translateZ 会在 perspective 下被放大、撑出面板） */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right-scroll {
  padding: 14px 12px;
}

/* 底部操作条：与参数栏同层的 dock */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* ═══════════════════════════════════════════════════════════════════════
   4 · 区块与文字层级
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-section {
  border-radius: 16px;
  padding: 0 0 16px;
  margin-bottom: 4px;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-section-title {
  gap: 8px;
  padding: 0 0 10px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-transform: none;
  color: #eef0f7;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-section-title::before {
  content: "";
  flex: none;
  width: 3px;
  height: 13px;
  border-radius: 99px;
  background: linear-gradient(180deg, #818cf8, #22d3ee);
  box-shadow: 0 0 14px rgba(129, 140, 248, 0.7);
}

/* 元信息统一走大写小字距（规范 2.4） */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-badge,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-chip {
  border-radius: 12px;
  font-size: 10px;
  letter-spacing: 0.10em;
  text-transform: uppercase;
}

/* ═══════════════════════════════════════════════════════════════════════
   5 · 控件
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn {
  border-radius: 12px;
  font-weight: 500;
  letter-spacing: 0;
  transition: background 150ms ease, box-shadow 180ms ease, border-color 150ms ease;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-secondary {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: rgba(238, 240, 247, 0.88);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-secondary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.10);
  border-color: rgba(255, 255, 255, 0.18);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-ghost {
  background: transparent;
  border: 1px solid transparent;
  color: rgba(238, 240, 247, 0.62);
  box-shadow: none;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-btn-ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.06);
  color: #eef0f7;
}

[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-textarea,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-input,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-select {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 12px;
  color: #eef0f7;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-textarea::placeholder,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-input::placeholder {
  color: rgba(238, 240, 247, 0.34);
}
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-textarea:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-input:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-select:focus {
  border-color: rgba(129, 140, 248, 0.55);
  box-shadow: 0 0 0 3px rgba(129, 140, 248, 0.16);
  outline: none;
}

/* ═══════════════════════════════════════════════════════════════════════
   6 · 可访问性与性能降级
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] :focus-visible {
  outline: 2px solid rgba(129, 140, 248, 0.85);
  outline-offset: 2px;
}
[data-dsh-agnes-studio] ::-webkit-scrollbar { width: 8px; height: 8px; }
[data-dsh-agnes-studio] ::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.16);
  border-radius: 99px;
}
[data-dsh-agnes-studio] ::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.26); }
[data-dsh-agnes-studio] ::-webkit-scrollbar-track { background: transparent; }

@supports not (backdrop-filter: blur(1px)) {
  [data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-rail,
  [data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-right,
  [data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-action-bar,
  [data-ag-theme="dark"][data-dsh-agnes-studio] .agnes-titlebar {
    background: rgba(18, 18, 30, 0.92);
  }
}

@media (prefers-reduced-motion: reduce) {
  [data-dsh-agnes-studio] *,
  [data-dsh-agnes-studio] *::before,
  [data-dsh-agnes-studio] *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
  }
}
`
