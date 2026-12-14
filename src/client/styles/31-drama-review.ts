/**
 * 短剧制片台（第 31 层）—— 逐镜审核 / 版本条 / 合成前检查。
 *
 * 【为什么新开一层】审核卡片是新界面，颜色全部走 01-tokens 的语义变量
 * （--ag-ok / --ag-danger / --ag-warn / --ag-surface-*），浅色与深色主题各取各的值，
 * 不需要像 29 层那样再按 `[data-dsh-theme]` 手写一套深色覆盖。
 *
 * 选择器统一挂 `.agdr-` 前缀，避免和短剧面板里既有样式互相踩。
 */
export const dramaReviewStyles = `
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
