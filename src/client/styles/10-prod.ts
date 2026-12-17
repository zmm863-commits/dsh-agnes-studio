/**
 * 第 10/12 层 — 10-prod
 *
 * 职责：产线控件：生成阅历层（进度/批量/对比/历史/提示词历史/种子/版本徽标）+ 短剧制片台（逐镜审核/版本条/合成前检查）。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：31-prod.ts + 31-drama-review.ts（两份「31」层合并，消除重复层号）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层没有"同选择器 + 同上下文、同属性"的覆盖冗余（审计为 0），故未删声明。
 */
export const PROD_CSS = `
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

[data-dsh-agnes-studio] .agnes-badge-version {
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
  cursor: default;
}

/* ── 分镜区顶部汇总（审核进度 + 花钱进度）───────────────────────────── */
[data-dsh-agnes-studio] .agdr-summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  margin-bottom: 8px;
  border-radius: 10px;
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  font-size: 12px;
  color: var(--ag-text-2, #2a3c5e);
}
[data-dsh-agnes-studio] .agdr-summary-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
}
[data-dsh-agnes-studio] .agdr-summary-strong {
  font-weight: 600;
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agdr-price-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-price {
  width: 64px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-3, rgba(255, 255, 255, 0.85));
  color: var(--ag-text, #0c1a33);
  font-size: 11px;
}

/* ── 审核徽标 ──────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 10px;
  line-height: 16px;
  border: 1px solid transparent;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agdr-badge-pending {
  color: var(--ag-text-3, #6e80a3);
  border-color: var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
}
[data-dsh-agnes-studio] .agdr-badge-approved {
  color: #ffffff;
  background: var(--ag-ok, #0f9d58);
  border-color: transparent;
}
[data-dsh-agnes-studio] .agdr-badge-rework {
  color: #ffffff;
  background: var(--ag-danger, #ff6b6b);
  border-color: transparent;
}
[data-dsh-agnes-studio] .agdr-badge-skipped {
  color: var(--ag-text-2, #2a3c5e);
  background: var(--ag-surface-3, rgba(255, 255, 255, 0.85));
  border-color: var(--ag-line-strong, rgba(32, 96, 190, 0.32));
}

/* ── 镜头卡片 ──────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-shot {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
[data-dsh-agnes-studio] .agdr-shot-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  flex-wrap: wrap;
}
[data-dsh-agnes-studio] .agdr-shot-title {
  font-weight: 600;
  font-size: 13px;
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agdr-shot-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-shot-meta {
  font-size: 11px;
  color: var(--ag-text-2, #2a3c5e);
}
[data-dsh-agnes-studio] .agdr-shot-dialogue {
  font-size: 12px;
  font-style: italic;
  margin-top: 2px;
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--ag-accent-2, #7c3aed);
  background: var(--ag-accent-soft, rgba(124, 92, 255, 0.16));
}
[data-dsh-agnes-studio] .agdr-video {
  width: 100%;
  margin-top: 6px;
  border-radius: 8px;
  background: #000;
}
[data-dsh-agnes-studio] .agdr-shot-ledger {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  font-variant-numeric: tabular-nums;
}

/* ── 版本条 ────────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-versions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 4px;
}
[data-dsh-agnes-studio] .agdr-versions-label {
  font-size: 10px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-version-chip {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
  color: var(--ag-text-2, #2a3c5e);
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
  transition: border-color 0.15s var(--ag-ease, ease), background 0.15s var(--ag-ease, ease);
}
[data-dsh-agnes-studio] .agdr-version-chip:hover:not(:disabled) {
  border-color: var(--ag-line-strong, rgba(32, 96, 190, 0.32));
}
[data-dsh-agnes-studio] .agdr-version-chip.active {
  border-color: var(--ag-accent, #0891b2);
  color: var(--ag-accent, #0891b2);
  font-weight: 600;
}
[data-dsh-agnes-studio] .agdr-version-chip.approved {
  border-color: var(--ag-ok, #0f9d58);
  color: var(--ag-ok, #0f9d58);
}
[data-dsh-agnes-studio] .agdr-version-chip.failed {
  opacity: 0.55;
  cursor: not-allowed;
  text-decoration: line-through;
}

/* ── 审核动作行 ────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}
[data-dsh-agnes-studio] .agdr-reason {
  height: 26px;
  max-width: 150px;
  font-size: 11px;
}
[data-dsh-agnes-studio] .agdr-error {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--ag-danger, #ff6b6b);
}
[data-dsh-agnes-studio] .agdr-error-banner {
  margin: 6px 16px 0;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(255, 107, 107, 0.12);
  border: 1px solid rgba(255, 107, 107, 0.35);
  font-size: 12px;
  color: var(--ag-danger, #ff6b6b);
  white-space: pre-wrap;
}

/* ── 合成前检查报告 ────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-report {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
  font-size: 12px;
}
[data-dsh-agnes-studio] .agdr-report.ok {
  border-color: rgba(15, 157, 88, 0.45);
}
[data-dsh-agnes-studio] .agdr-report.blocked {
  border-color: rgba(255, 107, 107, 0.5);
}
[data-dsh-agnes-studio] .agdr-report-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  font-weight: 600;
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agdr-report-verdict {
  font-size: 11px;
  font-weight: 500;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-report-row {
  display: flex;
  gap: 8px;
  padding: 2px 0;
  line-height: 1.45;
}
[data-dsh-agnes-studio] .agdr-report-label {
  flex: 0 0 56px;
  color: var(--ag-text-3, #6e80a3);
  font-size: 11px;
  padding-top: 1px;
}
[data-dsh-agnes-studio] .agdr-report-value {
  flex: 1;
  min-width: 0;
  color: var(--ag-text-2, #2a3c5e);
  word-break: break-word;
}
[data-dsh-agnes-studio] .agdr-report-value.good {
  color: var(--ag-ok, #0f9d58);
}
[data-dsh-agnes-studio] .agdr-report-value.warn {
  color: var(--ag-danger, #ff6b6b);
}
[data-dsh-agnes-studio] .agdr-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--ag-line, rgba(32, 74, 150, 0.15));
  font-size: 12px;
  color: var(--ag-text-2, #2a3c5e);
  cursor: pointer;
}
[data-dsh-agnes-studio] .agdr-risk {
  color: var(--ag-danger, #ff6b6b);
  font-size: 11px;
}
[data-dsh-agnes-studio] .agdr-hint {
  color: var(--ag-text-3, #6e80a3);
  font-size: 11px;
}

/* ── 项目绑定条（P0-3）────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdp-bind {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px dashed var(--ag-line-strong, rgba(32, 96, 190, 0.32));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
  font-size: 12px;
}
[data-dsh-agnes-studio] .agdp-bind-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
[data-dsh-agnes-studio] .agdp-bind-label {
  font-weight: 600;
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agdp-bind-value {
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdp-bind-value.bound {
  color: var(--ag-ok, #0f9d58);
  font-weight: 600;
}
[data-dsh-agnes-studio] .agdp-bind-head button {
  margin-left: auto;
}
[data-dsh-agnes-studio] .agdp-bind-hint {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdp-bind-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}
[data-dsh-agnes-studio] .agdp-bind-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-3, rgba(255, 255, 255, 0.85));
}
[data-dsh-agnes-studio] .agdp-bind-item-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
[data-dsh-agnes-studio] .agdp-bind-item-name {
  font-weight: 600;
  color: var(--ag-text, #0c1a33);
  font-size: 12px;
}
[data-dsh-agnes-studio] .agdp-bind-item-meta {
  font-size: 10px;
  color: var(--ag-text-3, #6e80a3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 镜头 ID / 参考图 chips ───────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-shot-id {
  margin-left: 6px;
  font-weight: 400;
  font-size: 10px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-refs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  font-size: 11px;
}
[data-dsh-agnes-studio] .agdr-refs-label {
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-ref-chip {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--ag-accent-soft, rgba(124, 92, 255, 0.16));
  color: var(--ag-accent-2, #7c3aed);
  border: 1px solid transparent;
}

/* ── 连续性锁未命中 ───────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-lock-miss {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(255, 107, 107, 0.45);
  background: rgba(255, 107, 107, 0.1);
  color: var(--ag-danger, #ff6b6b);
  font-size: 12px;
  font-weight: 600;
}
[data-dsh-agnes-studio] .agdr-lock-miss-hint {
  margin-top: 2px;
  font-weight: 400;
  font-size: 11px;
  color: var(--ag-text-2, #2a3c5e);
}
[data-dsh-agnes-studio] .agdr-force-reason {
  flex: 1;
  min-width: 140px;
  height: 26px;
  font-size: 11px;
}

/* ── 首尾帧接力 ───────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-frames {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}
[data-dsh-agnes-studio] .agdr-frame-state {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  font-variant-numeric: tabular-nums;
}

/* ── 逐镜微调（配音 / 种子）───────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-shot-tuning {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 4px;
}
[data-dsh-agnes-studio] .agdr-seed-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agdr-seed {
  width: 76px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
  background: var(--ag-surface-3, rgba(255, 255, 255, 0.85));
  color: var(--ag-text, #0c1a33);
  font-size: 11px;
}

/* ── 配音：角色 → 音色 ────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agdr-voice-map {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
[data-dsh-agnes-studio] .agdr-voice-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
[data-dsh-agnes-studio] .agdr-voice-name {
  flex: 0 0 96px;
  font-size: 12px;
  color: var(--ag-text-2, #2a3c5e);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`
