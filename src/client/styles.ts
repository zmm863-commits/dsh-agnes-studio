/**
 * dsh-agnes-studio styles —— 汇总入口。
 *
 * 【为什么拆】原先是一个 4686 行的单文件模板字符串，是**逐层叠加**长出来的：
 * 同一个选择器（如 .agnes-titlebar）在暗色层、浅色层、渐变层里被重复定义，
 * 靠"后写的赢"生效。想改一个颜色，得先猜是哪一层在起作用 —— 这是界面难改的
 * 原因之一，也是本次重构要暴露出来的问题。
 *
 * 【怎么拆】按**原本的层叠顺序**切成 12 个片段，文件名前缀就是层叠序号。
 * ⚠️ 下方数组的顺序 = CSS 层叠顺序，调整顺序会直接改变视觉结果。
 *
 * 【后续怎么改】重做界面时应当**按组件合并**这些跨层覆盖（例如把 .agnes-titlebar
 * 的三处定义收敛成一处），而不是继续往数组末尾追加第 13 层。
 */
import { TOKENS_CSS } from './styles/01-tokens.ts'
import { SHELL_CSS } from './styles/02-shell.ts'
import { LAYOUT_CSS } from './styles/03-layout.ts'
import { CONTROLS_CSS } from './styles/04-controls.ts'
import { REFINE_V2_CSS } from './styles/05-refine-v2.ts'
import { DARK_CSS } from './styles/06-dark.ts'
import { MODULE_CSS } from './styles/07-module.ts'
import { LIGHT_CSS } from './styles/08-light.ts'
import { CONTRAST_CSS } from './styles/09-contrast.ts'
import { GRADIENTS_CSS } from './styles/10-gradients.ts'
import { MOTION_CSS } from './styles/11-motion.ts'
import { OVERRIDES_CSS } from './styles/12-overrides.ts'
import { NEW_PANELS_CSS } from './styles/13-new-panels.ts'
import { SPATIAL_CSS, SPATIAL_CSS_2, SPATIAL_CSS_3 } from './styles/14-spatial.ts'
import { VPT_CSS } from './styles/15-vpt.ts'
import { RAIL_GRID_CSS } from './styles/16-rail.ts'
import { SPEC_CSS } from './styles/17-spec.ts'
import { DOCK_CSS } from './styles/18-dock.ts'
import { DOCK_SLIDE_CSS } from './styles/19-dock-slide.ts'
import { COMPACT_CSS } from './styles/20-compact.ts'
import { MOTION_DOCK_CSS } from './styles/21-motion.ts'
import { STUDIO_CSS } from './styles/22-studio.ts'
import { DOCK_BOTTOM_CSS } from './styles/23-dock-bottom.ts'
import { UNIFY_CSS } from './styles/24-unify.ts'
import { MCFG_CSS } from './styles/25-mcfg.ts'
import { tabFixStyles } from './styles/26-tab-fix.ts'
import { coverOrderStyles, expertStyles, fileInputStyles, splitLayoutStyles, tabbedPageStyles } from './styles/27-split.ts'
import { fileFieldStyles, flatSectionsStyles, formControlStyles } from './styles/28-forms.ts'
import { buttonStyles } from './styles/29-buttons.ts'
import { anchorCompactStyles, moduleAccentStyles } from './styles/30-module.ts'
import { dramaReviewStyles } from './styles/31-drama-review.ts'
import { DOCK_MODE_CSS, SIDEBAR_ENTRY_CSS } from './styles/32-shell.ts'
import { HOST_CSS } from './styles/33-host.ts'
import { MEDIA_LIBRARY_CSS, HISTORY_BATCH_CSS } from './styles/34-media-library.ts'
import { deliveryStyles } from './styles/35-delivery.ts'
import { BATCH_CSS, COMPARE_CSS, HISTORY_CSS, PROGRESS_CSS, PROMPT_HISTORY_CSS, SEED_CSS, VERSION_BADGE_CSS } from './styles/31-prod.ts'

const TAB_FIX_CSS = tabFixStyles
const SPLIT_CSS = splitLayoutStyles + tabbedPageStyles + coverOrderStyles + expertStyles + fileInputStyles
const SHELL_CSS_32 = DOCK_MODE_CSS + SIDEBAR_ENTRY_CSS
const PROD_CSS = PROGRESS_CSS + BATCH_CSS + COMPARE_CSS + HISTORY_CSS + PROMPT_HISTORY_CSS + SEED_CSS + VERSION_BADGE_CSS
const FORMS_CSS = formControlStyles + fileFieldStyles + flatSectionsStyles + buttonStyles + moduleAccentStyles + anchorCompactStyles

/**
 * 层的顺序即层叠顺序（后写的覆盖先写的），请勿随意调整。
 * 拼接结果与原单文件 CSS 逐字节一致（切分时已断言）。
 */
const CSS = [
  TOKENS_CSS,
  SHELL_CSS,
  LAYOUT_CSS,
  CONTROLS_CSS,
  REFINE_V2_CSS,
  DARK_CSS,
  MODULE_CSS,
  LIGHT_CSS,
  CONTRAST_CSS,
  GRADIENTS_CSS,
  MOTION_CSS,
  OVERRIDES_CSS,
  NEW_PANELS_CSS,
  SPATIAL_CSS,
  SPATIAL_CSS_2,
  SPATIAL_CSS_3,
  VPT_CSS,
  RAIL_GRID_CSS,
  SPEC_CSS,
  DOCK_CSS,
  DOCK_SLIDE_CSS,
  COMPACT_CSS,
  MOTION_DOCK_CSS,
  STUDIO_CSS,
  DOCK_BOTTOM_CSS,
  UNIFY_CSS,
  MCFG_CSS,
  TAB_FIX_CSS,
  SPLIT_CSS,
  FORMS_CSS,
  PROD_CSS,
  // 短剧制片台（审核 / 版本条 / 合成前检查）：新增界面，放最后不吃老覆盖。
  // 与同样以 31 开头的 styles/31-prod.ts 互不覆盖，仅文件名前缀撞号。
  dramaReviewStyles,
  SHELL_CSS_32,
  HOST_CSS,
  // 1.2.0 · B2：产物总览页 + 历史批次归组角标（新增界面，放最后不吃老覆盖）
  MEDIA_LIBRARY_CSS,
  HISTORY_BATCH_CSS,
  // 1.2.0 · B1：短剧出厂预检与投稿包（新增界面，放最后不吃老覆盖）
  deliveryStyles,
].join('')


const STYLE_ID = 'dsh-agnes-studio/styles.css'

/** Inject the plugin stylesheet once (idempotent). */
export function injectStyles(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-agnes-studio'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
}
