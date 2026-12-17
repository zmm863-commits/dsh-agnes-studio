/**
 * 第 12/12 层 — 12-library-delivery
 *
 * 职责：产物库与交付：产物总览页 / 历史批次归组角标 / 短剧出厂预检与投稿包。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：34-media-library.ts + 35-delivery.ts（原第 34、35 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层没有"同选择器 + 同上下文、同属性"的覆盖冗余（审计为 0），故未删声明。
 */
export const LIBRARY_DELIVERY_CSS = `
/* ── 页根：吃掉滚动条，工具条与大图遮罩都钉在页内 ── */
[data-dsh-agnes-studio] .agnes-lib {
  gap: 0;
  color: var(--ag-text-2, #c3cbe0);
}
/* ── 标题行 ── */
[data-dsh-agnes-studio] .agnes-lib-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px 6px;
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-lib-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ag-text-1, #eef0f7);
}
[data-dsh-agnes-studio] .agnes-lib-count,
[data-dsh-agnes-studio] .agnes-lib-hidden {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  font-variant-numeric: tabular-nums;
}
[data-dsh-agnes-studio] .agnes-lib-notice {
  font-size: 11px;
  color: var(--ag-accent, #6aa3ff);
}
[data-dsh-agnes-studio] .agnes-lib-head-spacer {
  flex: 1 1 auto;
}
/* ── 筛选行：来源下拉 + 关键词（一行放不下就让输入框收缩，绝不撑出横向滚动） ── */
[data-dsh-agnes-studio] .agnes-lib-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 14px 8px;
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-lib-select {
  flex: 0 0 auto;
  max-width: 42%;
  padding: 4px 6px;
  font-size: 11px;
  color: var(--ag-text-2, #c3cbe0);
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  border-radius: 8px;
  outline: none;
}
[data-dsh-agnes-studio] .agnes-lib-select:focus {
  border-color: var(--ag-accent, #6aa3ff);
}
[data-dsh-agnes-studio] .agnes-lib-search {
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
[data-dsh-agnes-studio] .agnes-lib-search:focus {
  border-color: var(--ag-accent, #6aa3ff);
}
[data-dsh-agnes-studio] .agnes-lib-search::placeholder {
  color: var(--ag-text-3, #6e80a3);
}
/* ── 卡片上的小动作（参考 / 复制 / 大图）：与筛选行的「搜索」共用一个观感 ── */
[data-dsh-agnes-studio] .agnes-lib-act {
  padding: 3px 8px;
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  color: var(--ag-text-2, #c3cbe0);
  background: transparent;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.14));
  border-radius: 999px;
}
[data-dsh-agnes-studio] .agnes-lib-act:hover:not(:disabled) {
  color: #fff;
  border-color: var(--ag-accent, #6aa3ff);
  background: var(--ag-accent-soft, rgba(106, 163, 255, 0.16));
}
[data-dsh-agnes-studio] .agnes-lib-act:disabled {
  opacity: 0.55;
  cursor: default;
}
/* ── 网格区：本页唯一滚动的地方 ── */
[data-dsh-agnes-studio] .agnes-lib-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 0 14px 14px;
}
[data-dsh-agnes-studio] .agnes-lib-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: 10px;
}
[data-dsh-agnes-studio] .agnes-lib-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.1));
  border-radius: 10px;
  background: var(--ag-surface-1, rgba(0, 0, 0, 0.12));
  transition: border-color 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-lib-card:hover {
  border-color: var(--ag-accent, #6aa3ff);
}
[data-dsh-agnes-studio] .agnes-lib-thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 4 / 3;
  padding: 0;
  overflow: hidden;
  cursor: pointer;
  border: none;
  border-radius: 8px;
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.05));
}
[data-dsh-agnes-studio] .agnes-lib-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
[data-dsh-agnes-studio] .agnes-lib-video-mark {
  font-size: 22px;
  opacity: 0.85;
}
[data-dsh-agnes-studio] .agnes-lib-name {
  font-size: 11px;
  color: var(--ag-text-2, #c3cbe0);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-lib-card-actions {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
/* ── 三态：加载 / 空 / 失败 ── */
[data-dsh-agnes-studio] .agnes-lib-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 180px;
  padding: 24px 12px;
  text-align: center;
  color: var(--ag-text-3, #6e80a3);
  font-size: 12px;
}
[data-dsh-agnes-studio] .agnes-lib-state-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ag-text-2, #c3cbe0);
}
[data-dsh-agnes-studio] .agnes-lib-state-error .agnes-lib-state-title {
  color: #ff8b8b;
}
[data-dsh-agnes-studio] .agnes-lib-state-detail {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  word-break: break-all;
}
[data-dsh-agnes-studio] .agnes-lib-spin {
  width: 16px;
  height: 16px;
  border: 2px solid var(--ag-line, rgba(255, 255, 255, 0.2));
  border-top-color: var(--ag-accent, #6aa3ff);
  border-radius: 50%;
  animation: agnes-lib-spin 0.9s linear infinite;
}
@keyframes agnes-lib-spin {
  to { transform: rotate(360deg); }
}
/* ── 大图遮罩：绝对定位在页根内，不逃出浮层、也不跟随内容滚动 ── */
[data-dsh-agnes-studio] .agnes-lib-zoom {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(6, 9, 16, 0.86);
  backdrop-filter: blur(4px);
}
[data-dsh-agnes-studio] .agnes-lib-zoom-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 100%;
  max-height: 100%;
  padding: 10px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.14));
  border-radius: 12px;
  background: var(--ag-surface-1, rgba(12, 16, 26, 0.98));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
}
[data-dsh-agnes-studio] .agnes-lib-zoom-media {
  max-width: 100%;
  max-height: 62vh;
  object-fit: contain;
  border-radius: 8px;
  background: #05070d;
}
[data-dsh-agnes-studio] .agnes-lib-zoom-broken {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  padding: 24px;
  color: #ff8b8b;
  font-size: 13px;
}
[data-dsh-agnes-studio] .agnes-lib-zoom-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
[data-dsh-agnes-studio] .agnes-lib-zoom-rel {
  flex: 1 1 100%;
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  word-break: break-all;
}

/* ×N 角标压在组头缩略图的左下角：右上角已经被收藏星（.agnes-history-star）占了 */
[data-dsh-agnes-studio] .agnes-batch-badge {
  position: absolute;
  left: 1px;
  bottom: 1px;
  padding: 0 4px;
  font-size: 10px;
  line-height: 1.5;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #fff;
  background: rgba(10, 14, 24, 0.82);
  border-radius: 6px;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  pointer-events: none;
}
/* 组头描一圈强调：角标本身太小，圈出来才知道这是一组而不是一张 */
[data-dsh-agnes-studio] .agnes-history-thumb.batch-head {
  border-color: var(--ag-accent, #6aa3ff);
}
/* 展开后的组内成员：比组头暗一档，视觉上从属于组头 */
[data-dsh-agnes-studio] .agnes-history-thumb.batch-member {
  opacity: 0.78;
}
[data-dsh-agnes-studio] .agnes-history-thumb.batch-member:hover,
[data-dsh-agnes-studio] .agnes-history-thumb.batch-member.active {
  opacity: 1;
}

/* other 类产物（task.json / 字幕 / 发布文案）的占位：与 🎬 视频占位同款观感 */
[data-dsh-agnes-studio] .agnes-lib-file-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: 26px;
  opacity: 0.75;
  filter: grayscale(0.2);
}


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
