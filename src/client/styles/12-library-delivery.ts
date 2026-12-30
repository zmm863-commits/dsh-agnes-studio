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

/* ═══════════════════════════════════════════════════════════════════════
   1.5.0 · 全屏图片查看器（灯箱）—— 生图工作区 / 素材库共用
   纯本地查看：滚轮/双指缩放、拖动平移、双击复位、←/→ 切换。盖在页面根内。
   ═══════════════════════════════════════════════════════════════════════ */
/* 查看器覆盖整个面板：浮层态根元素带 transform（fixed 的包含块是面板本身），
   手机全屏态根元素无 transform 但面板就是视口 —— 两种情况都正好铺满。
   停靠态 / 全屏尺寸档根元素没有 transform，退回 absolute（盖住页面主体）。 */
[data-dsh-agnes-studio] .agnes-lightbox {
  position: fixed;
  inset: 0;
  z-index: 80;
  overflow: hidden;
  /* 近实底：手机全屏时底下是状态栏，留透明度会让状态栏文字透上来和底部字幕叠在一起。
     !important：宿主主题可能对通用容器（如 [role="dialog"]）有更高优先级的背景覆盖。 */
  background: rgba(4, 6, 12, 0.97) !important;
  backdrop-filter: blur(6px);
}
[data-ag-dock="main"] [data-dsh-agnes-studio] .agnes-lightbox,
[data-dsh-agnes-studio][data-ag-size="full"] .agnes-lightbox {
  position: absolute;
}
[data-dsh-agnes-studio] .agnes-lightbox-stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 56px 48px 64px;
  overflow: hidden;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: grab;
}
[data-dsh-agnes-studio] .agnes-lightbox-stage:active { cursor: grabbing; }
[data-dsh-agnes-studio] .agnes-lightbox-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  background: #05070d;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.6);
  will-change: transform;
  -webkit-user-drag: none;
}
[data-dsh-agnes-studio] .agnes-lightbox-broken {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px;
  color: #ff8b8b;
  font-size: 13px;
}
[data-dsh-agnes-studio] .agnes-lightbox-broken-alt {
  max-width: 70vw;
  color: #cbd5e1;
  font-size: 11px;
  word-break: break-all;
  text-align: center;
}
[data-dsh-agnes-studio] .agnes-lightbox-top {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}
[data-dsh-agnes-studio] .agnes-lightbox-top > * { pointer-events: auto; }
[data-dsh-agnes-studio] .agnes-lightbox-count {
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(18, 22, 34, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #e2e8f0;
  font-size: 12px;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-lightbox-zoom {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  padding: 4px;
  border-radius: 12px;
  background: rgba(18, 22, 34, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.16);
}
[data-dsh-agnes-studio] .agnes-lightbox-pct {
  min-width: 44px;
  text-align: center;
  color: #e2e8f0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
[data-dsh-agnes-studio] .agnes-lightbox-btn,
[data-dsh-agnes-studio] .agnes-lightbox-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 34px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #e9eef8;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
[data-dsh-agnes-studio] .agnes-lightbox-btn { background: rgba(255, 255, 255, 0.06); }
[data-dsh-agnes-studio] .agnes-lightbox-btn:hover,
[data-dsh-agnes-studio] .agnes-lightbox-close:hover {
  background: rgba(255, 255, 255, 0.16);
}
[data-dsh-agnes-studio] .agnes-lightbox-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
[data-dsh-agnes-studio] .agnes-lightbox-close {
  margin-left: 2px;
  background: rgba(18, 22, 34, 0.82);
  font-size: 15px;
}
[data-dsh-agnes-studio] .agnes-lightbox-nav {
  position: absolute;
  top: 50%;
  z-index: 2;
  transform: translateY(-50%);
  width: 42px;
  height: 64px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(18, 22, 34, 0.72);
  color: #e9eef8;
  font-size: 30px;
  line-height: 1;
  cursor: pointer;
}
[data-dsh-agnes-studio] .agnes-lightbox-nav:hover { background: rgba(40, 46, 66, 0.9); }
[data-dsh-agnes-studio] .agnes-lightbox-prev { left: 8px; }
[data-dsh-agnes-studio] .agnes-lightbox-next { right: 8px; }
[data-dsh-agnes-studio] .agnes-lightbox-bottom {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 12px 12px;
  background: linear-gradient(180deg, transparent, rgba(4, 6, 12, 0.88) 70%);
}
[data-dsh-agnes-studio] .agnes-lightbox-caption {
  max-width: 92%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #cbd5e1;
  font-size: 12px;
}
[data-dsh-agnes-studio] .agnes-lightbox-bottom .agnes-lib-zoom-bar { justify-content: center; }
[data-dsh-agnes-studio] .agnes-lightbox-bottom .agnes-lib-zoom-rel { flex: 1 1 100%; text-align: center; }

/* 手机视口：灯箱按钮放大触摸区（与 08 层的手机布局同一断点） */
@media (max-width: 720px) {
  [data-dsh-agnes-studio] .agnes-lightbox-stage { padding: 60px 10px 72px; }
  [data-dsh-agnes-studio] .agnes-lightbox-btn,
  [data-dsh-agnes-studio] .agnes-lightbox-close { min-width: 40px; height: 40px; }
  [data-dsh-agnes-studio] .agnes-lightbox-nav { width: 36px; height: 56px; font-size: 26px; }
}

/* ═══════════════════════════════════════════════════════════════════════
   1.6.0 · 多模型同屏 PK（参数栏 chip + 小样条模型名）
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-pk-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
[data-dsh-agnes-studio] .agnes-pk-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--ag-line-strong, rgba(255, 255, 255, 0.16));
  background: rgba(255, 255, 255, 0.04);
  color: var(--ag-text-2, #c3cbe0);
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-pk-chip:hover { border-color: var(--ag-accent, #7c5cff); }
[data-dsh-agnes-studio] .agnes-pk-chip.active {
  border-color: var(--ag-accent, #7c5cff);
  background: rgba(124, 92, 255, 0.22);
  color: var(--ag-text-1, #f1f4ff);
  font-weight: 600;
}
[data-dsh-agnes-studio] .agnes-batch-thumb-with-model { width: 96px; }
[data-dsh-agnes-studio] .agnes-batch-thumb-model {
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[data-dsh-agnes-studio] .agnes-lib-gif-opt { max-width: 86px; }
[data-dsh-agnes-studio] .agnes-lib-video-wrap { display: flex; flex-direction: column; align-items: stretch; gap: 8px; min-width: 0; }
[data-dsh-agnes-studio] .agnes-lib-gif-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--ag-text-2, #c3cbe0);
}
[data-dsh-agnes-studio] .agnes-lib-gif-label { font-weight: 600; color: var(--ag-text-1, #f1f4ff); }
[data-dsh-agnes-studio] .agnes-lib-gif-num {
  width: 64px;
  padding: 3px 6px;
  font-size: 11.5px;
  color: var(--ag-text-2, #c3cbe0);
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  border-radius: 7px;
  outline: none;
}
[data-dsh-agnes-studio] .agnes-lib-gif-num:focus { border-color: var(--ag-accent, #6aa3ff); }

[data-dsh-agnes-studio] .agnes-char-apply-select {
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
  color: var(--ag-text-1, #f1f4ff);
  font-size: 12px;
  outline: none;
}
[data-dsh-agnes-studio] .agnes-char-apply-select:focus { border-color: var(--ag-accent, #6aa3ff); }
[data-dsh-agnes-studio] .agnes-char-msg {
  padding: 6px 10px;
  border-radius: 8px;
  font-size: 12px;
  margin-bottom: 8px;
  color: var(--ag-text-2, #c3cbe0);
  background: rgba(0, 206, 201, 0.10);
  border: 1px solid rgba(0, 206, 201, 0.30);
}
[data-dsh-agnes-studio] .agnes-char-msg-error {
  color: #ff8b8b;
  background: rgba(255, 107, 107, 0.10);
  border-color: rgba(255, 107, 107, 0.35);
}
[data-dsh-agnes-studio] .agnes-char-form { margin-bottom: 12px; }
[data-dsh-agnes-studio] .agnes-char-upload { cursor: pointer; }
[data-dsh-agnes-studio] .agnes-char-refs { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
[data-dsh-agnes-studio] .agnes-char-ref {
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
}
[data-dsh-agnes-studio] .agnes-char-ref img { width: 100%; height: 100%; object-fit: cover; display: block; }
[data-dsh-agnes-studio] .agnes-char-ref-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
[data-dsh-agnes-studio] .agnes-char-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 10px;
}
[data-dsh-agnes-studio] .agnes-char-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  background: var(--ag-surface-2, rgba(255, 255, 255, 0.04));
}
[data-dsh-agnes-studio] .agnes-char-card-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
[data-dsh-agnes-studio] .agnes-char-name { font-size: 13px; font-weight: 600; color: var(--ag-text-1, #f1f4ff); }
[data-dsh-agnes-studio] .agnes-char-tag {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
  color: var(--ag-text-3, #6e80a3);
}
[data-dsh-agnes-studio] .agnes-char-prompt-text {
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--ag-text-2, #c3cbe0);
  white-space: pre-wrap;
  word-break: break-word;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-char-thumbs { display: flex; gap: 6px; flex-wrap: wrap; }
[data-dsh-agnes-studio] .agnes-char-thumbs img {
  width: 52px;
  height: 52px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--ag-line, rgba(255, 255, 255, 0.12));
}
[data-dsh-agnes-studio] .agnes-char-card-actions { display: flex; gap: 6px; flex-wrap: wrap; }
`
