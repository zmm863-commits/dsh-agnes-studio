/**
 * 1.4.0 · `/studio` 斜杠命令（`ctx.commandUi`）：弹出 17 个页面的选择列表，
 * 选中后 `openPanelPage(page)` 打开面板并切到该页。
 *
 * 页面清单与面板左侧导航保持一致（生成 2 + 创作 14 + 配置 1）；这里自列而不是
 * 运行时读 panel-chrome 的 MODULES，避免导航结构改动时命令表面跟着意外漂移。
 * 文案每次打开弹窗时取（`label` / `options()`），切换界面语言后立即生效。
 */
import { t } from './i18n.ts'
import { openPanelPage } from './nav-bus.ts'

export interface StudioCommandGroup {
  readonly name: string
  readonly label: string
}

export interface StudioCommandOption {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly group: StudioCommandGroup
}

interface StudioPageDefinition {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly group: { readonly name: string; readonly label: string }
}

/** 面板的 17 个页面（顺序即弹窗内顺序，组内保持导航顺序）。 */
export const STUDIO_PAGES: readonly StudioPageDefinition[] = [
  { id: 'image', label: '生图', detail: '文生图与图生图，支持参考图、种子与批量出图', group: { name: 'generate', label: '生成' } },
  { id: 'video', label: '生视频', detail: '文生视频、首尾帧与参考图视频', group: { name: 'generate', label: '生成' } },
  { id: 'ohstory', label: '创作台', detail: '短剧、网文与视频解说的创作工作台', group: { name: 'create', label: '创作' } },
  { id: 'storyboard', label: '短剧', detail: '短剧项目：剧本、分镜与镜头生产', group: { name: 'create', label: '创作' } },
  { id: 'bgvideo', label: '背景视频', detail: '背景视频生成与替换', group: { name: 'create', label: '创作' } },
  { id: 'mv', label: 'MTV', detail: '音乐视频（MTV）制作', group: { name: 'create', label: '创作' } },
  { id: 'novel-split', label: '小说工具', detail: '小说拆章、角色与设定整理', group: { name: 'create', label: '创作' } },
  { id: 'toolbox', label: '多能宝箱', detail: '配音、字幕、剪辑等实用工具合集', group: { name: 'create', label: '创作' } },
  { id: 'videoparse', label: '视频解析', detail: '解析视频链接并整理镜头清单', group: { name: 'create', label: '创作' } },
  { id: 'wechat', label: '公众号', detail: '公众号文章排版与发布辅助', group: { name: 'create', label: '创作' } },
  { id: 'canvas', label: '画布', detail: '自由画布：节点、连线与素材拼贴', group: { name: 'create', label: '创作' } },
  { id: 'anchor', label: '口播', detail: '数字人口播视频制作', group: { name: 'create', label: '创作' } },
  { id: 'cover', label: '封面', detail: '小说 / 视频封面生成', group: { name: 'create', label: '创作' } },
  { id: 'expert', label: '提示词', detail: '提示词专家：扩写与润色', group: { name: 'create', label: '创作' } },
  { id: 'vpt', label: '转提示词', detail: '把画面描述转成视频提示词', group: { name: 'create', label: '创作' } },
  { id: 'library', label: '产物库', detail: '查看历史产物与下载', group: { name: 'create', label: '创作' } },
  { id: 'settings', label: '设置', detail: '影视工具的模型、Key 与偏好设置', group: { name: 'config', label: '配置' } },
]

/** 按当前界面语言构造弹窗选项（每次打开时调用）。 */
export function buildStudioPageOptions(): StudioCommandOption[] {
  return STUDIO_PAGES.map(page => ({
    id: page.id,
    label: t(page.label),
    detail: t(page.detail),
    group: { name: page.group.name, label: t(page.group.label) },
  }))
}

/**
 * 向 `ctx.commandUi` 注册 `/studio` 贡献。
 * @param commandUi - 官方 commandUi 服务。
 * @returns 注销函数；服务缺失/同名冲突返回空操作。
 */
export function registerStudioCommand(commandUi: unknown): () => void {
  try {
    const service = commandUi as { register?: (contribution: unknown) => unknown } | null | undefined
    if (service === null || service === undefined || typeof service.register !== 'function') return () => {}
    const dispose = service.register({
      name: 'studio',
      label: () => t('影视工具'),
      description: () => t('打开影视工具'),
      available: () => true,
      ui: {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('搜索影视工具页面'),
          empty: t('没有可用页面'),
          noResults: t('没有匹配的页面'),
        }),
        options: async () => buildStudioPageOptions(),
        onSelect: (option: { id?: unknown } | null | undefined) => {
          if (option !== null && option !== undefined && typeof option === 'object'
            && typeof option.id === 'string' && option.id !== '') {
            openPanelPage(option.id)
          }
        },
      },
    })
    return typeof dispose === 'function' ? dispose as () => void : () => {}
  } catch (error) {
    console.warn('[dsh-agnes-studio] /studio command registration failed:', error)
    return () => {}
  }
}
