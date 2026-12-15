/**
 * 短剧投稿包 / 出厂预检（第 35 层，1.2.0 B 组 T2 + T3）。
 *
 * 【为什么新开一层】出厂预检表与投稿包是两块**新界面**，全部走 01-tokens 的
 * 语义变量（--ag-ok / --ag-danger / --ag-warn / --ag-surface-*），浅色与深色
 * 主题各取各的值，不需要再按主题手写一套覆盖。
 *
 * 【结构兜底】drama-renderers 里这些元素已经带了内联的 flex 布局与三态颜色，
 * 本层只负责「更好看」（卡片底、分隔线、悬停态、字号统一）——
 * 即使这一层没被注册进 styles.ts，面板也不会挤成一团黑字。
 *
 * 选择器统一挂 `.agds-` 前缀（delivery / spec），不与 .agdr-（审核）、
 * .agdp-（面板）互相踩。
 */
export const deliveryStyles = `
/* ── 通用卡片（出厂预检 / 投稿包共用）────────────────────────────── */
[data-dsh-agnes-studio] .agds-panel {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.55));
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
}
[data-dsh-agnes-studio] .agds-title {
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agds-link {
  color: var(--ag-accent, #2f6fed);
  text-decoration: none;
  font-size: 11px;
}
[data-dsh-agnes-studio] .agds-link:hover {
  text-decoration: underline;
}
[data-dsh-agnes-studio] .agds-warn {
  padding: 4px 8px;
  border-radius: 6px;
  background: rgba(230, 162, 60, 0.12);
}

/* ── 规格检查表 ──────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agds-spec-table {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--ag-text-2, #2a3c5e);
}
[data-dsh-agnes-studio] .agds-spec-row {
  border-bottom: 1px dashed var(--ag-line, rgba(32, 74, 150, 0.12));
}
[data-dsh-agnes-studio] .agds-spec-row:last-of-type {
  border-bottom: none;
}
[data-dsh-agnes-studio] .agds-spec-row.ok .agds-spec-value {
  color: var(--ag-text, #0c1a33);
}
[data-dsh-agnes-studio] .agds-spec-row.bad .agds-spec-value {
  color: var(--ag-danger, #ff6b6b);
  font-weight: 600;
}
[data-dsh-agnes-studio] .agds-spec-row.skip .agds-spec-value {
  color: var(--ag-text-3, #6e80a3);
}

/* ── 归一化结果 ──────────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agds-norm {
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--ag-surface-3, rgba(0, 206, 201, 0.08));
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
}

/* ── 投稿包：封面预览 ────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agds-cover-img {
  object-fit: cover;
  border: 1px solid var(--ag-line, rgba(32, 74, 150, 0.15));
}
[data-dsh-agnes-studio] .agds-cover-meta a {
  color: var(--ag-accent, #2f6fed);
  text-decoration: none;
}
[data-dsh-agnes-studio] .agds-cover-meta a:hover {
  text-decoration: underline;
}

/* ── 投稿包：文案卡 ──────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agds-copy {
  color: var(--ag-text-2, #2a3c5e);
}
[data-dsh-agnes-studio] .agds-copy-label {
  text-transform: none;
}
`
