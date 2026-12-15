/**
 * 生成阅历层（第 31 层）：不确定进度条 / 批量出图网格 / A-B 对比 / 历史动作条 /
 * 提示词历史 / 种子与批量控件。
 *
 * 这一层的样式都是 v1.1.7 新控件，没有历史覆盖问题，所以集中放一个文件，
 * 不再按「暗色层 / 浅色层 / 覆盖层」分散 —— 那种写法是界面难改的根因。
 * 颜色一律取 01-tokens 的 `--ag-*` 变量，回退值保证变量缺失时仍可读。
 */

/** 不确定进度条与计时小字。 */
export const PROGRESS_CSS = `
/* ── 不确定进度条：图片接口没有真实进度，用来回走的条纹表示「在跑」 ── */
[data-dsh-agnes-studio] .agnes-progress-indeterminate {
  position: relative;
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-progress-indeterminate .agnes-progress-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: 40%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, var(--ag-accent, #6aa3ff), transparent);
  animation: agnes-indeterminate 1.4s ease-in-out infinite;
}
@keyframes agnes-indeterminate {
  0%   { transform: translateX(-110%); }
  100% { transform: translateX(320%); }
}
@media (prefers-reduced-motion: reduce) {
  [data-dsh-agnes-studio] .agnes-progress-indeterminate .agnes-progress-fill {
    animation: none;
    width: 100%;
    opacity: 0.35;
  }
}

/* 生成中的「已用 3.2s · 同类中位 9.1s」 */
[data-dsh-agnes-studio] .agnes-skeleton-meta {
  margin-top: 10px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-text-3, #6e80a3);
}

/* 通用说明小字（原先各处内联 11px） */
[data-dsh-agnes-studio] .agnes-hint {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ag-text-3, #6e80a3);
}
`

/** 批量出图：大图定稿 + 下方小样条。 */
export const BATCH_CSS = `
[data-dsh-agnes-studio] .agnes-batch-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
}
[data-dsh-agnes-studio] .agnes-batch-main {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px;
}
[data-dsh-agnes-studio] .agnes-batch-main img {
  border-radius: 10px;
  object-fit: contain;
}
[data-dsh-agnes-studio] .agnes-batch-strip {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  overflow-x: auto;
  border-top: 1px solid var(--ag-line, rgba(255, 255, 255, 0.08));
}
[data-dsh-agnes-studio] .agnes-batch-thumb {
  position: relative;
  flex: 0 0 auto;
  width: 64px;
  height: 64px;
  padding: 0;
  border-radius: 8px;
  overflow: hidden;
  cursor: pointer;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  transition: border-color 0.15s ease, transform 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-batch-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
[data-dsh-agnes-studio] .agnes-batch-thumb:hover {
  transform: translateY(-1px);
}
[data-dsh-agnes-studio] .agnes-batch-thumb.active {
  border-color: var(--ag-accent, #6aa3ff);
  box-shadow: 0 0 0 1px var(--ag-accent, #6aa3ff) inset;
}
[data-dsh-agnes-studio] .agnes-batch-thumb-index {
  position: absolute;
  left: 4px;
  bottom: 3px;
  padding: 0 4px;
  font-size: 10px;
  line-height: 14px;
  border-radius: 4px;
  color: #fff;
  background: rgba(0, 0, 0, 0.55);
}
[data-dsh-agnes-studio] .agnes-batch-pending {
  flex: 0 0 auto;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-text-3, #6e80a3);
  padding-left: 4px;
}
[data-dsh-agnes-studio] .agnes-batch-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
[data-dsh-agnes-studio] .agnes-batch-btn {
  flex: 1 1 auto;
  min-width: 54px;
  padding: 6px 10px;
  font-size: 12px;
  cursor: pointer;
  border-radius: 8px;
  color: var(--ag-text-2, #c3cbe0);
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  transition: background 0.15s ease, border-color 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-batch-btn:hover {
  background: rgba(255, 255, 255, 0.08);
}
[data-dsh-agnes-studio] .agnes-batch-btn.active {
  border-color: var(--ag-accent, #6aa3ff);
  color: #fff;
  background: color-mix(in srgb, var(--ag-accent, #6aa3ff) 22%, transparent);
}
`

/** A/B 对比：两张叠放 + 滑杆擦除。 */
export const COMPARE_CSS = `
/* 两张图都按「同一块区域」铺满并保持比例，才叠得严；
   A 再用 clip-path 裁掉右侧 —— 不能靠外层定宽 + overflow:hidden，
   那样里面的图 max-width:100% 会跟着缩，两张就变成并排（真机截图时发现）。 */
[data-dsh-agnes-studio] .agnes-compare {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-compare-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 8px;
  box-sizing: border-box;
  object-fit: contain;
  display: block;
}
[data-dsh-agnes-studio] .agnes-compare-bar {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 8px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(6px);
}
[data-dsh-agnes-studio] .agnes-compare-tag {
  font-size: 11px;
  font-weight: 600;
  color: #fff;
  opacity: 0.8;
}
[data-dsh-agnes-studio] .agnes-compare-range {
  flex: 1 1 auto;
  accent-color: var(--ag-accent, #6aa3ff);
}
`

/** 生成历史：缩略图条 + 点开后的动作条。 */
export const HISTORY_CSS = `
[data-dsh-agnes-studio] .agnes-history {
  flex: 0 0 auto;
  border-top: 1px solid var(--ag-line, rgba(255, 255, 255, 0.08));
  background: var(--ag-surface-1, rgba(0, 0, 0, 0.12));
}
[data-dsh-agnes-studio] .agnes-history-strip {
  display: flex;
  gap: 6px;
  padding: 8px 14px;
  overflow-x: auto;
}
[data-dsh-agnes-studio] .agnes-history-thumb {
  position: relative;
  flex: 0 0 auto;
  width: 46px;
  height: 46px;
  padding: 0;
  cursor: pointer;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-history-thumb:hover {
  transform: translateY(-1px);
}
[data-dsh-agnes-studio] .agnes-history-thumb.active {
  border-color: var(--ag-accent, #6aa3ff);
  box-shadow: 0 0 0 1px var(--ag-accent, #6aa3ff) inset;
}
[data-dsh-agnes-studio] .agnes-history-star {
  position: absolute;
  top: 1px;
  right: 3px;
  font-size: 10px;
  line-height: 1;
  color: #ffd166;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
}
[data-dsh-agnes-studio] .agnes-history-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 6px 14px 10px;
}
[data-dsh-agnes-studio] .agnes-history-meta {
  font-size: 11px;
  margin-right: 2px;
  color: var(--ag-text-3, #6e80a3);
  font-variant-numeric: tabular-nums;
}
/* ── T3：历史搜索行（输入框 + 类型/收藏筛选，压在一行里）──────────────────
   面板是浮层、历史条常驻，多占一行就会把预览区和右栏参数区一起往上顶，
   所以输入框 flex 让位、chip 不换行（放不下时由外层 overflow 裁掉尾部）。 */
[data-dsh-agnes-studio] .agnes-history-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px 0;
  /* 极窄面板下宁可裁掉尾部 chip，也不能让这一行把面板撑出横向滚动条 */
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-history-search-input {
  flex: 1 1 auto;
  min-width: 60px;
  padding: 4px 8px;
  font-size: 11px;
  color: var(--ag-text-2, #c3cbe0);
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  border-radius: 8px;
  outline: none;
}
[data-dsh-agnes-studio] .agnes-history-search-input:focus {
  border-color: var(--ag-accent, #6aa3ff);
}
[data-dsh-agnes-studio] .agnes-history-search-input::placeholder {
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-history-filters {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
}
[data-dsh-agnes-studio] .agnes-history-filter {
  padding: 3px 8px;
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  color: var(--ag-text-3, #6e80a3);
  background: transparent;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  border-radius: 999px;
}
[data-dsh-agnes-studio] .agnes-history-filter:hover {
  color: var(--ag-text-2, #c3cbe0);
}
/* 选中态必须同时换文字色和底色：只靠描边在浅色主题下分辨不出来 */
[data-dsh-agnes-studio] .agnes-history-filter.active {
  color: #fff;
  border-color: var(--ag-accent, #6aa3ff);
  background: var(--ag-accent-soft, rgba(106, 163, 255, 0.16));
}
/* 筛选后一条不剩：给一行人话，别留空白（空白会被读成「历史没了」） */
[data-dsh-agnes-studio] .agnes-history-empty {
  padding: 10px 14px 12px;
  font-size: 11.5px;
  color: var(--ag-text-3, #6e80a3);
}
`

/** 提示词历史：一排可点回填的小 chip。 */
export const PROMPT_HISTORY_CSS = `
[data-dsh-agnes-studio] .agnes-prompt-history {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
}
[data-dsh-agnes-studio] .agnes-prompt-chip {
  display: inline-flex;
  align-items: stretch;
  border-radius: 999px;
  overflow: hidden;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
}
[data-dsh-agnes-studio] .agnes-prompt-chip-main {
  padding: 3px 8px 3px 10px;
  font-size: 11px;
  cursor: pointer;
  color: var(--ag-text-2, #c3cbe0);
  background: transparent;
  border: 0;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-prompt-chip-main:hover {
  color: #fff;
}
[data-dsh-agnes-studio] .agnes-prompt-chip-star {
  padding: 0 7px;
  font-size: 11px;
  cursor: pointer;
  color: var(--ag-text-3, #6e80a3);
  background: transparent;
  border: 0;
  border-left: 1px solid var(--ag-line, rgba(255, 255, 255, 0.1));
}
[data-dsh-agnes-studio] .agnes-prompt-chip-star:hover {
  color: #ffd166;
}
`

/** 种子控件。 */
export const SEED_CSS = `
[data-dsh-agnes-studio] .agnes-seed-modes {
  display: flex;
  gap: 6px;
}
[data-dsh-agnes-studio] .agnes-seed-mode {
  flex: 1 1 auto;
  padding: 6px 8px;
  font-size: 12px;
  cursor: pointer;
  border-radius: 8px;
  color: var(--ag-text-2, #c3cbe0);
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  transition: background 0.15s ease, border-color 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-seed-mode:hover {
  background: rgba(255, 255, 255, 0.08);
}
[data-dsh-agnes-studio] .agnes-seed-mode.active {
  border-color: var(--ag-accent, #6aa3ff);
  color: #fff;
  background: color-mix(in srgb, var(--ag-accent, #6aa3ff) 22%, transparent);
}
[data-dsh-agnes-studio] .agnes-seed-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
}
[data-dsh-agnes-studio] .agnes-seed-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  border-radius: 8px;
  color: var(--ag-text-1, #eef2fb);
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
}
[data-dsh-agnes-studio] .agnes-seed-input:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
[data-dsh-agnes-studio] .agnes-seed-warn {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding: 6px 8px;
  font-size: 11px;
  border-radius: 8px;
  color: #ffd166;
  background: rgba(255, 209, 102, 0.1);
  border: 1px solid rgba(255, 209, 102, 0.28);
}
`

// ═══════════════════════════════════════════════════════════════════════════
// 1.1.8 新控件样式（T1 队列 / T2 预设 / T3 页兜底与埋点 / T4 画布操作条 /
//    T5 运镜 chips）。
//
// 为什么挂在文件末尾的 VERSION_BADGE_CSS 上：styles.ts 只导入本文件的 8 个
// 导出名，新增导出没人引用就等于没注入。语义上就是「整层追加」，放最后也让
// 这些新规则拿到最高优先级（同名冲突时以新控件为准）。
// ═══════════════════════════════════════════════════════════════════════════

/** T1 生成队列：dock 徽标 + 任务列表浮层。 */
const QUEUE_CSS = `
[data-dsh-agnes-studio] .agnes-dock-trailing {
  display: flex;
  align-items: center;
  position: relative;
  /* 跟原来的 .agnes-dock-primary 一样不参与横向压缩：rail 负责滚动 */
  flex: 0 0 auto;
}
/*
 * 主操作外面多包了一层 .agnes-dock-trailing 之后，21 层那条
 * 「.agnes-dock-wrap > .agnes-dock-primary { 无发丝线 }」就不再命中，
 * dock 会平白多出一条竖线 —— 这里按同样意图补回来（特异性更高，稳赢）。
 */
[data-dsh-agnes-studio] .agnes-dock-wrap > .agnes-dock-trailing .agnes-dock-primary {
  margin-left: 0;
  padding-left: 0;
  border-left: none;
}
[data-dsh-agnes-studio] .agnes-queue-wrap {
  position: relative;
  margin-left: 8px;
}
[data-dsh-agnes-studio] .agnes-queue-chip {
  height: 30px;
  padding: 0 12px;
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
  border-radius: 999px;
  color: var(--ag-text-2, #c3cbe0);
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.14));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.05));
  transition: border-color 0.15s ease, color 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-queue-chip:hover,
[data-dsh-agnes-studio] .agnes-queue-chip.active {
  border-color: var(--ag-accent, #6aa3ff);
  color: #fff;
}
/* 浮层向上开：dock 在面板底部，往下会顶出面板外 */
[data-dsh-agnes-studio] .agnes-queue-pop {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  z-index: 40;
  width: 306px;
  max-width: 78vw;
  padding: 8px;
  border-radius: 12px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.14));
  background: rgba(14, 18, 32, 0.97);
  backdrop-filter: blur(8px);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.45);
}
[data-dsh-agnes-studio] .agnes-queue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-queue-head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
[data-dsh-agnes-studio] .agnes-queue-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 244px;
  overflow-y: auto;
}
[data-dsh-agnes-studio] .agnes-queue-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  font-size: 11px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
}
[data-dsh-agnes-studio] .agnes-queue-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #8b93a7;
}
[data-dsh-agnes-studio] .agnes-queue-row.s-running .agnes-queue-dot {
  background: #4ade80;
  box-shadow: 0 0 0 3px rgba(74, 222, 128, 0.16);
}
[data-dsh-agnes-studio] .agnes-queue-row.s-queued .agnes-queue-dot {
  background: #6aa3ff;
}
[data-dsh-agnes-studio] .agnes-queue-row.s-failed .agnes-queue-dot {
  background: #ff6b6b;
}
[data-dsh-agnes-studio] .agnes-queue-row.s-interrupted .agnes-queue-dot,
[data-dsh-agnes-studio] .agnes-queue-row.s-canceled .agnes-queue-dot {
  background: #ffd166;
}
[data-dsh-agnes-studio] .agnes-queue-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ag-text-2, #c3cbe0);
}
[data-dsh-agnes-studio] .agnes-queue-state {
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-queue-note {
  margin-top: 6px;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--ag-text-3, #6e80a3);
}
`

/** T2 预设行（复用提示词 chip 的排布，只补两个自己的类）。 */
const PRESET_CSS = `
[data-dsh-agnes-studio] .agnes-preset-row {
  align-items: center;
  margin-top: 0;
  margin-bottom: 4px;
}
[data-dsh-agnes-studio] .agnes-preset-save {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
[data-dsh-agnes-studio] .agnes-preset-save .agnes-seed-input {
  width: 104px;
}
`

/** T3 页级崩溃兜底卡 + 设置页的打开耗时卡片。 */
const PAGE_CSS = `
[data-dsh-agnes-studio] .agnes-page-crash {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 26px 20px;
  text-align: center;
}
[data-dsh-agnes-studio] .agnes-page-crash-title {
  font-size: 14px;
  font-weight: 600;
  color: #ff6b6b;
}
[data-dsh-agnes-studio] .agnes-page-crash-msg {
  max-width: 560px;
  font-size: 11px;
  line-height: 1.6;
  word-break: break-all;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-page-crash-actions {
  display: flex;
  gap: 8px;
}
[data-dsh-agnes-studio] .agnes-page-crash-hint {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-page-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}
[data-dsh-agnes-studio] .agnes-open-metrics {
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.1));
  background: rgba(255, 255, 255, 0.03);
}
[data-dsh-agnes-studio] .agnes-open-metrics-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
[data-dsh-agnes-studio] .agnes-open-metrics-chip {
  padding: 2px 8px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  border-radius: 999px;
  color: var(--ag-text-2, #c3cbe0);
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.05));
}
`

/** T4 画布：底部操作条 / 费用轻确认 / 放大查看。 */
const CANVAS_ACTION_CSS = `
/* 操作条要绝对定位压在画布底部：先给画布一个定位上下文（05 层只给了 flex） */
[data-dsh-agnes-studio] .agnes-canvas {
  position: relative;
}
[data-dsh-agnes-studio] .agc-actions {
  position: absolute;
  left: 50%;
  bottom: 44px;
  z-index: 12;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 6px;
  max-width: calc(100% - 32px);
  padding: 6px 10px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(12, 16, 30, 0.93);
  backdrop-filter: blur(8px);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4);
}
[data-dsh-agnes-studio] .agc-actions-title {
  margin-right: 2px;
  font-size: 11px;
  color: var(--ag-text-2, #c3cbe0);
}
[data-dsh-agnes-studio] .agc-confirm-mask {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 6, 14, 0.55);
}
[data-dsh-agnes-studio] .agc-confirm {
  width: 336px;
  max-width: calc(100% - 32px);
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(16, 20, 36, 0.98);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.5);
}
[data-dsh-agnes-studio] .agc-confirm-title {
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #ffd166;
}
[data-dsh-agnes-studio] .agc-confirm-msg {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--ag-text-2, #c3cbe0);
}
[data-dsh-agnes-studio] .agc-confirm-check {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  font-size: 11.5px;
  cursor: pointer;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agc-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
[data-dsh-agnes-studio] .agc-zoom-mask {
  position: absolute;
  inset: 0;
  z-index: 24;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  cursor: zoom-out;
  background: rgba(4, 6, 14, 0.88);
}
[data-dsh-agnes-studio] .agc-zoom-mask img {
  max-width: 92%;
  max-height: 82%;
  object-fit: contain;
  border-radius: 8px;
}
[data-dsh-agnes-studio] .agc-zoom-hint {
  font-size: 11px;
  color: #8b93a7;
}
`

/** T5 运镜 chips（选值 chips 复用 .agnes-ratio-btn，这里只补「动作型」的观感）。 */
const CAMERA_CSS = `
[data-dsh-agnes-studio] .agnes-camera-chip {
  opacity: 0.9;
}
[data-dsh-agnes-studio] .agnes-camera-chip:hover {
  border-color: var(--ag-accent, #6aa3ff);
  color: #fff;
}
`

/** 标题栏版本号徽标。 */
export const VERSION_BADGE_CSS = `
[data-dsh-agnes-studio] .agnes-badge-version {
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
  cursor: default;
}
` + QUEUE_CSS + PRESET_CSS + PAGE_CSS + CANVAS_ACTION_CSS + CAMERA_CSS
