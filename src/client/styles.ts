/**
 * dsh-agnes-studio styles —— 汇总入口（1.3.0 W1-C：样式层收敛为 12 个逻辑层）
 *
 * 【为什么合并】旧结构是 36 个文件、35 个层号（「31」号有两份）、约 10161 行，按历史
 * 追加顺序层层叠加：同一个选择器（如 .agnes-titlebar）在 shell / 主题 / 空间 / dock
 * 各写一遍，靠"后写的赢"生效。“我改的颜色到底被哪层覆盖”成了最大维护风险。
 * W1-C 只做两件零视觉风险的事：
 *   1. 保持层叠顺序不变，把 36 个文件合并成 12 个按职责命名的逻辑层（前缀 01–12 唯一）；
 *   2. 删掉「同选择器列表 + 同上下文」下被后写完全覆盖、永不生效的重复声明（shadowed）。
 * 合并阶段的拼接 CSS 与原 36 文件规范化文本逐字节相同（audit --verify-exact）；
 * 去重后每个 (选择器, 上下文) 的最终有效声明集合与基线完全一致（audit --verify）。
 *
 * 【层序】下方数组顺序 = CSS 层叠顺序，调整顺序会直接改变视觉结果。
 *   01 tokens            设计令牌（默认 light 值）、overlay 容器、焦点环、滚动条、入口、遮罩
 *   02 shell-layout      标题栏 / 引导 / 口播 + 三栏主体 / 场景 / 画布 / 右侧表单
 *   03 controls          设置栏 / 选择器 / 弹窗 / 标签页 / 步骤条 + header·tab / 卡片 / 画布 / 短剧 / 封面
 *   04 themes            暗色精修 / 模块配色 / 浅色 / 对比度 / 渐变与主题切换
 *   05 motion-overrides  扫光 / 呼吸辉光 / 选中态 / 无障碍 + 禁用态修正
 *   06 panels            新增面板（背景视频 / MTV / 小说 / 多能宝箱 / 视频解析 / 公众号）
 *   07 spatial           空间皮肤 / VPT / 左导航 rail / Spatial Glass 规范
 *   08 workspace         dock / 滑动 / 一屏布局 / 微动效 / 工作台 / 内页统一 / 模型配置
 *   09 forms             页签选中态 / 两列骨架 / 表单控件 / 按钮 / 模块强调
 *   10 prod              生成阅历层 + 短剧制片台（审核 / 版本条 / 合成前检查）
 *   11 shell-host        停靠模式 / 侧栏入口 / 宿主能力（更新徽标等原生 DOM）
 *   12 library-delivery  产物总览页 / 历史批次角标 / 短剧出厂预检与投稿包
 *
 * 【令牌】--ag-* 默认值在 01-tokens.ts（含 49 个令牌清单）；暗/亮覆盖在 04-themes.ts。
 *
 * 【后续怎么改】新界面放进对应职责层，不要再横向追加新层；改跨层覆盖前先跑
 * `node scripts/style-audit.mjs`。门禁 `--check` 拒绝重复层号、未引用文件、shadowed
 * 声明和跨层重复选择器超预算（scripts/style-audit.mjs 的 GATE）。改动层结构或去重后，
 * 用 `node scripts/style-audit.mjs --verify scripts/style-baseline.css` 确认最终有效声明不变。
 */
import { TOKENS_CSS } from './styles/01-tokens.ts'
import { SHELL_LAYOUT_CSS } from './styles/02-shell-layout.ts'
import { CONTROLS_CSS } from './styles/03-controls.ts'
import { THEMES_CSS } from './styles/04-themes.ts'
import { MOTION_OVERRIDES_CSS } from './styles/05-motion-overrides.ts'
import { NEW_PANELS_CSS } from './styles/06-panels.ts'
import { SPATIAL_CSS } from './styles/07-spatial.ts'
import { WORKSPACE_CSS } from './styles/08-workspace.ts'
import { FORMS_CSS } from './styles/09-forms.ts'
import { PROD_CSS } from './styles/10-prod.ts'
import { SHELL_HOST_CSS } from './styles/11-shell-host.ts'
import { LIBRARY_DELIVERY_CSS } from './styles/12-library-delivery.ts'

/**
 * 层的顺序即层叠顺序（后写的覆盖先写的），请勿随意调整。
 * 拼接结果与合并前 36 个旧层的规范化 CSS 一致（scripts/style-audit.mjs 断言）。
 */
const CSS = [
  // 1. 设计令牌：--ag-* 默认值、overlay 容器、焦点环、滚动条、侧边栏入口、遮罩
  TOKENS_CSS,
  // 2. 壳与布局：标题栏 / 引导 / 三栏主体 / 场景列表 / 画布 / 右侧表单
  SHELL_LAYOUT_CSS,
  // 3. 控件与第二轮精修：设置栏 / 选择器 / 弹窗 / 标签页 / 卡片打磨 / 无限画布 / 短剧 / 封面
  CONTROLS_CSS,
  // 4. 主题：暗色精修 / 模块配色 / 浅色 / 对比度修复 / 渐变与主题切换
  //    （01 的 --ag-* 默认值是白玻璃主题；本层的 [data-ag-theme="dark"] /
  //      [data-ag-theme="light"] 规则在运行时切换同一批令牌。详见 01-tokens.ts 的令牌清单。）
  THEMES_CSS,
  // 5. 动效与末期覆盖：扫光 / 呼吸辉光 / 无障碍 / 禁用态修正
  MOTION_OVERRIDES_CSS,
  // 6. 新增面板：背景视频 / MTV / 小说工具 / 多能宝箱 / 视频解析 / 微信公众号
  NEW_PANELS_CSS,
  // 7. 空间皮肤：J 空间层叠皮肤 / VPT 面板 / 左导航 rail 网格 / Spatial Glass 规范
  SPATIAL_CSS,
  // 8. 工作台骨架：dock / 横向滑动 / 创作区一屏 / 微动效 / 工作台 / 底部 dock /
  //    内页统一 / 模型配置页
  WORKSPACE_CSS,
  // 9. 表单与模块强调：页签选中态 / 两列骨架 / 表单控件 / 按钮 / 模块内强调色
  FORMS_CSS,
  // 10. 产线控件：生成阅历层 + 短剧制片台（审核 / 版本条 / 合成前检查）
  PROD_CSS,
  // 11. 壳与宿主：停靠模式 / 侧栏入口 / 官方布局 / 更新徽标（宿主原生 DOM）
  SHELL_HOST_CSS,
  // 12. 产物库与交付：产物总览页 / 历史批次角标 / 短剧出厂预检与投稿包
  LIBRARY_DELIVERY_CSS,
].join('')

const STYLE_ID = 'dsh-agnes-studio/styles.css'

/**
 * Inject the plugin stylesheet once (idempotent).
 *
 * 若样式表已存在则就地更新 textContent（issue #10 建议）：HMR 重载插件后
 * 模块会重新执行而 <head> 里的旧 <style> 不会消失，直接 return 会继续用旧 CSS，
 * 必须整页刷新才生效。就地替换后热重载即可看到新样式。
 */
export function injectStyles(): void {
  if (typeof document === 'undefined') return
  const existing = document.querySelector<HTMLStyleElement>('style[data-plugin-css="' + STYLE_ID + '"]')
  if (existing !== null) {
    if (existing.textContent !== CSS) existing.textContent = CSS
    return
  }
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-agnes-studio'
  tag.dataset.pluginCss = STYLE_ID
  tag.textContent = CSS
  document.head.appendChild(tag)
}
