/**
 * 第 11/12 层 — 11-shell-host
 *
 * 职责：壳与宿主：停靠模式 / 侧栏入口 / 宿主能力（更新徽标等原生 DOM）。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：32-shell.ts + 33-host.ts（原第 32、33 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层没有"同选择器 + 同上下文、同属性"的覆盖冗余（审计为 0），故未删声明。
 */
export const SHELL_HOST_CSS = `
/* 停靠模式：面板是 DSH 主区的一个页面，不再是浮层 —— 不该有浮层的圆角与投影 */
[data-ag-dock="main"] > [data-dsh-agnes-studio-frame] {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

[data-ag-dock="main"] [data-dsh-agnes-studio] {
  position: relative !important;
  inset: auto !important;
  transform: none !important;
  width: 100% !important;
  height: 100% !important;
  max-width: none;
  max-height: none;
  margin: 0;
  border-radius: 0;
  border: none;
  box-shadow: none;
  animation: none;
  z-index: auto;
}

/* 停靠态主区比浮层窄（视口减去侧栏），而 dock 的导航与右侧按钮组都是 flex: 0 0 auto —— 内容一多就把「生成」推出面板外。2026-12-14 真机实测：
   1280 视口下停靠面板 1000px 宽，dock 内容 1032px，「生成」被裁掉一半。
   导航自己能横向滚动，所以让它吃掉剩余空间并可收缩；右侧按钮组保持不收缩、
   靠右定位 —— 主操作永远不能是需要滚动才够得到的东西。 */
[data-ag-dock="main"] .agnes-dock-wrap {
  justify-content: stretch;
  padding-right: 10px;
}
[data-ag-dock="main"] .agnes-rail {
  flex: 1 1 auto;
  min-width: 0;
  max-width: none;
}
[data-ag-dock="main"] .agnes-dock-primary {
  flex: 0 0 auto;
  margin-left: auto;
}

/* 尺寸档位（紧凑/标准/全屏）只对浮层有意义：停靠态永远铺满主区。
   留着这个按钮会是个点了没反应的死控件，直接藏掉。 */
[data-ag-dock="main"] .agnes-size-toggle {
  display: none;
}

/* 标题栏上的「显示方式：浮层 / 停靠」开关 —— 停靠态点亮。
   按钮复用 .agnes-size-toggle 的观感（它就排在旁边，两个胶囊要长得像一家），
   这里只补「当前是不是停靠」这一件事：用户必须能一眼看出面板现在是浮层还是
   整页，否则切完模式会以为面板消失了。
   选择器带上 [data-dsh-agnes-studio] 是为了压过 17-spec / 14-spatial 里
   同优先级的 .agnes-size-toggle 规则（同优先级下靠后生效，本层在最后）。 */
[data-dsh-agnes-studio] .agnes-mount-toggle[data-ag-mount="dock"] {
  border-color: var(--ag-accent, #0891b2);
  font-weight: 600;
}

/* 宿主主题变量由外壳提供，这里绝不再用面板私有的 --ag-*（侧栏在面板之外） */
[data-dsh-sidebar-entry][data-plugin="dsh-agnes-studio"] {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* 官方图标行里我们的字形（seat.tsx 的 AgnesPanelIcon）。
   16/18 的边长由侧栏传进来、行内的垂直居中由侧栏的 .panelGlyph 负责，
   这里只保证字形不被 flex 拉伸、也不参与行盒基线计算。 */
[data-dsh-agnes-panel-icon] {
  flex: none;
  line-height: 0;
}

/* ── 设置页顶部的徽标行 ── */
.agnes-mcfg-update {
  display: block;
  min-height: 0;
  margin-bottom: 6px;
}
.agnes-mcfg-update:empty {
  display: none;
}
/* ── 槽位占位：详情页/设置页里只用来装节点，自身不占视觉空间 ── */
[data-dsh-agnes-studio] .agnes-upd-slot,
.agnes-upd-slot {
  display: inline-flex;
  align-items: center;
}

/* ── 徽标容器：定位锚点，展开面板从它下面弹出 ── */
.agnes-upd {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: 6px;
  font-size: 11px;
  line-height: 1;
  vertical-align: middle;
}

/* ── chip：紧挨版本号的那枚「x.y.z 可用」 ── */
.agnes-upd-chip {
  appearance: none;
  border: 1px solid rgba(126, 224, 168, 0.45);
  background: rgba(126, 224, 168, 0.14);
  color: #7ee0a8;
  border-radius: 999px;
  padding: 3px 8px;
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.agnes-upd-chip:hover {
  background: rgba(126, 224, 168, 0.24);
  border-color: rgba(126, 224, 168, 0.75);
}
.agnes-upd-chip:focus-visible {
  outline: 2px solid rgba(126, 224, 168, 0.65);
  outline-offset: 1px;
}

/* ── 展开面板：CHANGELOG 前几行 + 复制更新命令 ── */
.agnes-upd-detail {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 60;
  display: block;
  width: 320px;
  max-width: 80vw;
  padding: 10px 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(18, 22, 32, 0.97);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  text-align: left;
  white-space: normal;
}
.agnes-upd-detail[hidden] {
  display: none;
}

.agnes-upd-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.agnes-upd-title {
  color: #eef0f7;
  font-size: 12px;
  font-weight: 600;
}

.agnes-upd-changelog {
  margin: 0;
  padding: 8px;
  max-height: 168px;
  overflow: auto;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  color: #b9c3d6;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.agnes-upd-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.agnes-upd-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.06);
  color: #eef0f7;
  border-radius: 8px;
  padding: 5px 10px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  text-decoration: none;
}
.agnes-upd-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}
.agnes-upd-btn-primary {
  border-color: rgba(126, 224, 168, 0.55);
  background: rgba(126, 224, 168, 0.18);
  color: #7ee0a8;
}

.agnes-upd-cmd {
  flex: 1 1 100%;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.35);
  color: #9fb0cc;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  word-break: break-all;
}

/* 标题栏空间紧张：chip 再瘦一点，避免把关闭按钮挤出去。 */
[data-dsh-agnes-studio] .agnes-titlebar .agnes-upd {
  margin-left: 4px;
}
[data-dsh-agnes-studio] .agnes-titlebar .agnes-upd-chip {
  padding: 2px 6px;
  font-size: 10px;
}

/* 侧栏快捷入口（issue #10）：这些类名只在侧栏插槽里出现，不再依赖
   data-dsh-agnes-studio（那是面板根节点的作用域标记，会误命中根布局规则）。
   工作区标题栏里的按钮本身就是 .agnes-dsh-quick（没有外层 wrap），所以这里
   直接写类选择器，让「新建会话行」与「工作区标题栏」两种位置都拿到同一套样式。 */
.agnes-dsh-quick-wrap { display: contents; }
.agnes-dsh-quick {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.12));
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #c3cbe0);
  cursor: pointer;
}
.agnes-dsh-quick:hover {
  background: var(--dsw-alias-bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--dsw-alias-label-primary, #f1f4ff);
}
.agnes-dsh-quick:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #f59e0b);
  outline-offset: 1px;
}
.agnes-dsh-quick-icon { display: inline-flex; width: 15px; height: 15px; }
.agnes-dsh-trailing {
  margin-left: auto;
  padding: 0 4px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, #8a94a6);
  font-variant-numeric: tabular-nums;
}
`
