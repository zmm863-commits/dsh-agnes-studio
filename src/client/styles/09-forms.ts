/**
 * 第 9/12 层 — 09-forms
 *
 * 职责：表单与模块强调：页签选中态 / 两列骨架 / 表单控件 / 按钮 / 模块内强调色。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：26-tab-fix.ts + 27-split.ts + 28-forms.ts + 29-buttons.ts + 30-module.ts（原第 26–30 层，按原 styles.ts 的 FORMS_CSS 顺序拼接）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层没有"同选择器 + 同上下文、同属性"的覆盖冗余（审计为 0），故未删声明。
 */
export const FORMS_CSS = `
/* ── 选中页签：深色主题下必须是浅色叠加，不能是纯白 ── */
[data-dsh-agnes-studio] .toolbox-tab.active,
[data-dsh-agnes-studio] .novel-split-tab.active,
[data-dsh-agnes-studio] .videoparse-tab.active,
[data-dsh-agnes-studio] .wechat-tab.active,
[data-dsh-agnes-studio] .agnes-tab.active {
  background: rgba(255, 255, 255, 0.14) !important;
  color: #f2f4fb !important;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.18),
    0 2px 8px rgba(0, 0, 0, 0.25) !important;
  font-weight: 600;
}

/* 未选中的页签在深色下也要够亮，否则读不清 */
[data-dsh-agnes-studio] .toolbox-tab,
[data-dsh-agnes-studio] .novel-split-tab,
[data-dsh-agnes-studio] .videoparse-tab,
[data-dsh-agnes-studio] .wechat-tab,
[data-dsh-agnes-studio] .agnes-tab {
  color: rgba(226, 231, 245, 0.72);
}

[data-dsh-agnes-studio] .toolbox-tab:hover,
[data-dsh-agnes-studio] .novel-split-tab:hover,
[data-dsh-agnes-studio] .videoparse-tab:hover,
[data-dsh-agnes-studio] .wechat-tab:hover,
[data-dsh-agnes-studio] .agnes-tab:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #f2f4fb;
}

/* ═══════════════════════════════════════════════════════════════════════
   内页两列骨架 —— 左展示 / 右参数
   ═══════════════════════════════════════════════════════════════════════ */
[data-dsh-agnes-studio] .agnes-split {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  padding: 12px 16px 14px;
  gap: 10px;
}

/* ── 标题区（跨两列）── */
[data-dsh-agnes-studio] .agnes-split-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-split-title {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: 0.01em;
  color: var(--ag-text-1, rgba(238, 242, 250, 0.96));
}
[data-dsh-agnes-studio] .agnes-split-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ag-text-3, rgba(180, 194, 220, 0.66));
}

/* ── 两列主体 ── */
[data-dsh-agnes-studio] .agnes-split-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 12px;
  flex: 1;
  min-height: 0;
  align-items: stretch;
}
/* 参数列收起时，展示区占满 */
[data-dsh-agnes-studio] .agnes-split-body:has(> .agnes-split-params.is-collapsed) {
  grid-template-columns: minmax(0, 1fr) 44px;
}

/* ── 左：展示 ── */
[data-dsh-agnes-studio] .agnes-split-display {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-radius: 16px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.02));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07);
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-split-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-split-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  scrollbar-gutter: stable;
}

/* ── 右：参数 ── */
[data-dsh-agnes-studio] .agnes-split-params {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-radius: 16px;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.06), rgba(255, 255, 255, 0.025));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
[data-dsh-agnes-studio] .agnes-split-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 8px;
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(226, 231, 245, 0.8);
  cursor: pointer;
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-split-toggle:hover {
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
}
[data-dsh-agnes-studio] .agnes-split-params-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px 8px 14px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--ag-text-2, rgba(214, 224, 244, 0.82));
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .agnes-split-params-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scrollbar-gutter: stable;
}
[data-dsh-agnes-studio] .agnes-split-params.is-collapsed .agnes-split-params-head {
  writing-mode: vertical-rl;
  padding: 12px 0;
  border-bottom: none;
  justify-content: flex-start;
  height: 100%;
}

/* ── 参数列里的表单统一样式（面板内部不用再各写各的）── */
[data-dsh-agnes-studio] .agnes-split-params-body label,
[data-dsh-agnes-studio] .agnes-split-params-body .agnes-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--ag-text-2, rgba(214, 224, 244, 0.8));
}
[data-dsh-agnes-studio] .agnes-split-params-body input[type="text"],
[data-dsh-agnes-studio] .agnes-split-params-body input[type="password"],
[data-dsh-agnes-studio] .agnes-split-params-body input[type="number"],
[data-dsh-agnes-studio] .agnes-split-params-body textarea,
[data-dsh-agnes-studio] .agnes-split-params-body select {
  width: 100%;
  box-sizing: border-box;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: var(--ag-text-1, #eef0f7);
  font-family: inherit;
  font-size: 12.5px;
  padding: 8px 10px;
  outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-split-params-body textarea {
  min-height: 88px;
  resize: vertical;
  line-height: 1.55;
}
[data-dsh-agnes-studio] .agnes-split-params-body input:focus,
[data-dsh-agnes-studio] .agnes-split-params-body textarea:focus,
[data-dsh-agnes-studio] .agnes-split-params-body select:focus {
  border-color: rgba(120, 160, 255, 0.55);
  background: rgba(255, 255, 255, 0.09);
}
[data-dsh-agnes-studio] .agnes-split-params-body .agnes-btn {
  width: 100%;
  justify-content: center;
}

/* ── 窄屏：叠成上下两段 ── */
@media (max-width: 1080px) {
  [data-dsh-agnes-studio] .agnes-split-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
  }
  [data-dsh-agnes-studio] .agnes-split-params {
    max-height: 46vh;
  }
}

/* ── 浅色主题 ── */
[data-ag-theme="light"] .agnes-split-display,
[data-ag-theme="light"] .agnes-split-params {
  background: rgba(255, 255, 255, 0.72);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 2px rgba(16, 24, 40, 0.05);
}
[data-ag-theme="light"] .agnes-split-params-head {
  color: #475467;
  border-bottom-color: rgba(16, 24, 40, 0.08);
}
[data-ag-theme="light"] .agnes-split-params-body input[type="text"],
[data-ag-theme="light"] .agnes-split-params-body input[type="password"],
[data-ag-theme="light"] .agnes-split-params-body input[type="number"],
[data-ag-theme="light"] .agnes-split-params-body textarea,
[data-ag-theme="light"] .agnes-split-params-body select {
  background: #fff;
  border-color: rgba(16, 24, 40, 0.14);
  color: #101828;
}

[data-dsh-agnes-studio] .toolbox-page,
[data-dsh-agnes-studio] .novel-split-page {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  padding: 12px 16px 0;
  gap: 10px;
}
[data-dsh-agnes-studio] .toolbox-page > .toolbox-header,
[data-dsh-agnes-studio] .novel-split-page > .novel-split-header {
  flex: 0 0 auto;
}
[data-dsh-agnes-studio] .toolbox-page > .agnes-split,
[data-dsh-agnes-studio] .novel-split-page > .agnes-split {
  padding: 0 0 14px;
}

/* 统一空状态 */
[data-dsh-agnes-studio] .agnes-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  padding: 24px;
  border-radius: 12px;
  border: 1px dashed rgba(255, 255, 255, 0.12);
  color: var(--ag-text-3, rgba(180, 194, 220, 0.6));
  font-size: 12.5px;
  line-height: 1.6;
  text-align: center;
}
html[data-dsh-theme="light"] .agnes-empty {
  border-color: rgba(16, 24, 40, 0.14);
  color: #667085;
}

[data-dsh-agnes-studio] .agnes-cover-grid {
  grid-template-columns: minmax(0, 1fr) 340px;
  align-items: stretch;
}
[data-dsh-agnes-studio] .agnes-cover-grid > .agcv-form {
  order: 2;
  min-width: 0;
}
[data-dsh-agnes-studio] .agnes-cover-grid > .agcv-preview {
  order: 1;
  min-width: 0;
}
@media (max-width: 1080px) {
  [data-dsh-agnes-studio] .agnes-cover-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  [data-dsh-agnes-studio] .agnes-cover-grid > .agcv-form { order: 1; }
  [data-dsh-agnes-studio] .agnes-cover-grid > .agcv-preview { order: 2; }
}

[data-dsh-agnes-studio] .pe-types {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
[data-dsh-agnes-studio] .pe-type {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(226, 231, 245, 0.82);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
  min-width: 0;
}
[data-dsh-agnes-studio] .pe-type:hover { background: rgba(255, 255, 255, 0.08); }
[data-dsh-agnes-studio] .pe-type.active {
  border-color: rgba(124, 148, 255, 0.6);
  background: rgba(108, 132, 255, 0.18);
  color: #eef2ff;
}
[data-dsh-agnes-studio] .pe-type-icon { font-size: 14px; line-height: 1; }
[data-dsh-agnes-studio] .pe-result {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
[data-dsh-agnes-studio] .pe-result-text {
  padding: 12px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.07);
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  max-height: 52vh;
  overflow: auto;
}
[data-dsh-agnes-studio] .pe-result-actions { display: flex; gap: 8px; flex-wrap: wrap; }
[data-dsh-agnes-studio] .pe-history { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
[data-dsh-agnes-studio] .pe-history-title { font-size: 12px; font-weight: 600; color: rgba(214, 224, 244, 0.8); }
[data-dsh-agnes-studio] .pe-history-item {
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.06);
  cursor: pointer;
}
[data-dsh-agnes-studio] .pe-history-item:hover { background: rgba(255, 255, 255, 0.08); }
[data-dsh-agnes-studio] .pe-history-meta { font-size: 11px; color: rgba(180, 194, 220, 0.6); }
[data-dsh-agnes-studio] .pe-history-idea {
  font-size: 11.5px;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgba(226, 231, 245, 0.86);
}

[data-dsh-agnes-studio] .agnes-split input[type="file"] {
  width: 100%;
  box-sizing: border-box;
  font-size: 11.5px;
  color: rgba(214, 224, 244, 0.75);
  background: rgba(255, 255, 255, 0.04);
  border: 1px dashed rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  padding: 6px 8px;
  cursor: pointer;
}
[data-dsh-agnes-studio] .agnes-split input[type="file"]::file-selector-button {
  margin-right: 10px;
  padding: 5px 12px;
  border-radius: 9px;
  border: 1px solid rgba(140, 170, 255, 0.35);
  background: linear-gradient(180deg, rgba(120, 150, 255, 0.28), rgba(96, 128, 240, 0.18));
  color: #eaf0ff;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: background 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-split input[type="file"]::file-selector-button:hover {
  background: linear-gradient(180deg, rgba(140, 170, 255, 0.4), rgba(110, 140, 250, 0.26));
}
[data-ag-theme="light"] .agnes-split input[type="file"] {
  background: #fff;
  border-color: rgba(16, 24, 40, 0.16);
  color: #344054;
}

/* ── 1 · 文本框 ─────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
[data-dsh-agnes-studio] textarea,
[data-dsh-agnes-studio] select {
  background: rgba(255, 255, 255, 0.055) !important;
  border: 1px solid rgba(255, 255, 255, 0.13) !important;
  color: rgba(238, 242, 250, 0.94) !important;
  border-radius: 12px !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06) !important;
  font-family: inherit !important;
  transition: border-color 0.15s ease, background 0.15s ease !important;
}

[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
[data-dsh-agnes-studio] select {
  height: 34px !important;
  padding: 0 12px !important;
  font-size: 12.5px !important;
}

[data-dsh-agnes-studio] textarea {
  padding: 10px 12px !important;
  font-size: 12.5px !important;
  line-height: 1.6 !important;
  resize: vertical;
}

/* ── 2 · 占位符 ─────────────────────────────────────────────────────── */
[data-dsh-agnes-studio] input::placeholder,
[data-dsh-agnes-studio] textarea::placeholder {
  color: rgba(180, 194, 220, 0.42) !important;
}

/* ── 3 · 聚焦态：单一强调色（靛蓝） ──────────────────────────────────── */
[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):focus,
[data-dsh-agnes-studio] textarea:focus,
[data-dsh-agnes-studio] select:focus {
  border-color: rgba(124, 148, 255, 0.7) !important;
  background: rgba(255, 255, 255, 0.085) !important;
  box-shadow: 0 0 0 3px rgba(98, 122, 255, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
  outline: none !important;
}

/* ── 4 · 下拉框：去掉系统箭头，换成内联 SVG ──────────────────────────── */
[data-dsh-agnes-studio] select {
  appearance: none !important;
  -webkit-appearance: none !important;
  padding-right: 32px !important;
  background-image: url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 16 16' fill='none' stroke='%23b7c4dc' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6l4 4 4-4'/%3E%3C/svg%3E") !important;
  background-repeat: no-repeat !important;
  background-position: right 11px center !important;
  background-size: 12px 12px !important;
  cursor: pointer;
}
/* <option> 是原生弹层，不继承 select 的背景与颜色，必须显式声明。
   背景走主题变量：暗色 #151d36、亮色 #ffffff，两种主题都不再出现
   「文字与背景同色」（issue #2）。 */
[data-dsh-agnes-studio] select option {
  background: var(--ag-panel-solid, #1b2132);
  color: var(--ag-text, #eef2fa);
}

/* ── 5 · 文件选择 ───────────────────────────────────────────────────── */
[data-dsh-agnes-studio] input[type="file"] {
  background: rgba(255, 255, 255, 0.045) !important;
  border: 1px dashed rgba(255, 255, 255, 0.16) !important;
  border-radius: 12px !important;
  color: rgba(214, 224, 244, 0.62) !important;
  font-size: 11.5px !important;
  font-family: inherit !important;
  padding: 6px 8px !important;
  width: 100%;
  box-sizing: border-box;
  cursor: pointer;
}
[data-dsh-agnes-studio] input[type="file"]::file-selector-button {
  margin-right: 10px !important;
  padding: 5px 13px !important;
  border-radius: 9px !important;
  border: 1px solid rgba(140, 170, 255, 0.4) !important;
  background: linear-gradient(180deg, rgba(126, 154, 255, 0.34), rgba(98, 128, 240, 0.22)) !important;
  color: #f0f4ff !important;
  font-size: 11.5px !important;
  font-family: inherit !important;
  cursor: pointer;
  transition: background 0.15s ease;
}
[data-dsh-agnes-studio] input[type="file"]::file-selector-button:hover {
  background: linear-gradient(180deg, rgba(146, 172, 255, 0.46), rgba(112, 142, 250, 0.3)) !important;
}
[data-dsh-agnes-studio] input[type="file"]::-webkit-file-upload-button {
  margin-right: 10px;
  padding: 5px 13px;
  border-radius: 9px;
  border: 1px solid rgba(140, 170, 255, 0.4);
  background: rgba(112, 142, 250, 0.28);
  color: #f0f4ff;
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
}

/* ── 6 · 勾选框 / 单选框 ────────────────────────────────────────────── */
[data-dsh-agnes-studio] input[type="checkbox"],
[data-dsh-agnes-studio] input[type="radio"] {
  accent-color: #6f8cff !important;
  cursor: pointer;
}

/* ── 7 · 表单里的裸按钮（没带 agnes-btn 的）也统一成次要按钮外观 ──────── */
[data-dsh-agnes-studio] .agnes-split-params-body button:not(.agnes-btn):not(.agnes-split-toggle):not([class*="card"]):not([class*="tab"]),
[data-dsh-agnes-studio] .toolbox-page button:not(.agnes-btn):not([class*="tab"]):not([class*="type"]) {
  border-radius: 10px !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
  background: rgba(255, 255, 255, 0.07) !important;
  color: rgba(234, 240, 255, 0.9) !important;
  font-size: 12px !important;
  font-family: inherit !important;
}

[data-dsh-agnes-studio] .agnes-file {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 5px 6px 5px 5px;
  border-radius: 12px;
  border: 1px dashed rgba(255, 255, 255, 0.13);
  background: rgba(255, 255, 255, 0.03);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
[data-dsh-agnes-studio] .agnes-file:hover {
  border-color: rgba(140, 170, 255, 0.45);
  background: rgba(255, 255, 255, 0.05);
}
[data-dsh-agnes-studio] .agnes-file-btn {
  flex: 0 0 auto;
  padding: 5px 12px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.08);
  color: rgba(238, 242, 250, 0.92);
  font-size: 11.5px;
  white-space: nowrap;
}
[data-dsh-agnes-studio] .agnes-file:hover .agnes-file-btn {
  border-color: rgba(140, 170, 255, 0.4);
  background: rgba(126, 154, 255, 0.16);
}
[data-dsh-agnes-studio] .agnes-file-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: rgba(180, 194, 220, 0.55);
}
[data-ag-theme="light"] [data-dsh-agnes-studio] .agnes-file {
  border-color: rgba(16, 24, 40, 0.16);
  background: #fff;
}
[data-ag-theme="light"] [data-dsh-agnes-studio] .agnes-file-btn {
  background: #f2f4f7;
  border-color: rgba(16, 24, 40, 0.14);
  color: #344054;
}
[data-ag-theme="light"] [data-dsh-agnes-studio] .agnes-file-name { color: #667085; }

[data-dsh-agnes-studio] .agnes-split-params-body > .wechat-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .parse-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .split-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .deai-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .vpt-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .bgvideo-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .mv-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .agnes-section,
[data-dsh-agnes-studio] .agnes-split-params-body > .vidbee-form,
[data-dsh-agnes-studio] .agnes-split-params-body > .tts-form,
[data-dsh-agnes-studio] .agnes-split-params-body > .broll-panel {
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
  margin: 0 !important;
  border-radius: 0 !important;
}
[data-dsh-agnes-studio] .agnes-split-params-body > .wechat-section > h4,
[data-dsh-agnes-studio] .agnes-split-params-body > .parse-section > h4,
[data-dsh-agnes-studio] .agnes-split-params-body > .split-section > h4,
[data-dsh-agnes-studio] .agnes-split-params-body > .bgvideo-section > h4,
[data-dsh-agnes-studio] .agnes-split-params-body > .mv-section > h4,
[data-dsh-agnes-studio] .agnes-split-params-body > .vpt-section > h4 {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 600;
  color: rgba(226, 232, 245, 0.82);
  letter-spacing: 0.01em;
}

/* ── 次要按钮：浅色叠加，不是纯白 ───────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-btn-secondary {
  background: rgba(255, 255, 255, 0.075) !important;
  border: 1px solid rgba(255, 255, 255, 0.14) !important;
  color: rgba(234, 240, 252, 0.88) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
}
[data-dsh-agnes-studio] .agnes-btn-secondary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.13) !important;
  border-color: rgba(140, 170, 255, 0.5) !important;
  color: #ffffff !important;
}

/* ── 幽灵按钮：只留描边 ────────────────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-btn-ghost {
  background: transparent !important;
  border: 1px solid rgba(255, 255, 255, 0.13) !important;
  color: rgba(226, 233, 248, 0.82) !important;
  box-shadow: none !important;
}
[data-dsh-agnes-studio] .agnes-btn-ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08) !important;
  border-color: rgba(140, 170, 255, 0.45) !important;
  color: #ffffff !important;
}

/* ── 主按钮：单一强调色渐变（靛蓝 → 青），不做纯白 ──────────────────── */
[data-dsh-agnes-studio] .agnes-btn-primary {
  background: linear-gradient(135deg, #5a6bf0 0%, #6b7dfa 52%, #2fbcd6 130%) !important;
  border: 1px solid rgba(150, 175, 255, 0.42) !important;
  color: #ffffff !important;
  border-radius: 999px !important;
  box-shadow: 0 10px 22px -16px rgba(70, 100, 240, 0.95), inset 0 1px 0 rgba(255, 255, 255, 0.2) !important;
}
[data-dsh-agnes-studio] .agnes-btn-primary:hover:not(:disabled) {
  background: linear-gradient(135deg, #6a7bf5 0%, #7b8dff 52%, #40cbe2 130%) !important;
}
[data-dsh-agnes-studio] .agnes-btn:disabled {
  opacity: 0.45 !important;
  filter: saturate(0.6);
}

/* ── 小号按钮不要被拉成圆形胶囊 ─────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-btn-sm {
  border-radius: 10px !important;
  height: 30px !important;
  padding: 0 12px !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
}

/* ── 配置行里的按钮排成一行等宽 ──────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-mcfg-row .agnes-btn {
  border-radius: 10px !important;
  white-space: nowrap;
}

/* ── 徽标 / 状态胶囊：深色下别用白底 ────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-badge,
[data-dsh-agnes-studio] .wechat-badge,
[data-dsh-agnes-studio] .split-badge,
[data-dsh-agnes-studio] .parse-badge,
[data-dsh-agnes-studio] .bgvideo-badge,
[data-dsh-agnes-studio] .mv-badge {
  background: rgba(255, 255, 255, 0.09) !important;
  border: 1px solid rgba(255, 255, 255, 0.12) !important;
  color: rgba(226, 233, 248, 0.85) !important;
  border-radius: 999px !important;
}

/* ── 模式卡片：选中态走主强调色 ─────────────────────────────────────── */
[data-dsh-agnes-studio] .agnes-mode-card.active {
  background: linear-gradient(135deg, rgba(96, 120, 255, 0.92), rgba(120, 150, 255, 0.82) 55%, rgba(64, 203, 226, 0.75)) !important;
  border-color: rgba(150, 175, 255, 0.55) !important;
  color: #ffffff !important;
  box-shadow: 0 12px 26px -16px rgba(80, 110, 255, 0.9), inset 0 1px 0 rgba(255, 255, 255, 0.22) !important;
}
[data-dsh-agnes-studio] .agnes-mode-card.active .agnes-mode-icon,
[data-dsh-agnes-studio] .agnes-mode-card.active .agnes-mode-desc {
  color: rgba(244, 248, 255, 0.9) !important;
}
[data-dsh-agnes-studio] .agnes-mode-card {
  background: rgba(255, 255, 255, 0.045) !important;
  border: 1px solid rgba(255, 255, 255, 0.09) !important;
}
[data-dsh-agnes-studio] .agnes-mode-card:hover {
  border-color: rgba(140, 170, 255, 0.45) !important;
  background: rgba(255, 255, 255, 0.075) !important;
}
[data-dsh-agnes-studio] .agnes-mode-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
}
[data-dsh-agnes-studio] .agnes-mode-icon svg { width: 18px; height: 18px; }

/* ── 口播：整页可滚动，参数不再被裁掉 ──────────────────────────────── */
[data-dsh-agnes-studio] .agnes-anchor-grid {
  grid-template-columns: minmax(320px, 420px) minmax(0, 1fr) !important;
  gap: 14px !important;
  align-items: start !important;
  padding: 14px 16px 18px !important;
  overflow: auto;
  min-height: 0;
  flex: 1;
}
[data-dsh-agnes-studio] .agnes-anchor-col { min-width: 0; }

/* ── 空状态图标统一尺寸（SVG 替换 emoji 后）──────────────────────────── */
[data-dsh-agnes-studio] .agnes-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
[data-dsh-agnes-studio] .agnes-empty-icon svg { width: 22px; height: 22px; }

[data-dsh-agnes-studio] .agnes-mode-cards {
  grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
  gap: 8px !important;
}
[data-dsh-agnes-studio] .agnes-mode-card {
  padding: 10px 11px !important;
  gap: 4px !important;
}
[data-dsh-agnes-studio] .agnes-mode-card .agnes-mode-desc {
  font-size: 10.5px !important;
  line-height: 1.45 !important;
}
[data-dsh-agnes-studio] .agnes-anchor-col .agnes-textarea {
  min-height: 84px !important;
}
`
