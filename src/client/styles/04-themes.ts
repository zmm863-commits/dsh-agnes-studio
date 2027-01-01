/**
 * 第 4/12 层 — 04-themes
 *
 * 职责：主题：暗色精修 / 模块配色 / 浅色（白玻璃） / 对比度修复 / 渐变与主题切换。
 * 合并来源（顺序即层叠顺序，逐字拼接、未重排）：06-dark.ts + 07-module.ts + 08-light.ts + 09-contrast.ts + 10-gradients.ts（原第 6–10 层）。
 * 原层文件已删除；层合并阶段的拼接 CSS 与旧 36 文件结构规范化后逐字节一致
 * （scripts/style-audit.mjs --verify-exact 曾断言通过，基线见 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层移除了 61 条被覆盖声明、12 条整规则。依据：同一选择器列表 + 同一上下文（@media/@supports/@layer/@container 链）下，
 * 同一属性后写胜出、!important 恒胜（不论先后），因此被覆盖的早声明永远不会生效；
 * 只删这种声明，不改值、不换选择器、不跨上下文推断，最终有效声明集合逐条不变
 * （scripts/style-audit.mjs --verify scripts/style-baseline.css 校验）。文内 `[去重]` 注释即被删处。
 */
export const THEMES_CSS = `/* ═══════════════════════════════════════════════════════════════════════
   v3 — cinematic dark studio
   Layering rule: surface-0 (void) → 1 (card) → 2 (raised) → 3 (hover) → 4 (active).
   Colour rule: violet = primary/action, cyan = image, pink = video. Accent is
   scarce so it always points at the next action.
   ═══════════════════════════════════════════════════════════════════════ */

/* --- title bar: dark with a gradient hairline, not a purple slab ------ */


.agnes-titlebar::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: var(--ag-grad-3);
  opacity: 0.9;
  background-size: 220% 100%;
  animation: ag-topflow 5s linear infinite;
  background-image: linear-gradient(90deg,
    transparent 0%, var(--ag-accent) 25%, #ffffff 50%, var(--ag-accent-2) 75%, transparent 100%);
}










/* --- tab bar: segmented pills with a glowing active state ------------- */












/* --- surfaces: cards that actually lift off the void ------------------ */



.agnes-left,
.agnes-right,
.agnes-center { background: transparent; }

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* --- controls: visible borders + a real focus state ------------------- */
.agnes-textarea,
.agnes-select,
.agnes-input-row input,
.agcv-field input,
.agcv-field textarea,
.agcv-field select,
.agc-node-text,
.agc-node-prompt {
  background: rgba(0, 0, 0, 0.42) !important;
  border: 1px solid var(--ag-line-strong) !important;
  border-radius: 10px !important;
  color: var(--ag-text) !important;
  font-size: 13px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.agnes-textarea::placeholder,
.agcv-field input::placeholder,
.agcv-field textarea::placeholder { color: rgba(169,169,196,0.42); }

.agnes-textarea:focus,
.agnes-select:focus,
.agcv-field input:focus,
.agcv-field textarea:focus,
.agcv-field select:focus,
.agc-node-text:focus,
.agc-node-prompt:focus {
  outline: none;
  border-color: var(--ag-accent) !important;
  box-shadow: 0 0 0 3px rgba(124, 92, 255, 0.22), 0 0 18px -6px rgba(124,92,255,0.8) !important;
  background: rgba(0, 0, 0, 0.55) !important;
}

/* --- buttons: three clear weights, primary glows ---------------------- */




.agnes-btn-primary:not(:disabled):hover {
  box-shadow: 0 14px 34px -12px rgba(124, 92, 255, 1), inset 0 1px 0 rgba(255,255,255,0.4);
  filter: brightness(1.08);
  animation: ag-border-spin 1.4s linear infinite, ag-pulse 1.6s ease-in-out infinite;
  transform: translateY(-1px);
}




.agnes-btn-secondary:not(:disabled):hover {
  background: var(--ag-surface-4);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}










/* --- canvas: coloured node grammar ----------------------------------- */








/* type colour on the node header + left edge */
.agc-node-text  .agc-node-head {
  background: linear-gradient(180deg, rgba(124,58,237,0.16), rgba(124,58,237,0.04)) !important;
}

.agc-node-image .agc-node-head {
  background: linear-gradient(180deg, rgba(8,145,178,0.18), rgba(8,145,178,0.04)) !important;
}

.agc-node-video .agc-node-head {
  background: linear-gradient(180deg, rgba(219,39,119,0.16), rgba(219,39,119,0.04)) !important;
}


/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */
.agc-node-image {
  border-color: rgba(8,145,178,0.38) !important;
}

.agc-node-video {
  border-color: rgba(219,39,119,0.35) !important;
}















/* --- cover: poster-wall preview -------------------------------------- */
.agcv-card {
  background: linear-gradient(180deg, var(--ag-surface-2), var(--ag-surface-1));
  border: 1px solid var(--ag-line-strong);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.06);
}



.agcv-preview {
  background:
    radial-gradient(600px 300px at 50% 0%, rgba(124,92,255,0.14), transparent 70%),
    repeating-linear-gradient(45deg, rgba(255,255,255,0.014) 0 12px, transparent 12px 24px),
    rgba(0, 0, 0, 0.35);
  border: 1px solid var(--ag-line-strong);
  min-height: 460px;
}





/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */



/* --- anchor: mode picker as cards ------------------------------------ */
.agnes-anchor .agnes-btn[title] {
  height: auto;
  min-height: 44px;
  line-height: 1.35;
  white-space: normal;
  text-align: center;
  border-radius: 12px;
  font-weight: 600;
  padding: 10px 12px;
}










/* --- misc polish ------------------------------------------------------ */





/* --- v3 sweep: components still on host theme tokens ---------------- */
.agnes-size-btn,
.agnes-ratio-btn,
.agnes-mode-btn,
.agnes-ref-chip,
.agnes-ref-chip-add,
.agnes-storyboard-card,
.agnes-setting-row {
  background: var(--ag-surface-2);
  border: 1px solid var(--ag-line-strong);
  color: var(--ag-text-2);
}

.agnes-size-btn { height: 32px; border-radius: 9px; font-size: 11.5px; font-weight: 600; }
.agnes-ratio-btn { height: 30px; border-radius: 9px; font-size: 11px; font-weight: 600; }

.agnes-size-btn:hover,
.agnes-ratio-btn:hover,
.agnes-mode-btn:hover,
.agnes-ref-chip-add:hover {
  background: var(--ag-surface-3);
  border-color: var(--ag-accent-2);
  color: var(--ag-text);
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* model picker: a proper card instead of a bare native select */







/* left rail: scene/asset items */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

.agnes-left { background: rgba(0, 0, 0, 0.32); }

.agnes-scene-item {
  background: var(--ag-surface-1);
  border: 1px solid var(--ag-line);
  border-radius: 10px;
  transition: all 0.15s ease;
}

.agnes-scene-item:hover {
  background: var(--ag-surface-2);
  border-color: var(--ag-accent-2);
}

.agnes-thumb {
  border: 1px solid var(--ag-line-strong);
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.4);
  transition: all 0.15s ease;
}


/* empty states: bigger, with a glowing disc behind the glyph */






/* action bar + status bar */
.agnes-action-bar {
  background: rgba(0, 0, 0, 0.35);
  border-top: 1px solid var(--ag-line);
}

.agnes-statusbar {
  background: rgba(0, 0, 0, 0.45);
  border-top: 1px solid var(--ag-line);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* settings rows */






/* canvas nodes: lift the body off the card so text reads */




/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* anchor mode picker: readable cards with a clear selected state */



/* --- cover: poster-frame empty state --------------------------------- */
.agcv-poster-slot {
  width: 210px;
  aspect-ratio: 3 / 4;
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-color: var(--ag-mod);
  border: 1.5px dashed var(--ag-line-2);
  background: linear-gradient(180deg, rgba(8,145,178,0.07), rgba(124,58,237,0.04));
  box-shadow: none;
}


.agcv-poster-slot .agnes-empty-icon {
  width: 64px;
  height: 64px;
  border-radius: 20px;
  font-size: 28px;
  margin-bottom: 6px;
}

.agcv-poster-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--ag-text-2);
}

.agcv-slot-row {
  display: flex;
  gap: 10px;
  margin-top: 14px;
}

.agcv-slot-mini {
  width: 54px;
  aspect-ratio: 3 / 4;
  border: 1px dashed var(--ag-line-strong);
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  border-color: var(--ag-line-2);
  background: rgba(255,255,255,0.6);
  color: var(--ag-dim);
}



/* --- v3: blanket form-control surface -------------------------------
   The drama/settings panels use plain <select>/<input> with no class, so
   per-class overrides kept missing them and they rendered with the host
   theme's indigo fill. Style every control inside the panel instead. */
[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(.agc-node-title),
[data-dsh-agnes-studio] select,
[data-dsh-agnes-studio] textarea {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-family: inherit !important;
  font-size: 12.5px !important;
  padding: 6px 9px !important;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(.agc-node-title):focus,
[data-dsh-agnes-studio] select:focus,
[data-dsh-agnes-studio] textarea:focus {
  outline: none !important;
  border-color: var(--ag-accent) !important;
  box-shadow: 0 0 0 3px rgba(124, 92, 255, 0.22) !important;
}

/* 原生下拉弹层（<option>）不继承容器背景色，必须显式给。
   这里用主题变量兜底而不是写死 #16161f —— 写死深色会让亮色主题下
   深字压深底（issue #2，对比度 1.036:1）。 */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

[data-dsh-agnes-studio] input[type="checkbox"] {
  accent-color: var(--ag-accent);
  width: 15px;
  height: 15px;
  cursor: pointer;
}

/* --- anchor: mode cards with an unmistakable selected state --------- */
.agnes-mode-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.agnes-mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 13px 14px;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: all 0.15s ease;
}

.agnes-mode-card:hover {
  border-color: var(--ag-line-2);
  color: var(--ag-t1);
  transform: translateY(-2px);
}


.agnes-mode-card .agnes-mode-icon { font-size: 20px; line-height: 1; }

.agnes-mode-card .agnes-mode-desc {
  font-size: 11px;
  font-weight: 400;
  line-height: 1.45;
  color: var(--ag-dim);
}



.agnes-mode-card.active .agnes-mode-desc {
  color: rgba(4, 18, 31, 0.82) !important;
}


/* --- anchor: two-column workbench so wide panels are not a void ------ */
.agnes-anchor-grid {
  display: grid;
  grid-template-columns: minmax(340px, 460px) 1fr;
  gap: 18px;
  align-items: start;
  padding: 16px;
}

@media (max-width: 1000px) {
  .agnes-anchor-grid { grid-template-columns: 1fr; }
}

.agnes-anchor-col { display: flex; flex-direction: column; gap: 14px; }

.agnes-anchor-card {
  border: 1px solid var(--ag-line-strong);
  border-radius: var(--ag-radius);
  background: linear-gradient(180deg, var(--ag-surface-2), var(--ag-surface-1));
  padding: 14px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.05);
}

.agnes-anchor-side {
  border: 1px solid var(--ag-line-strong);
  border-radius: var(--ag-radius);
  background:
    radial-gradient(600px 280px at 50% 0%, rgba(124,92,255,0.13), transparent 70%),
    rgba(0, 0, 0, 0.3);
  min-height: 460px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 20px;
}

.agnes-anchor-side video {
  width: 100%;
  border-radius: 12px;
  border: 1px solid rgba(190, 175, 255, 0.4);
  box-shadow: 0 24px 54px -22px rgba(0,0,0,1), 0 0 34px -14px rgba(124,92,255,0.8);
}


/* --- canvas node title: inline editable, never a form field ---------- */


.agc-node-title:hover {
  background: rgba(32, 74, 150, 0.06) !important;
}


.agc-node-title:focus {
  background: rgba(0, 0, 0, 0.5) !important;
  border-color: rgba(255, 255, 255, 0.4) !important;
  box-shadow: none !important;
}

/* node body text a touch taller so short paragraphs are not clipped */
.agc-node-text { min-height: 118px; }



/* ═══════════════════════════════════════════════════════════════════════
   v4 — 剪映式「浓烈创作感」
   每个模块一套主题色：标签、区块标题、主按钮、进度、空状态都跟着走。
   ═══════════════════════════════════════════════════════════════════════ */

/* --- module palettes: set on the panel root by the active tab --------- */
.agnes-root {
  --ag-mod-ink: #0e7490;
  --ag-mod: #7c5cff;
  --ag-mod-2: #a78bfa;
  --ag-mod-soft: rgba(124, 92, 255, 0.18);
  --ag-mod-glow: rgba(124, 92, 255, 0.65);
}
.agnes-mod-image      { --ag-mod-ink: #0e7490; --ag-mod: #22d3ee; --ag-mod-2: #67e8f9; --ag-mod-soft: rgba(34,211,238,0.18);  --ag-mod-glow: rgba(34,211,238,0.6); }
.agnes-mod-video      { --ag-mod-ink: #6d28d9; --ag-mod: #8b5cf6; --ag-mod-2: #c4b5fd; --ag-mod-soft: rgba(139,92,246,0.20);  --ag-mod-glow: rgba(139,92,246,0.7); }
.agnes-mod-storyboard { --ag-mod-ink: #be123c; --ag-mod: #fb7185; --ag-mod-2: #fda4af; --ag-mod-soft: rgba(251,113,133,0.18); --ag-mod-glow: rgba(251,113,133,0.6); }
.agnes-mod-anchor     { --ag-mod-ink: #047857; --ag-mod: #34d399; --ag-mod-2: #6ee7b7; --ag-mod-soft: rgba(52,211,153,0.18);  --ag-mod-glow: rgba(52,211,153,0.6); }
.agnes-mod-canvas     { --ag-mod-ink: #4338ca; --ag-mod: #6366f1; --ag-mod-2: #a5b4fc; --ag-mod-soft: rgba(99,102,241,0.20);  --ag-mod-glow: rgba(99,102,241,0.7); }
.agnes-mod-cover      { --ag-mod-ink: #b45309; --ag-mod: #fbbf24; --ag-mod-2: #fcd34d; --ag-mod-soft: rgba(251,191,36,0.18);  --ag-mod-glow: rgba(251,191,36,0.55); }
.agnes-mod-expert     { --ag-mod-ink: #7e22ce; --ag-mod: #c084fc; --ag-mod-2: #d8b4fe; --ag-mod-soft: rgba(192,132,252,0.18); --ag-mod-glow: rgba(192,132,252,0.6); }
.agnes-mod-settings   { --ag-mod-ink: #475569; --ag-mod: #94a3b8; --ag-mod-2: #cbd5e1; --ag-mod-soft: rgba(148,163,184,0.18); --ag-mod-glow: rgba(148,163,184,0.5); }

/* the module colour also washes the whole panel very lightly */
.agnes-root::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 190px;
  pointer-events: none;
  z-index: 0;
  background: radial-gradient(900px 220px at 50% 0%, var(--ag-mod-soft), transparent 72%);
  opacity: 0.55;
}


.agnes-root > * { position: relative; z-index: 1; }

/* --- tabs: every module keeps its own colour -------------------------- */
.agnes-tab[data-tab="image"]      { --t: #22d3ee; --t2: #0ea5e9; --ts: rgba(34,211,238,0.16); }
.agnes-tab[data-tab="video"]      { --t: #8b5cf6; --t2: #a78bfa; --ts: rgba(139,92,246,0.18); }
.agnes-tab[data-tab="storyboard"] { --t: #fb7185; --t2: #f472b6; --ts: rgba(251,113,133,0.16); }
.agnes-tab[data-tab="anchor"]     { --t: #34d399; --t2: #22d3ee; --ts: rgba(52,211,153,0.16); }
.agnes-tab[data-tab="canvas"]     { --t: #6366f1; --t2: #8b5cf6; --ts: rgba(99,102,241,0.18); }
.agnes-tab[data-tab="cover"]      { --t: #fbbf24; --t2: #f59e0b; --ts: rgba(251,191,36,0.16); }
.agnes-tab[data-tab="expert"]     { --t: #c084fc; --t2: #a855f7; --ts: rgba(192,132,252,0.16); }
.agnes-tab[data-tab="settings"]   { --t: #94a3b8; --t2: #64748b; --ts: rgba(148,163,184,0.16); }



.agnes-tab .agnes-tab-icon {
  filter: none;
  font-size: 15px;
}




/* --- section titles: colour dot + bold, 剪映式分区感 ------------------ */

.agnes-section-title::before {
  content: '';
  flex: 0 0 auto;
  width: 14px;
  height: 2px;
  border-radius: 2px;
  box-shadow: none;
  background: var(--ag-mod-ink, #0e7490);
}


/* --- cards: chunkier, tinted, more presence --------------------------- */
.agcv-card,
.agnes-anchor-card,
.agnes-mode-card,
.agnes-setting-row {
  border-radius: 16px;
}

.agnes-anchor-card,
.agcv-card {
  border-color: rgba(255, 255, 255, 0.13);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* --- primary action uses the module colour --------------------------- */
.agnes-root .agnes-btn-primary {
  border-color: rgba(255, 255, 255, 0.32);
  background: var(--ag-grad) !important;
  border: 1px solid transparent !important;
  color: #fff !important;
  border-radius: 999px !important;
  height: 40px !important;
  font-weight: 700;
  box-shadow: var(--ag-glow-accent) !important;
}


.agnes-root .agnes-btn-primary:not(:disabled):hover {
  filter: brightness(1.06);
  transform: translateY(-1px);
  box-shadow: 0 14px 32px -14px rgba(8, 145, 178, 0.75) !important;
}


/* --- progress / accents follow the module ---------------------------- */



/* --- empty states: bigger, colourful -------------------------------- */


/* --- selected states take the module colour -------------------------- */
.agnes-size-btn.active,
.agnes-ratio-btn.active,
.agnes-mode-btn.active,
.agcv-style.active,

.agnes-size-btn.active,
.agnes-ratio-btn.active,
.agnes-mode-btn.active {
  background: linear-gradient(135deg, var(--ag-mod), var(--ag-mod-2));
  border-color: rgba(255, 255, 255, 0.35);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */


/* --- focus ring picks up the module colour --------------------------- */
.agnes-root :focus-visible { box-shadow: 0 0 0 3px var(--ag-mod-soft), 0 0 0 1px var(--ag-mod); }

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* --- titlebar icon adopts the module colour -------------------------- */




/* --- badges/chips are punchier --------------------------------------- */






/* --- node grammar keeps its own colours (not the module's) ----------- */




.agc-node-foot .agnes-btn-primary {
  background: linear-gradient(135deg, rgba(124,92,255,0.95), rgba(167,139,250,0.85));
}

/* --- anchor side preview + cover preview: module tint ---------------- */
.agnes-anchor-side,
.agcv-preview {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-color: rgba(255, 255, 255, 0.14);
}




/* --- anchor params: label sits with its control, never split --------- */
.agnes-param-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px 14px;
  align-items: end;
}

.agnes-param {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.agnes-param-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ag-text-2);
}

.agnes-param-control { width: 100%; }

.agnes-param-check {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
  cursor: pointer;
}


/* ═══════════════════════════════════════════════════════════════════════
   v5 — 光洁科技感（对齐 soft.zmm168.top 的视觉语言）
   浅色底 + 半透明白面板 + 青色主色 + 渐变 CTA + HUD 角标 + 等宽大写微标签。
   ═══════════════════════════════════════════════════════════════════════ */



/* faint engineering grid behind everything */
[data-dsh-agnes-studio]:where(.agnes-root)::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(32, 74, 150, 0.045) 1px, transparent 1px),
    linear-gradient(90deg, rgba(32, 74, 150, 0.045) 1px, transparent 1px);
  background-size: 28px 28px;
  mask-image: radial-gradient(circle at 50% 0%, #000 0%, transparent 78%);
  z-index: 0;
}



/* --- title bar: white glass, navy type, mono subtitle ---------------- */












/* --- tabs: white pills, gradient active ------------------------------ */








/* --- section titles: mono uppercase eyebrow (as on the reference) ---- */





/* --- cards: white glass + HUD corner brackets ------------------------ */
.agcv-card,
.agnes-anchor-card {
  position: relative;
  border: 1px solid var(--ag-line);
  border-radius: var(--ag-radius);
  background: var(--ag-panel-strong);
  box-shadow: var(--ag-glow-soft);
  backdrop-filter: blur(8px);
  padding: 16px;
}

.agcv-card::before,
.agnes-anchor-card::before,
.agcv-preview::before,
.agnes-anchor-side::before {
  content: '';
  position: absolute;
  top: 9px;
  left: 9px;
  width: 16px;
  height: 16px;
  border: 2px solid var(--ag-mod, var(--ag-accent));
  border-right: 0;
  border-bottom: 0;
  border-radius: 6px 0 0 0;
  opacity: 0.7;
  pointer-events: none;
}

.agcv-card::after,
.agnes-anchor-card::after,
.agcv-preview::after,
.agnes-anchor-side::after {
  content: '';
  position: absolute;
  bottom: 9px;
  right: 9px;
  width: 16px;
  height: 16px;
  border: 2px solid var(--ag-mod, var(--ag-accent));
  border-left: 0;
  border-top: 0;
  border-radius: 0 0 6px 0;
  opacity: 0.7;
  pointer-events: none;
}



/* --- buttons: gradient pill CTA -------------------------------------- */






.agnes-btn-secondary:not(:disabled):hover {
  border-color: var(--ag-accent) !important;
  color: var(--ag-accent) !important;
}






/* --- form controls: white fields, cyan focus ------------------------- */
[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(.agc-node-title),
[data-dsh-agnes-studio] select,
[data-dsh-agnes-studio] textarea {
  background: #ffffff !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-t1) !important;
  border-radius: var(--ag-radius-sm) !important;
  box-shadow: inset 0 1px 2px rgba(24, 50, 100, 0.04);
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

[data-dsh-agnes-studio] input:not(.agc-node-title):focus,
[data-dsh-agnes-studio] select:focus,
[data-dsh-agnes-studio] textarea:focus {
  border-color: var(--ag-accent) !important;
  box-shadow: 0 0 0 3px rgba(8, 145, 178, 0.16) !important;
}

/* --- empty states: gradient icon chip ------------------------------- */





/* --- cover / anchor preview: white HUD panels ----------------------- */
.agcv-preview,
.agnes-anchor-side {
  position: relative;
  background:
    radial-gradient(620px 300px at 50% 0%, var(--ag-mod-soft), transparent 68%),
    var(--ag-panel-strong);
  border: 1px solid var(--ag-line);
  border-radius: var(--ag-radius);
  box-shadow: var(--ag-glow-soft);
  backdrop-filter: blur(8px);
}








.agcv-style.active {
  background: linear-gradient(120deg, var(--ag-mod), var(--ag-mod-2));
  border-color: transparent;
  color: #fff;
  box-shadow: 0 10px 24px -14px var(--ag-mod-glow);
}

/* --- anchor mode cards ---------------------------------------------- */
.agnes-mode-card {
  position: relative;
  background: var(--ag-panel-strong);
  border: 1px solid var(--ag-line);
  border-radius: var(--ag-radius);
  color: var(--ag-t2);
  box-shadow: var(--ag-glow-soft);
}








/* --- canvas: light engineering surface ------------------------------ */










.agc-node-text,
.agc-node-prompt {
  background: #ffffff !important;
  border: 1px solid var(--ag-line) !important;
  color: var(--ag-t2) !important;
  box-shadow: none !important;
}

.agc-node-text:focus,
.agc-node-prompt:focus {
  border-color: var(--ag-accent) !important;
  box-shadow: 0 0 0 3px rgba(8,145,178,0.16) !important;
}










/* --- misc: light surfaces for rails, bars, badges ------------------- */
.agnes-left, .agnes-right {
  background: rgba(255, 255, 255, 0.5);
  border-color: var(--ag-line);
}

.agnes-left-header,
.agnes-action-bar,
.agnes-statusbar
{ color: var(--ag-muted); }

.agnes-action-bar, .agnes-statusbar {
  background: rgba(255, 255, 255, 0.62);
  border-color: var(--ag-line);
}

.agnes-statusbar { font-family: var(--ag-font-mono); font-size: 10.5px; letter-spacing: 0.06em; color: var(--ag-dim); }








.agnes-keyguide-note, .agnes-keyguide-step { color: #6b7280; }




.agnes-scene-item, .agnes-thumb, .agnes-storyboard-card {
  background: #ffffff;
  border: 1px solid var(--ag-line);
  box-shadow: 0 2px 8px -6px rgba(24, 50, 100, 0.5);
}

.agnes-scene-item:hover, .agnes-thumb:hover { border-color: var(--ag-accent); box-shadow: var(--ag-glow-accent); }

.agnes-size-btn, .agnes-ratio-btn, .agnes-mode-btn {
  background: #ffffff;
  border: 1px solid var(--ag-line-2);
  color: var(--ag-muted);
}

.agnes-size-btn.active, .agnes-ratio-btn.active, .agnes-mode-btn.active {
  background: linear-gradient(120deg, var(--ag-mod), var(--ag-mod-2));
  border-color: transparent;
  color: #fff;
  box-shadow: 0 10px 24px -14px var(--ag-mod-glow);
}

.angles-progress-fill, .agnes-progress-fill {
  background: var(--ag-grad) !important;
  box-shadow: none;
}











.agdp-next {
  background: var(--ag-panel-strong);
  border: 1px solid var(--ag-line);
  box-shadow: var(--ag-glow-soft);
  border-radius: var(--ag-radius);
}








/* scrollbars for light surfaces */






/* --- v5 canvas polish: ports + node headers on the light surface ----- */









.agc-node-text  { border-color: rgba(124,58,237,0.35) !important; }







/* HUD corner marks on the canvas viewport = instrument-panel feel */
.agc-viewport::before,
.agc-viewport::after {
  content: '';
  position: absolute;
  width: 22px;
  height: 22px;
  border: 2px solid var(--ag-accent);
  opacity: 0.45;
  pointer-events: none;
  z-index: 5;
}
.agc-viewport::before { top: 10px; left: 10px; border-right: 0; border-bottom: 0; border-radius: 8px 0 0 0; }
.agc-viewport::after { bottom: 10px; right: 10px; border-left: 0; border-top: 0; border-radius: 0 0 8px 0; }

/* centre preview stage gets HUD brackets + a mono status line */

.agnes-preview-area::before,
.agnes-preview-area::after {
  content: '';
  position: absolute;
  width: 22px;
  height: 22px;
  border: 2px solid var(--ag-mod, var(--ag-accent));
  opacity: 0.4;
  pointer-events: none;
}
.agnes-preview-area::before { top: 12px; left: 12px; border-right: 0; border-bottom: 0; border-radius: 8px 0 0 0; }
.agnes-preview-area::after { bottom: 12px; right: 12px; border-left: 0; border-top: 0; border-radius: 0 0 8px 0; }

.agnes-skeleton-text,
.agnes-empty-desc {
  font-family: var(--ag-font-mono);
  font-size: 11px;
  letter-spacing: 0.04em;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}


/* --- v5 contrast fixes (found by the contrast audit) ------------------ */
.agnes-left-header {
  color: var(--ag-t1) !important;
  background: rgba(255, 255, 255, 0.72) !important;
  border-bottom: 1px solid var(--ag-line) !important;
  font-weight: 700;
}



.agnes-empty-desc, .agnes-skeleton-text { color: var(--ag-muted) !important; }




.agnes-mode-card.active {
  background: linear-gradient(120deg, var(--ag-mod), var(--ag-mod-2));
  border-color: transparent;
  color: #fff;
  box-shadow: 0 14px 30px -16px var(--ag-mod-glow);
}

.agnes-progress-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.3s ease;
  background: var(--ag-grad) !important;
  box-shadow: none;
}

.agnes-thumb:hover {
  transform: scale(1.03);
  border-color: var(--ag-accent);
  box-shadow: var(--ag-glow-accent);
}

/* ── 原生下拉弹层：亮色主题显式对齐（issue #2）─────────────────────────
   <option> 不继承容器样式，浏览器按 color-scheme + 显式 background/color 画。
   亮色下必须给白底深字，否则继承暗色兜底 → 深字压深底，展开项不可读。
   两条都要：color-scheme 管浏览器自绘的其它原生控件，background/color 管
   option 本体；缺任一条在部分浏览器上仍会漏。 */
[data-ag-theme="light"][data-dsh-agnes-studio] select option {
  background: #ffffff !important;
  color: #0c1a33 !important;
}
[data-dsh-agnes-studio]:where(.agnes-root) { color-scheme: light; }
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) { color-scheme: dark; }
/* ═══════════════════════════════════════════════════════════════════════
   v6 — 结构大动：顶部标签 → 左侧竖向导航栏
   内容区因此拿到完整宽度（画布/封面/短剧尤其受益）。
   ═══════════════════════════════════════════════════════════════════════ */

.agnes-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.agnes-rail {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  flex-direction: column;
  align-items: stretch;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  background: rgba(255, 255, 255, 0.55);
  border-right: 1px solid var(--ag-line);
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* 导航分组：组内紧凑，组间靠标题与间距拉开层级 */
.agnes-rail-group {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  flex-direction: column;
  gap: 6px;
}

.agnes-rail-group-label {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  color: var(--ag-text-3, rgba(169, 169, 196, 0.55));
  user-select: none;
}

.agnes-rail-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border: 1px solid transparent;
  border-radius: 14px;
  background: transparent;
  color: var(--ag-muted);
  font-family: inherit;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  cursor: pointer;
  position: relative;
  transition: all 0.16s var(--ag-ease);
}

.agnes-rail-icon {
  font-size: 20px;
  line-height: 1;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
}

.agnes-rail-label { /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */ letter-spacing: 0.01em; }

.agnes-rail-item:hover {
  background: #ffffff;
  border-color: var(--ag-line);
  color: var(--ag-t1);
  box-shadow: 0 6px 16px -12px rgba(24, 50, 100, 0.6);
}

.agnes-rail-item:hover .agnes-rail-icon { filter: none; }

.agnes-rail-item.active {
  background: #ffffff;
  border-color: var(--ag-line-2);
  color: var(--ag-t1);
  box-shadow: 0 10px 24px -16px rgba(24, 50, 100, 0.7);
  animation: ag-glow-breathe 3.6s ease-in-out infinite;
}


.agnes-rail-item.active .agnes-rail-icon { filter: none; }

/* module colour bar marks the current module */
.agnes-rail-item.active::before {
  content: '';
  position: absolute;
  left: -10px;
  top: 50%;
  transform: translateY(-50%);
  width: 4px;
  height: 26px;
  border-radius: 0 4px 4px 0;
  background: linear-gradient(180deg, var(--ag-mod), var(--ag-mod-2));
  box-shadow: 0 0 12px var(--ag-mod-glow);
}

.agnes-titlebar-spacer { flex: 1; }

.agnes-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* module name shown in the header, next to the product name */
.agnes-titlebar-module {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--ag-mod-soft);
  border: 1px solid var(--ag-mod);
  font-family: var(--ag-font-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ag-mod-ink, #0e7490) !important;
}


.agnes-titlebar-module::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  box-shadow: 0 0 8px var(--ag-mod-glow);
  background: var(--ag-mod-ink, #0e7490);
}


/* content surfaces now sit beside the rail */




/* --- module-tinted TEXT uses the dark ink variant (contrast) ---------- */









/* --- filled gradient chips keep WHITE text (ink is for tinted surfaces) --- */

/* tinted (non-gradient) chips take the dark ink */
.agnes-model-tag:not(.agnes-model-tag-free) {
  color: var(--ag-mod-ink, #0e7490) !important;
  background: var(--ag-mod-soft) !important;
  border-color: var(--ag-mod, #0891b2) !important;
}



.agnes-tabbar {
  padding: 12px 20px 0;
  background: rgba(255, 255, 255, 0.42);
  border-bottom: 1px solid var(--ag-line);
  color: var(--ag-muted);
  display: none;
}
/* ═══════════════════════════════════════════════════════════════════════
   v7 — 深色玻璃科技皮肤
   保留参考站的科技语言（HUD 角标 / 等宽微标签 / 青色主色 / 渐变 CTA /
   工程网格），但底色改为与 DSH 外壳同色系的深蓝玻璃：
   消除"暗外壳 + 白面板"的明暗撕裂，也无需再用重遮罩压暗全世界。
   ═══════════════════════════════════════════════════════════════════════ */
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root) {
  --ag-bg-0: #0b1020;
  --ag-bg-1: #101731;
  --ag-panel: rgba(21, 29, 54, 0.72);
  --ag-panel-solid: #151d36;
  --ag-panel-strong: rgba(26, 35, 62, 0.9);
  --ag-line: rgba(125, 170, 255, 0.14);
  --ag-line-2: rgba(125, 170, 255, 0.30);
  --ag-t1: #eaf1ff;
  --ag-t2: #b9c6e4;
  --ag-muted: #8496be;
  --ag-dim: #6b7ca3;
  --ag-accent: #22d3ee;
  --ag-accent-2: #8b5cf6;
  --ag-accent-3: #f472b6;
  --ag-grad: linear-gradient(120deg, #22d3ee, #8b5cf6);
  --ag-grad-3: linear-gradient(120deg, #22d3ee, #8b5cf6 55%, #f472b6);
  --ag-glow-accent: 0 12px 30px -14px rgba(34, 211, 238, 0.7);
  --ag-glow-soft: 0 24px 60px -30px rgba(0, 0, 0, 0.95);

  /* re-point the surface/text tokens every earlier layer reads */
  --ag-surface-0: #0b1020;
  --ag-surface-1: rgba(21, 29, 54, 0.72);
  --ag-surface-2: rgba(33, 44, 76, 0.62);
  --ag-surface-3: rgba(45, 58, 96, 0.72);
  --ag-surface-4: rgba(58, 74, 118, 0.8);
  --ag-text: #eaf1ff;
  --ag-text-1: #eef2fb;
  --ag-text-2: #b9c6e4;
  --ag-text-3: #8496be;
  --ag-line-strong: rgba(125, 170, 255, 0.30);
  /* on dark, module-tinted text uses the BRIGHT value, not the light-skin ink */
  --ag-mod-ink: var(--ag-mod);

  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  color: var(--ag-t1);
}
[data-ag-theme="dark"][data-dsh-agnes-studio]:where(.agnes-root)::after {
  background-image:
    linear-gradient(rgba(125, 170, 255, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(125, 170, 255, 0.055) 1px, transparent 1px);
  mask-image: radial-gradient(circle at 50% 0%, #000 0%, transparent 76%);
}
[data-ag-theme="dark"] /* --- header --------------------------------------------------------- */
.agnes-titlebar {
  background: rgba(16, 23, 45, 0.72);
  border-bottom: 1px solid var(--ag-line);
  color: var(--ag-t1);
}
[data-ag-theme="dark"] .agnes-titlebar-text {
  background: linear-gradient(90deg, #ffffff, #9fe9f7);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}
[data-ag-theme="dark"] .agnes-titlebar-btn {
  background: rgba(33, 44, 76, 0.7);
  border: 1px solid var(--ag-line);
  color: var(--ag-t2);
}
[data-ag-theme="dark"] .agnes-titlebar-btn:hover {
  background: rgba(244, 114, 182, 0.18);
  border-color: rgba(244, 114, 182, 0.5);
  color: #f9a8d4;
}
[data-ag-theme="dark"] /* --- rail ------------------------------------------------------------ */
.agnes-rail {
  background: rgba(13, 19, 38, 0.6);
  border-right: 1px solid var(--ag-line);
}
[data-ag-theme="dark"] .agnes-rail-item {
  color: var(--ag-muted);
}
[data-ag-theme="dark"] .agnes-rail-item:hover {
  background: rgba(33, 44, 76, 0.7);
  border-color: var(--ag-line);
  color: var(--ag-t1);
  box-shadow: none;
}
[data-ag-theme="dark"] .agnes-rail-item.active {
  background: linear-gradient(180deg, rgba(34, 211, 238, 0.16), rgba(139, 92, 246, 0.12));
  border-color: rgba(34, 211, 238, 0.42);
  color: #fff;
  box-shadow: 0 10px 26px -16px rgba(34, 211, 238, 0.9), inset 0 1px 0 rgba(255,255,255,0.10);
}
[data-ag-theme="dark"] /* --- cards / panels -------------------------------------------------- */
.agcv-card,
[data-ag-theme="dark"] .agnes-anchor-card,
[data-ag-theme="dark"] .agnes-mode-card,
[data-ag-theme="dark"] .agcv-preview,
[data-ag-theme="dark"] .agnes-anchor-side,
[data-ag-theme="dark"] .agdp-next {
  background: linear-gradient(180deg, rgba(33, 44, 76, 0.72), rgba(18, 26, 50, 0.82));
  border: 1px solid var(--ag-line);
  box-shadow: var(--ag-glow-soft), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  backdrop-filter: blur(10px);
}
[data-ag-theme="dark"] .agcv-card-title,
[data-ag-theme="dark"] .agnes-section-title { color: var(--ag-accent); }
[data-ag-theme="dark"] .agnes-section-title { color: var(--ag-t2); }
[data-ag-theme="dark"] .agcv-card-title { color: var(--ag-accent) !important; }
[data-ag-theme="dark"] /* HUD corners glow cyan on dark */
.agcv-card::before,
[data-ag-theme="dark"] .agcv-card::after,
[data-ag-theme="dark"] .agnes-anchor-card::before,
[data-ag-theme="dark"] .agnes-anchor-card::after,
[data-ag-theme="dark"] .agcv-preview::before,
[data-ag-theme="dark"] .agcv-preview::after,
[data-ag-theme="dark"] .agnes-anchor-side::before,
[data-ag-theme="dark"] .agnes-anchor-side::after {
  border-color: var(--ag-accent);
  opacity: 0.55;
  filter: drop-shadow(0 0 6px rgba(34, 211, 238, 0.55));
}
[data-ag-theme="dark"] /* --- form controls --------------------------------------------------- */
[data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not(.agc-node-title),
[data-ag-theme="dark"][data-dsh-agnes-studio] select,
[data-ag-theme="dark"][data-dsh-agnes-studio] textarea {
  background: rgba(9, 14, 30, 0.72) !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-t1) !important;
  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.45) !important;
}
[data-ag-theme="dark"][data-dsh-agnes-studio] input::placeholder,
[data-ag-theme="dark"][data-dsh-agnes-studio] textarea::placeholder { color: #6b7ca3 !important; }
[data-ag-theme="dark"][data-dsh-agnes-studio] select option { background: #131b33; color: var(--ag-t1); }
[data-ag-theme="dark"][data-dsh-agnes-studio] input:not(.agc-node-title):focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] select:focus,
[data-ag-theme="dark"][data-dsh-agnes-studio] textarea:focus {
  border-color: var(--ag-accent) !important;
  box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.20), inset 0 1px 3px rgba(0,0,0,0.45) !important;
}
[data-ag-theme="dark"] /* --- buttons --------------------------------------------------------- */
.agnes-btn-secondary {
  background: rgba(33, 44, 76, 0.7) !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-t2) !important;
}
[data-ag-theme="dark"] .agnes-btn-secondary:not(:disabled):hover {
  background: rgba(45, 58, 96, 0.85) !important;
  border-color: var(--ag-accent) !important;
  color: #fff !important;
}
[data-ag-theme="dark"] .agnes-btn-ghost {
  background: rgba(21, 29, 54, 0.5) !important;
  border: 1px solid var(--ag-line) !important;
  color: var(--ag-muted) !important;
}
[data-ag-theme="dark"] .agnes-btn-ghost:not(:disabled):hover {
  background: rgba(33, 44, 76, 0.8) !important;
  border-color: var(--ag-accent-2) !important;
  color: var(--ag-t1) !important;
}
[data-ag-theme="dark"] /* --- chips / badges -------------------------------------------------- */
.agnes-size-btn,
[data-ag-theme="dark"] .agnes-ratio-btn,
[data-ag-theme="dark"] .agnes-mode-btn,
[data-ag-theme="dark"] .agcv-style {
  background: rgba(21, 29, 54, 0.72);
  border: 1px solid var(--ag-line-2);
  color: var(--ag-t2);
}
[data-ag-theme="dark"] .agnes-size-btn.active,
[data-ag-theme="dark"] .agnes-ratio-btn.active,
[data-ag-theme="dark"] .agnes-mode-btn.active,
[data-ag-theme="dark"] .agcv-style.active,
[data-ag-theme="dark"] .agnes-mode-card.active {
  background: linear-gradient(120deg, var(--ag-mod), var(--ag-mod-2));
  border-color: transparent;
  color: #04121f;
  box-shadow: 0 10px 26px -14px var(--ag-mod-glow);
}
[data-ag-theme="dark"] .agnes-badge {
  background: rgba(34, 211, 238, 0.12) !important;
  border-color: rgba(34, 211, 238, 0.4) !important;
  color: #7ee7f7 !important;
}
[data-ag-theme="dark"] .agnes-badge-free {
  background: rgba(52, 211, 153, 0.14) !important;
  border-color: rgba(52, 211, 153, 0.45) !important;
  color: #6ee7b7 !important;
}
[data-ag-theme="dark"] .agnes-titlebar-module {
  color: var(--ag-mod) !important;
  background: color-mix(in srgb, var(--ag-mod) 14%, transparent) !important;
  border-color: color-mix(in srgb, var(--ag-mod) 45%, transparent) !important;
}
[data-ag-theme="dark"] .agnes-titlebar-module::before { background: var(--ag-mod); box-shadow: 0 0 8px var(--ag-mod-glow); }
[data-ag-theme="dark"] .agnes-model-info { background: rgba(21, 29, 54, 0.6); border: 1px solid var(--ag-line); }
[data-ag-theme="dark"] .agnes-model-tag-free { color: #04121f !important; }
[data-ag-theme="dark"] .agnes-model-tag:not(.agnes-model-tag-free) { color: var(--ag-mod) !important; background: rgba(21,29,54,.7) !important; }
[data-ag-theme="dark"] /* --- rails / bars / empty states ------------------------------------- */
.agnes-left,
[data-ag-theme="dark"] .agnes-right { background: rgba(13, 19, 38, 0.5); border-color: var(--ag-line); }
[data-ag-theme="dark"] .agnes-left-header,
[data-ag-theme="dark"] .agnes-action-bar,
[data-ag-theme="dark"] .agnes-statusbar { background: rgba(13, 19, 38, 0.7); border-color: var(--ag-line); }
[data-ag-theme="dark"] .agnes-left-header { color: var(--ag-t2) !important; background: rgba(13, 19, 38, 0.8) !important; }
[data-ag-theme="dark"] .agnes-statusbar { color: var(--ag-dim); }
[data-ag-theme="dark"] .agnes-empty-icon {
  background: linear-gradient(135deg, var(--ag-mod), var(--ag-mod-2));
  border: 1px solid rgba(255, 255, 255, 0.22);
  box-shadow: 0 22px 50px -20px var(--ag-mod), inset 0 1px 0 rgba(255,255,255,0.28);
  color: #04121f;
}
[data-ag-theme="dark"] .agnes-empty-title { color: var(--ag-t1); }
[data-ag-theme="dark"] .agnes-empty-desc,
[data-ag-theme="dark"] .agnes-skeleton-text { color: var(--ag-muted) !important; }
[data-ag-theme="dark"] /* --- canvas ---------------------------------------------------------- */
.agc-toolbar { background: rgba(13, 19, 38, 0.72); border-bottom: 1px solid var(--ag-line); }
[data-ag-theme="dark"] .agc-viewport {
  background-color: #070c18;
  background-image:
    radial-gradient(rgba(125, 170, 255, 0.20) 1.2px, transparent 1.2px),
    radial-gradient(820px 380px at 50% 0%, rgba(34, 211, 238, 0.10), transparent 70%);
  background-size: 24px 24px, 100% 100%;
}
[data-ag-theme="dark"] .agc-node {
  background: linear-gradient(180deg, rgba(33, 44, 76, 0.9), rgba(18, 26, 50, 0.95));
  border: 1px solid var(--ag-line-2);
  box-shadow: 0 22px 50px -26px rgba(0, 0, 0, 1), inset 0 1px 0 rgba(255,255,255,0.06);
}
[data-ag-theme="dark"] .agc-node-text,
[data-ag-theme="dark"] .agc-node-prompt {
  background: rgba(9, 14, 30, 0.75) !important;
  border: 1px solid var(--ag-line) !important;
  color: var(--ag-t2) !important;
}
[data-ag-theme="dark"] .agc-node-empty {
  background: rgba(9, 14, 30, 0.6) !important;
  border-color: var(--ag-line-2) !important;
  color: var(--ag-muted) !important;
}
[data-ag-theme="dark"] .agc-node-title { color: #fff !important; }
[data-ag-theme="dark"] .agc-port { background: #0b1020 !important; box-shadow: 0 0 12px rgba(34, 211, 238, 0.6) !important; }
[data-ag-theme="dark"] .agc-port-out { border-color: var(--ag-accent-2) !important; }
[data-ag-theme="dark"] .agc-port-in { border-color: var(--ag-accent) !important; }
[data-ag-theme="dark"] .agc-edge { stroke: var(--ag-accent) !important; filter: drop-shadow(0 0 6px rgba(34,211,238,0.7)); opacity: 0.9; }
[data-ag-theme="dark"] .agc-status { background: rgba(13, 19, 38, 0.8); border-top: 1px solid var(--ag-line); color: var(--ag-dim); font-family: var(--ag-font-mono); }
[data-ag-theme="dark"] /* --- cover / misc ---------------------------------------------------- */
.agcv-poster-slot {
  border-color: color-mix(in srgb, var(--ag-mod) 60%, transparent);
  background: linear-gradient(180deg, color-mix(in srgb, var(--ag-mod) 12%, transparent), rgba(9,14,30,0.5));
  box-shadow: inset 0 0 44px -18px var(--ag-mod);
}
[data-ag-theme="dark"] .agcv-slot-mini { border-color: var(--ag-line-2); background: rgba(9, 14, 30, 0.5); color: var(--ag-dim); }
[data-ag-theme="dark"] .agcv-cover-img { border: 1px solid var(--ag-line-2); box-shadow: 0 30px 70px -26px rgba(0,0,0,1), 0 0 40px -14px var(--ag-mod); }
[data-ag-theme="dark"] .agnes-keyguide { border-color: rgba(251, 191, 36, 0.35); background: linear-gradient(135deg, rgba(251,191,36,0.12), rgba(251,191,36,0.03)); }
[data-ag-theme="dark"] .agnes-keyguide-title { color: #fcd34d; }
[data-ag-theme="dark"] .agnes-keyguide-note,
[data-ag-theme="dark"] .agnes-keyguide-step { color: var(--ag-muted); }
[data-ag-theme="dark"] .agnes-keyguide-num { background: var(--ag-grad); color: #04121f; }
[data-ag-theme="dark"] .agnes-error { border-color: rgba(244,114,182,0.45); background: rgba(244,114,182,0.12); color: #f9a8d4; }
[data-ag-theme="dark"] .agnes-model-select { background: rgba(9, 14, 30, 0.72) !important; color: var(--ag-t1) !important; }
[data-ag-theme="dark"] .agdp-warn { background: rgba(251,191,36,0.12); border-color: rgba(251,191,36,0.35); color: #fcd34d; }
[data-ag-theme="dark"] .agnes-scene-item,
[data-ag-theme="dark"] .agnes-thumb,
[data-ag-theme="dark"] .agnes-storyboard-card {
  background: rgba(21, 29, 54, 0.7);
  border: 1px solid var(--ag-line);
}
[data-ag-theme="dark"] .agnes-progress-bar { background: rgba(125, 170, 255, 0.16); }
[data-ag-theme="dark"] /* --- scrim: barely-there separator,
[data-ag-theme="dark"] no more muddy world ------------- */
[data-dsh-agnes-backdrop] {
  background: rgba(2, 6, 16, 0.22);
  backdrop-filter: blur(1.5px);
}


/* --- solid base colours behind the gradients -------------------------
   Gradients alone leave background-color transparent, which makes layered
   rgba() surfaces composite against nothing (and breaks contrast auditing).
   Give every glass surface a real base so translucency resolves predictably. */
[data-ag-theme="dark"] [data-dsh-agnes-studio] { background-color: #0b1020; }

[data-ag-theme="dark"] .agcv-card,
[data-ag-theme="dark"] .agnes-anchor-card,
[data-ag-theme="dark"] .agnes-anchor-side,
[data-ag-theme="dark"] .agcv-preview,
[data-ag-theme="dark"] .agdp-next,
[data-ag-theme="dark"] .agnes-mode-card,
[data-ag-theme="dark"] .agc-node,
[data-ag-theme="dark"] .agnes-left,
[data-ag-theme="dark"] .agnes-right,
[data-ag-theme="dark"] .agnes-rail,
[data-ag-theme="dark"] .agnes-titlebar,
[data-ag-theme="dark"] .agc-toolbar {
  background-color: #121a30;
}

[data-ag-theme="dark"] .agc-node { background-color: #16203a; }


/* --- active gradient chips: ALL their text must be dark ink ---------- */


.agnes-mode-card.active .agnes-mode-icon,
.agnes-mode-card.active > span { color: #04121f; }

.agnes-size-btn.active, .agnes-ratio-btn.active, .agnes-mode-btn.active,
.agcv-style.active, .agnes-model-tag-free {
  color: #04121f !important;
}

.agdp-next.primary .agdp-next-title,
.agdp-next.primary .agdp-next-sub { color: var(--ag-text) !important; }


/* --- light theme: solid base colours behind its gradients ------------ */
[data-ag-theme="light"][data-dsh-agnes-studio]:where(.agnes-root) {
  background-color: #eef3fb;
  --ag-bg-0: #eef3fb;
  --ag-bg: #eef3fb;
  --ag-bg-1: #e5ecf8;
  --ag-bg-2: #dae4f5;
  --ag-panel: rgba(255, 255, 255, 0.66);
  --ag-panel-solid: #ffffff;
  --ag-panel-strong: rgba(255, 255, 255, 0.9);
  --ag-surface-0: #eef3fb;
  --ag-surface-1: rgba(255, 255, 255, 0.72);
  --ag-surface-2: rgba(255, 255, 255, 0.55);
  --ag-surface-3: rgba(255, 255, 255, 0.85);
  --ag-surface-4: #ffffff;
  --ag-t1: #0c1a33;
  --ag-t2: #2a3c5e;
  --ag-text: #0c1a33;
  --ag-text-1: #0c1a33;
  --ag-text-2: #2a3c5e;
  --ag-text-3: #6e80a3;
  --ag-muted: #566a8d;
  --ag-dim: #6e80a3;
  --ag-line: rgba(32, 74, 150, 0.15);
  --ag-line-2: rgba(32, 96, 190, 0.32);
  --ag-line-strong: rgba(32, 96, 190, 0.32);
  --ag-danger: #c81e1e;
  --ag-ok: #0f9d58;
  --ag-warn: #a16207;
  --ag-accent: #06b6d4;
  --ag-accent-2: #7c3aed;
  --ag-accent-3: #db2777;
  --ag-glow: rgba(6, 182, 212, 0.55);
  --ag-glow-accent: 0 10px 26px -12px rgba(6, 182, 212, 0.55);
  background:
    radial-gradient(760px 380px at 10% -6%, rgba(6, 182, 212, 0.20), transparent 60%),
    radial-gradient(700px 360px at 92% -4%, rgba(124, 58, 237, 0.18), transparent 60%),
    radial-gradient(600px 500px at 50% 108%, rgba(219, 39, 119, 0.10), transparent 60%),
    linear-gradient(180deg, #f7fbff 0%, #eaf1fb 55%, #e4ecf9 100%);
  border: 1px solid rgba(255, 255, 255, 0.9);
  box-shadow:
    0 44px 120px -32px rgba(20, 45, 95, 0.42),
    0 0 0 1px rgba(6, 182, 212, 0.16),
    0 0 60px -24px rgba(124, 58, 237, 0.35),
    inset 0 1px 0 #ffffff;
}


[data-ag-theme="light"] .agcv-card,
[data-ag-theme="light"] .agnes-anchor-card,
[data-ag-theme="light"] .agnes-anchor-side,
[data-ag-theme="light"] .agcv-preview,
[data-ag-theme="light"] .agdp-next,
[data-ag-theme="light"] .agnes-mode-card,
[data-ag-theme="light"] .agnes-left,
[data-ag-theme="light"] .agnes-right,
[data-ag-theme="light"] .agnes-rail,
[data-ag-theme="light"] .agnes-titlebar,
[data-ag-theme="light"] .agc-toolbar { background-color: #ffffff; }

[data-ag-theme="light"] .agc-node { background-color: #ffffff; }

/* --- theme toggle in the header -------------------------------------- */
.agnes-theme-toggle,
.agnes-size-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  background: var(--ag-surface-2);
  border: 1px solid var(--ag-line);
  color: var(--ag-text-2);
  font-family: var(--ag-font-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  cursor: pointer;
  transition: all 0.16s var(--ag-ease);
}

.agnes-theme-toggle:hover ,
.agnes-size-toggle:hover {
  border-color: var(--ag-accent);
  color: var(--ag-text);
}

/* the scrim stays subtle in BOTH themes (it is not inside the theme root) */




.agnes-model-tag-free {
  background: var(--ag-grad) !important;
  border-color: transparent !important;
  color: #04121f !important;
}

/* --- 1.4.0 · B10：浅色主题可读性补齐（输入框聚焦 / 更新徽标 / 关键文字） --- */
[data-ag-theme="light"][data-dsh-agnes-studio] input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
[data-ag-theme="light"][data-dsh-agnes-studio] textarea,
[data-ag-theme="light"][data-dsh-agnes-studio] select,
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-textarea,
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-input,
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-select {
  background: #ffffff !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-t1) !important;
  box-shadow: inset 0 1px 2px rgba(24, 50, 100, 0.04) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-textarea:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-select:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agcv-field input:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agcv-field textarea:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agcv-field select:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agc-node-text:focus,
[data-ag-theme="light"][data-dsh-agnes-studio] .agc-node-prompt:focus {
  background: #ffffff !important;
  color: var(--ag-t1) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] input::placeholder,
[data-ag-theme="light"][data-dsh-agnes-studio] textarea::placeholder {
  color: #7c8ba6 !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-btn-ghost {
  background: rgba(255, 255, 255, 0.78) !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-text-2) !important;
  box-shadow: none !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-btn-ghost:hover:not(:disabled) {
  background: #ffffff !important;
  border-color: var(--ag-accent) !important;
  color: var(--ag-t1) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-btn-secondary {
  background: #ffffff !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-text-2) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-btn-secondary:hover:not(:disabled) {
  background: var(--ag-surface-3) !important;
  border-color: var(--ag-accent) !important;
  color: var(--ag-t1) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-badge {
  background: rgba(255, 255, 255, 0.86) !important;
  border: 1px solid var(--ag-line-2) !important;
  color: var(--ag-t2) !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-badge-free {
  background: rgba(15, 157, 88, 0.12) !important;
  border-color: rgba(15, 157, 88, 0.35) !important;
  color: #0b7a45 !important;
}
[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-dock-more {
  background: #ffffff !important;
  border-color: var(--ag-line-2) !important;
  box-shadow: 0 24px 60px -24px rgba(24, 50, 100, 0.35) !important;
  color: var(--ag-t1) !important;
}
[data-ag-theme="light"] .agnes-upd-chip {
  border-color: rgba(15, 157, 88, 0.45);
  background: rgba(15, 157, 88, 0.10);
  color: #0b7a45;
}
[data-ag-theme="light"] .agnes-upd-chip:hover {
  background: rgba(15, 157, 88, 0.18);
  border-color: rgba(15, 157, 88, 0.7);
}
[data-ag-theme="light"] .agnes-upd-detail {
  border-color: var(--ag-line);
  background: #ffffff;
  box-shadow: 0 12px 32px rgba(24, 50, 100, 0.18);
}
[data-ag-theme="light"] .agnes-upd-title { color: var(--ag-t1); }
[data-ag-theme="light"] .agnes-upd-changelog {
  background: #f1f5fb;
  color: var(--ag-t2);
}
[data-ag-theme="light"] .agnes-upd-btn {
  border-color: var(--ag-line-2);
  background: rgba(255, 255, 255, 0.92);
  color: var(--ag-text-2);
}
[data-ag-theme="light"] .agnes-upd-btn:hover { background: #eef3fb; }
[data-ag-theme="light"] .agnes-upd-btn-primary {
  border-color: rgba(6, 182, 212, 0.55);
  background: rgba(6, 182, 212, 0.12);
  color: #0e7490;
}
[data-ag-theme="light"] .agnes-upd-cmd {
  background: #f1f5fb;
  color: var(--ag-t2);
}
`
