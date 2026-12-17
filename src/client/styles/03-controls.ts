/**
 * 第 3/12 层 — 03-controls
 *
 * 职责：控件与精修：设置栏 / 模型·尺寸·视频模式选择器 / 自定义模型弹窗 / 标签栏 / 步骤条 + header·tab 打磨 / 卡片 / 无限画布 / 短剧 / 封面。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：04-controls.ts + 05-refine-v2.ts（原第 4、5 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层移除了 23 条被覆盖声明、1 条整规则。依据：同一选择器列表 + 同一上下文（@media/@supports/@layer/@container 链）下，
 * 同一属性后写胜出、!important 恒胜（不论先后），因此被覆盖的早声明永远不会生效；
 * 只删这种声明，不改值、不换选择器、不跨上下文推断，最终有效声明集合逐条不变
 * （scripts/style-audit.mjs --verify scripts/style-baseline.css 校验）。文内 `[去重]` 注释即被删处。
 */
export const CONTROLS_CSS = `/* --- settings panel --------------------------------------------------- */
.agnes-settings {
  padding: 16px;
  overflow-y: auto;
  max-height: 100%;
}

.agnes-settings::-webkit-scrollbar {
  width: 4px;
}

.agnes-settings::-webkit-scrollbar-thumb {
  background: rgba(108,92,231,0.3);
  border-radius: 2px;
}

.agnes-setting-group {
  margin-bottom: 20px;
}

.agnes-setting-group-title {
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--ag-mod-ink, #0e7490) !important;
}


.agnes-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  margin-bottom: 6px;
  font-size: 13px;
}

.agnes-setting-label {
  font-size: 12px;
  color: var(--ag-muted);
}


.agnes-setting-value {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-t1);
}


/* --- model selector ---------------------------------------------------- */
.agnes-model-select {
  width: 100%;
  padding: 0 12px;
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%236c6c80' d='M3 4.5L6 8l3-3.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  box-sizing: border-box;
  transition: border-color 0.15s ease;
  background: rgba(0, 0, 0, 0.42) !important;
  border: 1px solid var(--ag-line-strong) !important;
  border-radius: 10px !important;
  color: var(--ag-text) !important;
  font-weight: 600;
  height: 36px;
}


.agnes-model-select:focus {
  outline: none;
  border-color: #6c5ce7;
  box-shadow: 0 0 0 2px rgba(108,92,231,0.2);
}

.agnes-model-info {
  margin-top: 6px;
  font-size: 11px;
  color: var(--ag-text-2, #2a3c5e);
  line-height: 1.4;
  border-radius: 10px;
  padding: 8px 10px;
  background: rgba(255,255,255,0.7);
  border: 1px solid var(--ag-line);
}


.agnes-model-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--ag-line-strong);
  border-radius: 999px;
  font-weight: 700;
  font-size: 10px;
  padding: 2px 8px;
  background: rgba(8,145,178,0.12);
  border-color: rgba(8,145,178,0.35);
  color: var(--ag-mod-ink, #0e7490) !important;
}



.agnes-model-tag-vendor {
  background: rgba(108,92,231,0.15);
  color: #a29bfe;
}

/* --- size selector ---------------------------------------------------- */
.agnes-size-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.agnes-size-btn {
  flex: 0 0 auto;
  min-width: 60px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 0 8px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  color: var(--ag-text-2, #2a3c5e);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-family: inherit;
  cursor: pointer;
  transition: all 0.12s ease;
}

.agnes-size-btn:hover {
  border-color: rgba(108,92,231,0.3);
  color: var(--ag-text, #0c1a33);
}

.agnes-size-btn.active {
  background: #6c5ce7;
  border-color: #6c5ce7;
  color: #fff;
}

.agnes-ratio-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.agnes-ratio-btn {
  flex: 0 0 auto;
  min-width: 44px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 0 6px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  color: var(--ag-text-2, #2a3c5e);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-family: inherit;
  cursor: pointer;
  transition: all 0.12s ease;
}

.agnes-ratio-btn:hover {
  border-color: rgba(108,92,231,0.3);
}

.agnes-ratio-btn.active {
  background: rgba(108,92,231,0.2);
  border-color: #6c5ce7;
  color: #a29bfe;
}

/* --- video mode selector ----------------------------------------------- */
.agnes-mode-grid {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}

.agnes-mode-btn {
  flex: 1;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  color: var(--ag-text-2, #2a3c5e);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.12s ease;
  text-align: center;
}

.agnes-mode-btn:hover {
  border-color: rgba(108,92,231,0.3);
  color: var(--ag-text, #0c1a33);
}

.agnes-mode-btn.active {
  background: #6c5ce7;
  border-color: #6c5ce7;
  color: #fff;
}

.agnes-frame-upload {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.agnes-frame-item {
  flex: 1;
  border: 2px dashed rgba(108,92,231,0.3);
  border-radius: 8px;
  padding: 12px;
  text-align: center;
  cursor: pointer;
  transition: all 0.15s ease;
  font-size: 12px;
  color: var(--ag-text-3, #6e80a3);
}

.agnes-frame-item:hover {
  border-color: rgba(108,92,231,0.5);
  background: rgba(108,92,231,0.05);
}

.agnes-frame-item.has-image {
  border-style: solid;
  border-color: rgba(108,92,231,0.4);
  padding: 4px;
}

.agnes-frame-item img {
  width: 100%;
  height: 80px;
  object-fit: cover;
  border-radius: 4px;
}

/* --- custom models ---------------------------------------------------- */
.agnes-custom-model-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.agnes-custom-model-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  font-size: 12px;
}

.agnes-custom-model-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}

.agnes-custom-model-name {
  font-weight: 500;
  color: var(--ag-text, #0c1a33);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agnes-custom-model-meta {
  font-size: 11px;
  color: var(--ag-text-3, #6e80a3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* modal / dialog for adding custom model */
.agnes-modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.5);
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.agnes-modal {
  width: min(480px, 90vw);
  max-height: 80vh;
  background: var(--ag-panel-solid, #ffffff);
  border-radius: 12px;
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  box-shadow: 0 16px 48px rgba(0,0,0,0.4);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.agnes-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  font-size: 14px;
  font-weight: 600;
  color: var(--ag-text, #0c1a33);
}

.agnes-modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.agnes-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--ag-line, rgba(32,74,150,0.15));
}

.agnes-form-group {
  margin-bottom: 12px;
}

.agnes-form-label {
  display: block;
  font-size: 12px;
  font-weight: 500;
  margin-bottom: 4px;
  color: var(--ag-text-2) !important;
}


.agnes-form-input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  color: var(--ag-text, #0c1a33);
  font-size: 13px;
  font-family: inherit;
  box-sizing: border-box;
  transition: border-color 0.15s ease;
}

.agnes-form-input:focus {
  outline: none;
  border-color: #6c5ce7;
  box-shadow: 0 0 0 2px rgba(108,92,231,0.2);
}

.agnes-form-input::placeholder {
  color: var(--ag-text-3, #6e80a3);
  opacity: 0.6;
}

.agnes-form-select {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-line, rgba(32,74,150,0.15));
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
  color: var(--ag-text, #0c1a33);
  font-size: 13px;
  font-family: inherit;
  cursor: pointer;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%236c6c80' d='M3 4.5L6 8l3-3.5'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 10px center;
  box-sizing: border-box;
}

.agnes-form-select:focus {
  outline: none;
  border-color: #6c5ce7;
}

/* --- tab bar (top-level: image/video/storyboard/settings) -------------- */
.agnes-top-tabs {
  display: flex;
  gap: 2px;
  padding: 4px;
  border-radius: 10px;
  background: var(--ag-surface-2, rgba(255,255,255,0.55));
}

.agnes-top-tab {
  flex: 1;
  height: 32px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--ag-text-3, #6e80a3);
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.12s ease;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.agnes-top-tab.active {
  background: var(--ag-panel-solid, #ffffff);
  color: var(--ag-text, #0c1a33);
  box-shadow: 0 1px 3px rgba(0,0,0,0.2);
}

.agnes-top-tab:hover:not(.active) {
  color: var(--ag-text, #0c1a33);
}

/* --- progress steps --------------------------------------------------- */
.agnes-steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}

.agnes-step {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ag-text-2, #2a3c5e);
}

.agnes-step.active {
  color: var(--ag-text, #0c1a33);
}

.agnes-step.done {
  color: #00cec9;
}

.agnes-step-icon {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  background: var(--ag-surface-3, rgba(255,255,255,0.85));
  flex-shrink: 0;
}

.agnes-step.active .agnes-step-icon {
  background: #6c5ce7;
  color: #fff;
}

.agnes-step.done .agnes-step-icon {
  background: #00cec9;
  color: #fff;
}

/* ═══════════════════════════════════════════════════════════════════════
   v2 redesign — segmented tab bar, canvas, cover
   ═══════════════════════════════════════════════════════════════════════ */

/* --- header + tab bar ------------------------------------------------- */



.agnes-tabs::-webkit-scrollbar { display: none; }



.agnes-tab-icon {
  line-height: 1;
  font-size: 14px;
  filter: saturate(1.15);
}

.agnes-tab-name { line-height: 1; }




/* accent underline marks the active tab */
.agnes-tab.active::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--ag-accent), var(--ag-accent-2));
  display: none;
}


/* --- generic cards / polish ------------------------------------------ */





.agnes-btn:not(:disabled):hover { filter: brightness(1.08); }
.agnes-btn:not(:disabled):active { transform: translateY(1px); }






/* --- infinite canvas -------------------------------------------------- */
.agnes-canvas {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.agc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  background: rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--ag-line);
}


.agc-tools-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.agc-sep {
  width: 1px;
  height: 20px;
  background: var(--ag-line-strong);
  margin: 0 4px;
}

.agc-zoom {
  font-size: 12px;
  min-width: 44px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-family: var(--ag-font-mono);
  color: var(--ag-muted);
}


.agc-tips {
  font-family: var(--ag-font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--ag-dim);
}


.agc-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  cursor: grab;
  background-color: #eaf1fb;
  background-image:
    radial-gradient(rgba(32, 96, 190, 0.22) 1.2px, transparent 1.2px),
    radial-gradient(800px 380px at 50% 0%, rgba(8,145,178,0.10), transparent 70%);
  background-size: 24px 24px, 100% 100%;
}


.agc-viewport.grabbing { cursor: grabbing; }

.agc-world {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
}

.agc-edges {
  position: absolute;
  left: 0;
  top: 0;
  overflow: visible;
  pointer-events: none;
  width: 1px;
  height: 1px;
}

.agc-edge {
  fill: none;
  pointer-events: stroke;
  cursor: pointer;
  stroke-width: 2.5;
  stroke: var(--ag-accent) !important;
  filter: drop-shadow(0 2px 4px rgba(8,145,178,0.35));
  opacity: 0.9;
}


.agc-edge:hover { stroke: var(--ag-danger); opacity: 1; stroke-width: 3; }

.agc-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  user-select: none;
  transition: box-shadow 0.15s ease, border-color 0.15s ease;
  backdrop-filter: blur(2px);
  background: #ffffff;
  border: 1px solid var(--ag-line-2);
  border-radius: var(--ag-radius);
  box-shadow: 0 18px 40px -22px rgba(20, 45, 95, 0.5), 0 1px 0 rgba(255,255,255,0.9) inset;
}


.agc-node:hover { border-color: rgba(162, 155, 254, 0.5); }

.agc-node.active {
  border-color: var(--ag-accent-2);
  box-shadow: 0 0 0 2px var(--ag-accent), 0 22px 46px -22px rgba(20, 45, 95, 0.55) !important;
  animation: ag-glow-breathe 3s ease-in-out infinite;
}


.agc-node-head {
  display: flex;
  align-items: center;
  gap: 6px;
  background: linear-gradient(180deg, rgba(255,255,255,0.055), transparent);
  cursor: move;
  padding: 9px 10px;
  border-radius: 14px 14px 0 0;
  font-weight: 600;
  border-bottom: 1px solid var(--ag-line);
}


.agc-node-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  font-size: 11px;
  background: rgba(255,255,255,0.85) !important;
  border: 1px solid var(--ag-line);
}


.agc-node-title {
  flex: 1;
  font-family: inherit;
  outline: none;
  background: transparent !important;
  border: 1px solid transparent !important;
  border-radius: 6px !important;
  padding: 2px 6px !important;
  font-size: 12.5px !important;
  font-weight: 700 !important;
  letter-spacing: 0.01em;
  box-shadow: none !important;
  min-width: 0;
  color: var(--ag-t1) !important;
}


.agc-node-x {
  border: none;
  background: transparent;
  color: var(--ag-text-3);
  cursor: pointer;
  font-size: 11px;
  padding: 2px 5px;
  border-radius: 5px;
}

.agc-node-x:hover { background: rgba(255,107,107,0.18); color: var(--ag-danger); }

.agc-node-body {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  background: rgba(0, 0, 0, 0.18);
}


.agc-node-text,
.agc-node-prompt {
  width: 100%;
  box-sizing: border-box;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-radius: var(--ag-radius-sm);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-size: 12px;
  font-family: inherit;
  line-height: 1.55;
  padding: 7px 8px;
  resize: vertical;
}

.agc-node-text { /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */ flex: 1; }
.agc-node-prompt { min-height: 42px; }

.agc-node-media {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.agc-media {
  width: 100%;
  border-radius: var(--ag-radius-sm);
  background: #000;
  max-height: 150px;
  object-fit: contain;
}

.agc-node-empty {
  height: 92px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--ag-radius-sm);
  font-size: 11px;
  text-align: center;
  padding: 8px;
  font-weight: 500;
  border: 1px dashed var(--ag-line-2);
  color: var(--ag-t2) !important;
  background: rgba(255, 255, 255, 0.9) !important;
  border-color: var(--ag-line-2) !important;
}


.agc-node-err {
  font-size: 11px;
  color: var(--ag-danger);
  line-height: 1.45;
}

.agc-node-foot {
  padding: 0 8px 8px;
  display: flex;
  gap: 6px;
}

.agc-node-foot .agnes-btn { flex: 1; }

.agc-port {
  position: absolute;
  top: 34px;
  border-radius: 50%;
  border: 2px solid var(--ag-accent-2);
  cursor: crosshair;
  transition: transform 0.12s ease, background 0.12s ease;
  width: 14px;
  height: 14px;
  background: #ffffff !important;
  border-width: 2.5px !important;
  box-shadow: 0 2px 8px -2px rgba(20, 45, 95, 0.45) !important;
}


.agc-port:hover {
  transform: scale(1.35);
  background: var(--ag-accent) !important;
}

.agc-port-in {
  left: -6px;
  box-shadow: 0 0 12px rgba(34,211,238,0.7);
  border-color: var(--ag-accent) !important;
}

.agc-port-out {
  right: -6px;
  border-color: var(--ag-accent-2) !important;
}


.agc-status {
  padding: 7px 14px;
  background: rgba(255, 255, 255, 0.55);
  border-top: 1px solid var(--ag-line);
  color: var(--ag-dim);
  font-family: var(--ag-font-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
}


/* --- drama: prominent "next step" card -------------------------------- */
.agdp-next {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.agdp-next.primary {
  border-color: rgba(8, 145, 178, 0.4);
  background: linear-gradient(135deg, rgba(236, 254, 255, 0.95), rgba(245, 243, 255, 0.9));
  box-shadow: var(--ag-glow-accent);
  animation: ag-glow-breathe 3.4s ease-in-out infinite;
}


.agdp-next-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.agdp-next-icon { font-size: 18px; line-height: 1.2; }

.agdp-next-title {
  font-size: 15px;
  font-weight: 800;
  color: var(--ag-t1);
}


.agdp-next-sub {
  font-size: 12px;
  margin-top: 2px;
  color: var(--ag-muted);
}


.agdp-next-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.agdp-warn {
  font-size: 12px;
  border-radius: var(--ag-radius-sm);
  padding: 8px 10px;
  line-height: 1.5;
  background: rgba(255, 251, 235, 0.95);
  border: 1px solid rgba(161, 98, 7, 0.3);
  color: var(--ag-warn);
}


/* --- novel cover ------------------------------------------------------ */
.agnes-cover { padding: 16px; }

.agnes-cover-grid {
  display: grid;
  grid-template-columns: minmax(300px, 380px) 1fr;
  gap: 18px;
  align-items: start;
}

@media (max-width: 900px) {
  .agnes-cover-grid { grid-template-columns: 1fr; }
}

.agcv-form { display: flex; flex-direction: column; gap: 12px; }

.agcv-card {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-radius: var(--ag-radius);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.agcv-card-title {
  font-weight: 650;
  font-family: var(--ag-font-mono);
  font-size: 10.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ag-mod-ink, #0e7490) !important;
}


.agcv-field { display: flex; flex-direction: column; gap: 5px; }

.agcv-field > label {
  font-size: 11px;
  color: var(--ag-text-2);
}

.agcv-hint { font-size: 11px; color: var(--ag-text-3); line-height: 1.5; }

.agcv-notice {
  font-size: 12px;
  color: var(--ag-ok);
  padding: 8px 10px;
  border-radius: var(--ag-radius-sm);
  background: rgba(46, 204, 113, 0.1);
}

.agcv-styles { display: flex; flex-wrap: wrap; gap: 6px; }

.agcv-style {
  border-radius: 99px;
  padding: 5px 12px;
  font-size: 12px;
  font-family: inherit;
  cursor: pointer;
  transition: all 0.15s ease;
  background: #ffffff;
  border: 1px solid var(--ag-line-2);
  color: var(--ag-muted);
  font-weight: 600;
}


.agcv-style:hover { color: var(--ag-text); border-color: var(--ag-accent-2); }

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

.agcv-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-radius: var(--ag-radius);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  padding: 16px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

.agcv-main { display: flex; flex-direction: column; align-items: center; }

.agcv-cover-img {
  width: 300px;
  aspect-ratio: 3 / 4;
  object-fit: cover;
  border-radius: 10px;
  border: 1px solid rgba(255,255,255,0.9);
  box-shadow: 0 26px 60px -22px rgba(20,45,95,0.55), 0 0 0 1px rgba(32,74,150,0.14);
}


.agcv-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex: 1;
  color: var(--ag-text-2);
}


.agcv-empty-title { font-size: 14px; color: var(--ag-text-2); }

.agcv-history {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.agcv-thumb {
  width: 62px;
  aspect-ratio: 3 / 4;
  object-fit: cover;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid var(--ag-line-strong);
  transition: transform 0.12s ease;
}

.agcv-thumb:hover { transform: translateY(-2px); }

`
