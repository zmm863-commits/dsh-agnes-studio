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
[data-dsh-agnes-studio] .agnes-compare {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-compare-img {
  max-width: 100%;
  max-height: calc(100% - 44px);
  object-fit: contain;
  display: block;
  border-radius: 10px;
}
/* 裁剪层里的图必须按视口尺寸铺满，否则会跟着容器一起被压扁 */
[data-dsh-agnes-studio] .agnes-compare-clip {
  position: absolute;
  inset: 0 0 44px 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
[data-dsh-agnes-studio] .agnes-compare-img-fixed {
  max-width: 100%;
  max-height: 100%;
}
[data-dsh-agnes-studio] .agnes-compare-bar {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 8px;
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

/** 标题栏版本号徽标。 */
export const VERSION_BADGE_CSS = `
[data-dsh-agnes-studio] .agnes-badge-version {
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
  cursor: default;
}
`
