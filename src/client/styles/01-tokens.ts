/**
 * 第 1/12 层 — 设计令牌（Design Tokens）入口
 *
 * 职责：--ag-* 令牌的**默认（light / 白玻璃）取值**、overlay 容器自身布局、
 * 焦点环、滚动条、侧边栏入口、遮罩。
 *
 * 【为什么令牌入口是这一层，而不是暗色/亮色层】
 *   · 本层 [data-dsh-agnes-studio] 规则是令牌的"出厂默认值"，也是浅色（白玻璃）主题的取值。
 *   · 04-themes.ts 里的 [data-ag-theme="dark"][data-dsh-agnes-studio]（原 10-gradients 段）
 *     和 [data-ag-theme="light"][data-dsh-agnes-studio] 用**同名 --ag-* **在运行时重新赋值；
 *     它们选择器更具体、声明更靠后，所以切主题时无需改动本层，也无需在暗色层里写浅色值。
 *   · 04-themes.ts 的模块配色段再按页签覆盖 --ag-mod*（这些名字不在本层定义，仅由模块层提供）。
 *   · 约定：本层只放默认值，暗色字面量只留在 04-themes.ts；不要把两套值混写，
 *     否则浅色主题会被覆盖（历史上正是靠"后写覆盖"维持，难维护）。
 *
 * 【令牌清单（名称 → 用途；共 49 个 --ag-*，小计 10+13+7+3+3+3+5+5=49）】
 *   强调/渐变（10）：--ag-accent 主强调色；--ag-accent-2 次强调；--ag-accent-3 第三强调；
 *     --ag-accent-soft 强调色柔底；--ag-grad 两色渐变；--ag-grad-3 三色渐变；
 *     --ag-glow 强调辉光；--ag-glow-accent 强调投影；--ag-glow-soft 柔和投影；--ag-ring 焦点环。
 *   表面/背景（13）：--ag-bg 面板背景；--ag-bg-0/1/2 背景层级；--ag-panel / --ag-panel-solid /
 *     --ag-panel-strong 玻璃/实心/强玻璃面板；--ag-surface-0..4 表面 0–4 层；--ag-shadow 面板投影。
 *   文本（7）：--ag-t1 一级字色；--ag-t2 二级字色；--ag-text / --ag-text-2 / --ag-text-3
 *     文本 1–3 级；--ag-muted 弱化文本；--ag-dim 最弱文本。
 *   边框（3）：--ag-line 细线；--ag-line-2 次强线；--ag-line-strong 强线。
 *   语义状态（3）：--ag-danger 危险；--ag-ok 成功；--ag-warn 警告。
 *   类型色（3）：--ag-kind-text 文本类；--ag-kind-image 图像类；--ag-kind-video 视频类。
 *   版式/动效（5）：--ag-radius 圆角；--ag-radius-sm 小圆角；--ag-radius-lg 大圆角；
 *     --ag-font-mono 等宽字体；--ag-ease 缓动曲线。
 *   模块配色（5，仅在 04-themes 的模块配色段按页签覆盖）：--ag-mod 模块主色；
 *     --ag-mod-2 模块副色；--ag-mod-ink 模块文字色；--ag-mod-soft 模块柔底；--ag-mod-glow 模块辉光。
 *   说明：--ag-bg-0 只由主题层覆盖；同一令牌在多个主题选择器下重复定义是"主题切换"的
 *   有意行为，不是覆盖冗余（审计中 --ag-* 同上下文被覆盖数为 0）。
 *
 * 【合并来源】01-tokens.ts（原第 1 层），逐字保留。层合并阶段与旧 36 文件结构规范化后
 * 逐字节一致（scripts/style-audit.mjs --verify-exact 曾断言通过；基线 scripts/style-baseline.css）。
 *
 * 【shadowed 去重】本层移除了 7 条被覆盖声明、2 条整规则。依据：同选择器列表 + 同上下文下，
 * 同一属性后写胜出、!important 恒胜，被覆盖的早声明永不生效；只删这种声明，最终有效声明集合不变
 * （scripts/style-audit.mjs --verify scripts/style-baseline.css 校验）。文内 `[去重]` 注释即被删处。
 */
export const TOKENS_CSS = `
/* ═══════════════════════════════════════════════════════════════════════
   AGNES CREATIVE STUDIO — Shell Overlay Panel
   UI 注册在 shell.overlay，不碰 conversation DOM，对话框完全不受影响。
   ═══════════════════════════════════════════════════════════════════════ */

/* --- overlay container ------------------------------------------------ */
/* The custom property --agnes-sidebar-w is set by the overlay owner in
   index.ts when the panel opens, so the window centres in the workspace and
   never covers the sidebar. */
[data-dsh-agnes-studio]:where(.agnes-root) {
  --ag-accent-soft: rgba(124, 92, 255, 0.16);
  --ag-glow: 0 0 24px -4px rgba(124, 92, 255, 0.65);
  --ag-kind-text: #7c5cff;
  --ag-kind-image: #22d3ee;
  --ag-kind-video: #f472b6;
  --ag-danger: #ff6b6b;
  --ag-shadow: 0 28px 90px rgba(0, 0, 0, 0.5), 0 2px 0 rgba(255, 255, 255, 0.04) inset;
  --ag-ring: 0 0 0 3px rgba(108, 92, 231, 0.35);
  position: fixed;
  top: 50%;
  left: calc(50% + var(--agnes-sidebar-w, 0px) / 2);
  transform: translate(-50%, -50%);
  width: min(calc(100vw - var(--agnes-sidebar-w, 0px) - 32px), 1400px);
  height: min(90vh, 880px);
  border-radius: var(--ag-radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 9999;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  animation: agnes-studio-enter 0.25s ease-out;
  --ag-bg: #eef3fb;
  --ag-bg-1: #e5ecf8;
  --ag-bg-2: #dae4f5;
  --ag-panel: rgba(255, 255, 255, 0.72);
  --ag-panel-solid: #ffffff;
  --ag-panel-strong: rgba(255, 255, 255, 0.94);
  --ag-line: rgba(32, 74, 150, 0.15);
  --ag-line-2: rgba(32, 96, 190, 0.32);
  --ag-t1: #0c1a33;
  --ag-t2: #2a3c5e;
  --ag-muted: #566a8d;
  --ag-dim: #6e80a3;
  --ag-accent: #0891b2;
  --ag-accent-2: #7c3aed;
  --ag-accent-3: #db2777;
  --ag-ok: #0f9d58;
  --ag-warn: #a16207;
  --ag-grad: linear-gradient(120deg, #0891b2, #7c3aed);
  --ag-grad-3: linear-gradient(120deg, #0891b2, #7c3aed 55%, #db2777);
  --ag-glow-accent: 0 10px 26px -14px rgba(8, 145, 178, 0.55);
  --ag-glow-soft: 0 18px 44px -24px rgba(24, 50, 100, 0.30);
  --ag-radius: 16px;
  --ag-radius-sm: 10px;
  --ag-radius-lg: 24px;
  --ag-font-mono: ui-monospace, "JetBrains Mono", "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
  --ag-ease: cubic-bezier(0.22, 0.61, 0.36, 1);
  --ag-surface-0: #eef3fb;
  --ag-surface-1: rgba(255, 255, 255, 0.72);
  --ag-surface-2: rgba(255, 255, 255, 0.55);
  --ag-surface-3: rgba(255, 255, 255, 0.85);
  --ag-surface-4: #ffffff;
  --ag-text: #0c1a33;
  --ag-text-2: #2a3c5e;
  --ag-text-3: #6e80a3;
  --ag-line-strong: rgba(32, 96, 190, 0.32);
  background:
    radial-gradient(900px 420px at 12% -8%, rgba(8, 145, 178, 0.14), transparent 62%),
    radial-gradient(760px 400px at 88% -6%, rgba(124, 58, 237, 0.13), transparent 62%),
    linear-gradient(180deg, #f4f8ff 0%, #e8eefa 55%, #e2e9f7 100%);
  border: 1px solid rgba(255, 255, 255, 0.9);
  box-shadow:
    0 40px 110px -30px rgba(20, 45, 95, 0.45),
    0 0 0 1px rgba(32, 74, 150, 0.10),
    inset 0 1px 0 #ffffff;
  color: var(--ag-t1);
}


/* ─── 尺寸档位 ─────────────────────────────────────────────────────────────
   由标题栏的「🪟」按钮循环切换（紧凑 → 标准 → 全屏），选择写进 localStorage。
   「标准」就是上面的默认规则，这里只补另外两档。                            */

/* 紧凑：小屏，或只想快速取用一次 */
[data-dsh-agnes-studio]:where(.agnes-root)[data-ag-size="compact"] {
  width: min(calc(100vw - var(--agnes-sidebar-w, 0px) - 32px), 1040px);
  height: min(74vh, 700px);
}

/* 全屏：占满侧边栏右侧的全部空间（去圆角、去外阴影，三边贴边） */
[data-dsh-agnes-studio]:where(.agnes-root)[data-ag-size="full"] {
  top: 0;
  left: var(--agnes-sidebar-w, 0px);
  transform: none;
  width: calc(100vw - var(--agnes-sidebar-w, 0px));
  height: 100vh;
  border-radius: 0;
  border-top: none;
  border-right: none;
  border-bottom: none;
  box-shadow: none;
}

/* Keyboard focus ring, applied consistently across the panel. */
[data-dsh-agnes-studio] :focus-visible {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  border-radius: var(--ag-radius-sm);
  box-shadow: 0 0 0 3px rgba(8, 145, 178, 0.3);
}


/* Slim theme-matched scrollbars instead of the raw OS bar. */
/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

/* [去重] 整条规则被后续同选择器 + 同上下文规则覆盖（后写胜出），已移除 */

[data-dsh-agnes-studio] ::-webkit-scrollbar-thumb {
  border: 3px solid transparent;
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  background-clip: content-box;
}


[data-dsh-agnes-studio] ::-webkit-scrollbar-thumb:hover {
  /* [去重] 同选择器 + 同上下文，被后写声明覆盖，永不生效 */
  background-clip: content-box;
}


@keyframes agnes-studio-enter {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.96); }
  to   { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}

/* --- sidebar entry row (own styles — no dependency on other plugins) --- */

.agnes-entry {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 12px;
  background: transparent;
  border: none;
  /* NOTE: .agnes-entry lives in the DSH sidebar, OUTSIDE this panel, so it
     cannot read our --ag-* tokens (they are scoped to the panel root). It must
     keep the host theme tokens or it renders dark-on-dark and disappears. */
  border-radius: 8px;
  color: var(--dsw-alias-label-secondary, #9a9ab0);
  cursor: pointer;
  font-size: 13px;
  font-family: inherit;
  white-space: nowrap;
  transition: background-color .12s ease, color .12s ease;
}

.agnes-entry:hover {
  background: var(--dsw-specific-sidebar-nav-item-hover, rgba(127,127,137,.12));
  color: var(--dsw-alias-label-primary, #e6e6ef);
}

.agnes-entry[data-active] {
  background: var(--dsw-specific-sidebar-nav-item-active, rgba(108,92,231,.18));
  color: var(--dsw-alias-brand-primary, #a29bfe);
  font-weight: 600;
}

.agnes-entry-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  flex: 0 0 16px;
}

.agnes-entry-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* backdrop */
[data-dsh-agnes-backdrop] {
  position: fixed;
  inset: 0;
  z-index: 9998;
  animation: agnes-backdrop-enter 0.2s ease-out;
  background: rgba(2, 6, 16, 0.20) !important;
  backdrop-filter: blur(1.5px);
}


@keyframes agnes-backdrop-enter {
  from { opacity: 0; }
  to   { opacity: 1; }
}

`
