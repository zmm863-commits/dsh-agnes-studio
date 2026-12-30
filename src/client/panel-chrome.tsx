/**
 * 面板「框架件」：标题栏 / 首用 Key 引导 / 左侧导航 rail。
 *
 * 由 panel.tsx 主渲染内联拆出。三者都是纯展示 + 回调，不持有 StudioPanel 的
 * 状态 —— 主题持久化、Key 检测等副作用仍由 panel 通过回调注入。
 *
 * MODULES 也随之搬到这里：它原本被标题栏和 rail 各读一次，放本文件后可保证
 * 「导航顺序」只有一个来源（此前两处依赖同一个数组，改一处容易忘另一处）。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t, useI18n } from './i18n.ts'
import { iconSvg } from './icons.ts'
import { AGNES_DOCS_URL, AGNES_PLATFORM_URL, PANEL_SIZE_LABEL, PRODUCT_NAME, type PanelSize } from './constants.ts'
import { PLUGIN_VERSION, type KeyStatus } from './studio.ts'
import {
  PANEL_KEY,
  MOUNT_MODE_KEY,
  getMountMode,
  setMountMode,
  subscribeMountMode,
  toggleMountMode,
  type MountMode,
} from './panel-state.ts'
import {
  applyUpdateFromUi,
  dismissUpdate,
  getUpdateInfo,
  refreshUpdateInfo,
  subscribeUpdateInfo,
  type UpdateInfo,
} from './update-store.ts'

// 产品名在这里再导出一次：侧栏入口的「图标 + 标签」是一对资产，都归本文件管，
// index.ts 只从这里取，少一条跨文件 import（本项目每条带扩展名的 import 都会
// 触发一条 TS5097 历史告警，能少一条是一条）。
export { PRODUCT_NAME }

// 1.4.0 · A2：显示方式与面板壳状态统一收到 panel-state.ts（单一状态源）。
// 这里保留原来的导出名：index.ts / seat.tsx / 外部调用方一行都不用改。
export {
  PANEL_KEY,
  MOUNT_MODE_KEY,
  getMountMode,
  setMountMode,
  subscribeMountMode,
  toggleMountMode,
}
export type { MountMode }

/**
 * 侧栏入口图标（16px nav-icon 观感）。
 *
 * 与包根目录的 icon.svg 同一个形象（场记板 + 播放三角），但这里必须是
 * currentColor 的线条版：侧栏会跟随宿主主题换底色，带固定深色底板的图标
 * 在浅色主题下会变成一块黑砖。
 *
 * 放在 panel-chrome 是因为两处要用：index.ts 的命令式侧栏入口、
 * seat.tsx 的官方 `sidebar.panellist` 图标行。原先它只在 index.ts 里。
 */
export const SIDEBAR_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.6" y="4.7" width="12.8" height="9.1" rx="1.6"/><path d="M1.6 7.5h12.8"/><path d="M3.5 4.7 5.1 2.3M6.7 4.7 8.3 2.3M9.9 4.7 11.5 2.3"/><path d="M6.9 9.5v3.5l3-1.75Z" fill="currentColor" stroke="none"/></svg>'

/**
 * 按宿主要求的字形尺寸取同一枚图标。
 *
 * 官方图标行会按侧栏宽/窄传 16 或 18（见 ui-sidebar 的 `SidebarPanelIconOwnerProps`），
 * 固定 14px 会在窄栏里比邻居小一号。viewBox 已经是 16×16，只换 width/height 即可。
 * @param size - 期望的方形边长（px）。
 */
export function sidebarIconAt(size: number): string {
  return SIDEBAR_ICON.replace('width="14" height="14"', `width="${size}" height="${size}"`)
}

/** 左侧导航的模块定义（数组顺序即界面顺序）。 */
/** 一个导航项。`icon` 是 icons.ts 里的图标名（不是 emoji）。 */
export interface NavModule {
  id: string
  icon: string
  name: string
}

/**
 * 左侧导航的分组（数组顺序即界面顺序）。
 *
 * 7 个模块原先平铺在一个竖条里 —— 要找「生视频」得先把 7 个图标扫一遍。现在按
 * 用途分三组，用组标题与间距建立层级：
 *   生成 —— 一步出活的；创作 —— 需要分步走的；配置 —— 低频的。
 */
export const MODULE_GROUPS: Array<{ id: string; label: string; items: NavModule[] }> = [
  {
    id: 'generate',
    label: '生成',
    items: [
      { id: 'image', icon: 'image', name: '生图' },
      { id: 'video', icon: 'video', name: '生视频' },
      // 1.7.0：角色卡（人物提示词 + 参考图资产），生图 / 生视频页可一键套用
      { id: 'characters', icon: 'character', name: '角色卡' },
    ],
  },
  {
    id: 'create',
    label: '创作',
    items: [
      { id: 'ohstory', icon: 'ohstory', name: '创作台' },
      { id: 'storyboard', icon: 'storyboard', name: '短剧' },
      { id: 'bgvideo', icon: 'bgvideo', name: '背景视频' },
      { id: 'mv', icon: 'mv', name: 'MTV' },
      { id: 'novel-split', icon: 'novel', name: '小说工具' },
      { id: 'toolbox', icon: 'toolbox', name: '多能宝箱' },
      { id: 'videoparse', icon: 'videoparse', name: '视频解析' },
      { id: 'wechat', icon: 'wechat', name: '公众号' },
      { id: 'canvas', icon: 'canvas', name: '画布' },
      { id: 'anchor', icon: 'anchor', name: '口播' },
      { id: 'cover', icon: 'cover', name: '封面' },
      { id: 'expert', icon: 'expert', name: '提示词' },
      { id: 'vpt', icon: 'vpt', name: '转提示词' },
      // 1.2.0 · T1：跨页产物总览。放创作组末尾 —— 它是「回头找东西」的出口，
      // 不是每天要走的动线，排在常用页签前面只会挤占它们的位置。
      // icon 复用图层字形（堆叠的产物）：icons.ts 不在本包写作用域内，不新增图标。
      { id: 'library', icon: 'bgvideo', name: '产物库' },
    ],
  },
]

/** 底部「配置」组（界面上与上面几组用 spacer 隔开，故不放进 MODULE_GROUPS）。 */
export const CONFIG_GROUP: { id: string; label: string; items: NavModule[] } = {
  id: 'config',
  label: '配置',
  items: [
    { id: 'settings', icon: 'settings', name: '设置' },
  ],
}

/** 全部模块拍平（标题栏按 tab 查模块名用）。 */
export const MODULES: NavModule[] = [
  ...MODULE_GROUPS.flatMap(g => g.items),
  ...CONFIG_GROUP.items,
]

/**
 * 1.4.0 · A3：底部 dock 常驻的 7 个高频入口。
 *
 * 其余 10 个进「更多」浮层（仍是一次点击可达）。数组顺序 = dock 顺序；
 * 「更多」按钮固定在常驻项之后，不参与 rail 的横向滚动，窄屏也永远看得见。
 */
export const DOCK_PRIMARY: readonly string[] = [
  'image', 'video', 'storyboard', 'anchor', 'canvas', 'library', 'settings',
]

/** 「更多」浮层里的模块（MODULES 中未常驻的项，保持 MODULES 的顺序）。 */
export const DOCK_MORE: NavModule[] = MODULES.filter(m => !DOCK_PRIMARY.includes(m.id))

/** 标题栏。 */
export interface TitlebarProps {
  /** 当前页签 id，用于显示模块名。 */
  tab: string
  /** 固定为 dark（保留字段是为了不改动调用方签名）。 */
  onToggleTheme: () => void
  /** 当前面板尺寸档位。 */
  panelSize: PanelSize
  /** 循环切换到下一档。 */
  onCycleSize: () => void
  onClose: () => void
  onDragStart: (e: MouseEvent) => void
}

/** 复制文字：优先 Clipboard API，不可用时退回 execCommand。 */
function copyPlainText(text: string): boolean {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

/**
 * 1.4.0 · A5：面板顶条的更新 chip（共享 update-store）。
 *
 * 行为：
 *  - 有更新 → 显示「vX.Y.Z 可用」；点击且宿主支持一键更新时直接 POST 更新；
 *  - 成功后按 `restartRequired` / `application` 显示「已更新 · 需重启 DSH」
 *    （或「已更新 · 刷新页面」），不再固定刷新页面；
 *  - 宿主明确 `canUpdate: false` → 只展开提示 + 复制更新命令，绝不 POST；
 *  - 「稍后」→ 忽略本次会话（store 写 sessionStorage，侧栏圆点同步隐藏）。
 */
function TitlebarUpdateChip(): unknown {
  useI18n()
  const [info, setInfo] = useState<UpdateInfo | null>(() => getUpdateInfo())
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let cancelled = false
    setInfo(getUpdateInfo())
    const off = subscribeUpdateInfo(() => {
      if (!cancelled) setInfo(getUpdateInfo())
    })
    void refreshUpdateInfo().then((next) => {
      if (!cancelled) setInfo(next)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  if (info === null || info.latest === null || info.latest === '') return null
  const latest = info.latest
  const applied = info.applied === true
  const available = info.hasUpdate === true && !applied
  if (!available && !applied) return null

  const restart = info.restartRequired === true || info.application === 'restart-required'
  const appliedText = restart ? t('已更新 · 需重启 DSH') : t('已更新 · 刷新页面')
  const chipText = busy
    ? t('更新中…')
    : applied
      ? appliedText
      : t('{0} 可用', [latest])
  const chipTitle = applied
    ? (restart
        ? t('dsh-agnes-studio 已更新到 {0}，需完全重启 DSH 后生效', [latest])
        : t('dsh-agnes-studio 已更新到 {0}，刷新页面后生效', [latest]))
    : (info.canUpdate === false
        ? t('发现新版本 {0}（当前宿主不支持一键更新，点击查看更新命令）', [latest])
        : t('发现新版本 {0}，点击一键更新', [latest]))

  const runApply = async (): Promise<void> => {
    if (busy || applied || info.canUpdate === false) {
      if (info.canUpdate === false) setOpen(v => !v)
      return
    }
    setBusy(true)
    setError('')
    setCopied(false)
    const outcome = await applyUpdateFromUi()
    setBusy(false)
    if (outcome.ok) {
      setOpen(false)
      setInfo(getUpdateInfo())
      return
    }
    setError(outcome.error || t('更新失败'))
    setOpen(true)
  }

  const showDetail = open && !applied

  return createElement('span', { className: 'agnes-upd agnes-titlebar-upd' },
    createElement('button', {
      type: 'button',
      className: 'agnes-upd-chip',
      disabled: busy,
      title: chipTitle,
      'aria-expanded': showDetail ? 'true' : 'false',
      onClick: (event: MouseEvent) => {
        event.preventDefault()
        event.stopPropagation()
        void runApply()
      },
    }, chipText),
    available
      ? createElement('button', {
          type: 'button',
          className: 'agnes-titlebar-upd-later',
          title: t('本次会话不再提醒'),
          onClick: (event: MouseEvent) => {
            event.preventDefault()
            event.stopPropagation()
            dismissUpdate()
          },
        }, t('稍后'))
      : null,
    showDetail
      ? createElement('span', { className: 'agnes-upd-detail' },
          createElement('span', { className: 'agnes-upd-body' },
            createElement('span', { className: 'agnes-upd-title' },
              error !== ''
                ? t('更新失败：{0}', [error])
                : (info.canUpdate === false
                    ? t('当前宿主不支持一键更新，请复制更新命令手动更新。')
                    : t('更新到 dsh-agnes-studio {0}（当前 {1}）', [latest, info.current])),
            ),
            info.canUpdate === false
              ? createElement('code', { className: 'agnes-upd-cmd' },
                  info.command || 'dsh plugin add dsh-agnes-studio@latest')
              : null,
            createElement('span', { className: 'agnes-upd-actions' },
              info.canUpdate !== false
                ? createElement('button', {
                    type: 'button',
                    className: 'agnes-upd-btn agnes-upd-btn-primary',
                    disabled: busy,
                    onClick: (event: MouseEvent) => {
                      event.preventDefault()
                      event.stopPropagation()
                      void runApply()
                    },
                  }, busy ? t('更新中…') : t('重试更新'))
                : createElement('button', {
                    type: 'button',
                    className: 'agnes-upd-btn agnes-upd-btn-primary',
                    onClick: (event: MouseEvent) => {
                      event.preventDefault()
                      event.stopPropagation()
                      const ok = copyPlainText(info.command || 'dsh plugin add dsh-agnes-studio@latest')
                      setCopied(ok)
                    },
                  }, copied ? t('已复制 ✓') : t('复制更新命令')),
              createElement('button', {
                type: 'button',
                className: 'agnes-upd-btn',
                onClick: (event: MouseEvent) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setOpen(false)
                },
              }, t('关闭')),
              createElement('button', {
                type: 'button',
                className: 'agnes-upd-btn',
                onClick: (event: MouseEvent) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setOpen(false)
                  dismissUpdate()
                },
              }, t('稍后提醒')),
            ),
          ),
        )
      : null,
  )
}

/**
 * 标题栏：图标 + 产品名 + 当前模块名 + 主题切换 + 关闭，整条可拖拽。
 * @param props - 数据与回调。
 */
export function PanelTitlebar(props: TitlebarProps): unknown {
  const { tab, panelSize, onCycleSize, onClose, onDragStart } = props
  const moduleName = t(MODULES.find(m => m.id === tab)?.name ?? (tab === 'settings' ? '设置' : ''))

  // 显示方式开关跟着 store 走：停靠态时面板是整页，只有标题栏这一处能切回浮层
  // （设置页在 settings-tab.tsx，本轮写作用域不含它，见交付说明「没做什么」）。
  const [mountMode, setMode] = useState(getMountMode())
  useEffect(() => subscribeMountMode(() => { setMode(getMountMode()) }), [])

  return createElement('div', {
    className: 'agnes-titlebar',
    onMouseDown: onDragStart,
  },
    createElement('span', {
      className: 'agnes-titlebar-icon',
      dangerouslySetInnerHTML: { __html: iconSvg('video', 16) },
    }),
    createElement('span', { className: 'agnes-titlebar-text' }, t(PRODUCT_NAME)),
    createElement('span', { className: 'agnes-titlebar-module' }, moduleName),
    createElement('div', { className: 'agnes-titlebar-spacer' }),
    createElement('button', {
      // 复用尺寸按钮的观感（两个胶囊排在一起要像一家），.agnes-mount-toggle
      // 只负责「停靠态点亮」这一件事，见 styles/32-shell.ts。
      className: 'agnes-size-toggle agnes-mount-toggle',
      'data-ag-mount': mountMode,
      onClick: toggleMountMode,
      'aria-label': t('显示方式：浮层 / 停靠（点击切换）'),
      title: mountMode === 'dock'
        ? t('显示方式：停靠 — 面板是 DSH 主区的整页，点击切回浮层')
        : t('显示方式：浮层（默认）— 点击把面板停靠成 DSH 主区整页'),
    }, mountMode === 'dock' ? t('停靠') : t('浮层')),
    createElement('button', {
      className: 'agnes-size-toggle',
      onClick: onCycleSize,
      title: t('面板尺寸：{0}（点击切换紧凑 / 标准 / 全屏）', [t(PANEL_SIZE_LABEL[panelSize])]),
    }, t(PANEL_SIZE_LABEL[panelSize])),
    // 主题切换按钮已移除：本插件只有深色一套皮肤（浅色主题的样式与深色玻璃
    // 面板冲突太多，维护两套成本高于收益）。
    createElement('span', {
      // 版本号常驻标题栏：用户反馈「打不开」时，第一个要确认的就是他是哪一版
      className: 'agnes-badge agnes-badge-version',
      title: `dsh-agnes-studio v${PLUGIN_VERSION}`,
    }, `v${PLUGIN_VERSION}`),
    createElement(TitlebarUpdateChip),
    createElement('span', { className: 'agnes-badge agnes-badge-free' }, t('生图/视频免费')),
    createElement('button', {
      className: 'agnes-titlebar-btn',
      onClick: onClose,
      title: t('关闭'),
      'aria-label': t('关闭'),
    }, '✕'),
  )
}

// ── 1.4.0 · A4：本机 .env 路径（动态读宿主 dataRoot）───────────────────────

/** 拿不到宿主存储信息时的兜底路径（与 README / 设置页口径一致）。 */
export const FALLBACK_ENV_PATH = '$DSH_HOME/.env'

/**
 * 从 `/agnes-studio/api/storage/info` 的响应推导 `.env` 路径。
 *
 * 宿主返回 dataRoot 时优先展示真实路径；dataRoot 习惯是 `$DSH_HOME/agnes-studio`，
 * 而 `.env` 位于它的上一级（`$DSH_HOME/.env`），两种形态都处理。
 * 任何字段缺失都回落到 `$DSH_HOME/.env`，绝不显示写死的固定路径。
 * @param raw - 接口 JSON（顶层或 `data` 包裹都接受）。
 * @returns 展示给用户的本机 .env 路径。
 */
export function envPathFromStorageInfo(raw: unknown): string {
  const top = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const nested = top.data !== null && typeof top.data === 'object'
    ? top.data as Record<string, unknown>
    : {}
  const pick = (key: string): string => {
    for (const source of [top, nested]) {
      const value = source[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
    return ''
  }
  const direct = pick('envPath') || pick('envFile')
  if (direct !== '') return direct
  const home = pick('dshHome') || pick('dshHomePath')
  const root = pick('dataRoot')
  if (root !== '') {
    const clean = root.replace(/[\\/]+$/, '')
    if (/(^|[\\/])agnes-studio$/i.test(clean)) {
      const parent = clean.replace(/[\\/][^\\/]+$/, '')
      if (parent !== '') return parent + '/.env'
      return FALLBACK_ENV_PATH
    }
    if (home !== '') return home.replace(/[\\/]+$/, '') + '/.env'
    return clean + '/.env'
  }
  if (home !== '') return home.replace(/[\\/]+$/, '') + '/.env'
  return FALLBACK_ENV_PATH
}

/** 读一次宿主存储信息，返回 .env 路径（失败静默回落）。 */
export async function fetchStorageEnvPath(): Promise<string> {
  try {
    const resp = await fetch('/agnes-studio/api/storage/info', {
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!resp.ok) return FALLBACK_ENV_PATH
    const data: unknown = await resp.json()
    return envPathFromStorageInfo(data)
  } catch {
    return FALLBACK_ENV_PATH
  }
}

/** 组件用：挂载时读一次 .env 路径，拿不到就显示 `$DSH_HOME/.env`。 */
export function useStorageEnvPath(): string {
  const [path, setPath] = useState(FALLBACK_ENV_PATH)
  useEffect(() => {
    let cancelled = false
    void fetchStorageEnvPath().then((next) => {
      if (!cancelled) setPath(next)
    })
    return () => { cancelled = true }
  }, [])
  return path
}

/** 首用 API Key 引导。 */
export interface KeyGuideProps {
  checkingKey: boolean
  keyStatus: KeyStatus
  onClose: () => void
  onRecheck: () => void
  /** 1.4.0 · A4：切到面板设置页，让用户直接填厂商密钥。 */
  onOpenSettings: () => void
}

/**
 * 首次使用的 Key 获取引导。
 *
 * 1.4.0 · A4：不再写死固定路径、不再只说 Agnes ——
 *  - 主按钮直接切到面板设置（厂商密钥）；
 *  - 文案写明任一厂商 Key 即可 / Ollama 免 Key / 口播 TTS 另需 MIMO_API_KEY；
 *  - 本机 .env 路径动态取自宿主 `/agnes-studio/api/storage/info` 的 dataRoot。
 * @param props - 数据与回调。
 */
export function KeyGuide(props: KeyGuideProps): unknown {
  const { checkingKey, keyStatus, onClose, onRecheck, onOpenSettings } = props
  const envPath = useStorageEnvPath()

  return createElement('div', { className: 'agnes-keyguide' },
    createElement('div', { className: 'agnes-keyguide-head' },
      createElement('span', { className: 'agnes-keyguide-title' }, t('首次使用：配置一个 API Key')),
      createElement('button', {
        className: 'agnes-keyguide-close',
        onClick: onClose,
        title: t('收起'),
      }, t('收起')),
    ),
    createElement('div', { className: 'agnes-keyguide-steps' },
      createElement('div', { className: 'agnes-keyguide-step' },
        createElement('span', { className: 'agnes-keyguide-num' }, '1'),
        createElement('span', null, t('打开本面板「设置 → 厂商密钥」，填入任一厂商的 Key（Agnes / DeepSeek / Qwen / 豆包 / MiniMax 均可；Ollama 免 Key）')),
      ),
      createElement('div', { className: 'agnes-keyguide-step' },
        createElement('span', { className: 'agnes-keyguide-num' }, '2'),
        createElement('span', null,
          t('也可以写进本机 .env：'),
          createElement('code', null, envPath),
          t('（如 '),
          createElement('code', null, 'AGNES_API_KEY=sk-...'),
          t('；口播 TTS 另需 '),
          createElement('code', null, 'MIMO_API_KEY'),
          t('）'),
        ),
      ),
      createElement('div', { className: 'agnes-keyguide-step' },
        createElement('span', { className: 'agnes-keyguide-num' }, '3'),
        createElement('span', null, t('点「重新检测」确认状态，状态栏显示「API 已连接」即可开始创作')),
      ),
    ),
    createElement('div', { className: 'agnes-keyguide-actions' },
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
        onClick: onOpenSettings,
      }, t('打开面板设置 → 厂商密钥')),
      createElement('a', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
        href: AGNES_PLATFORM_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, t('去注册 / 登录 Agnes')),
      createElement('a', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
        href: AGNES_DOCS_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, t('官方文档')),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        disabled: checkingKey,
        onClick: onRecheck,
      }, checkingKey ? t('检测中…') : t('重新检测')),
      keyStatus === 'ready'
        ? createElement('span', { className: 'agnes-keyguide-ok' }, t('Key 已配置'))
        : null,
    ),
    createElement('div', { className: 'agnes-keyguide-note' },
      t('任一厂商 Key 即可；Ollama 免 Key；口播 TTS 另需 MIMO_API_KEY。Key 只保存在本机、只由后端进程用于调用 API，网页里不会出现；免费额度以平台规则为准。'),
    ),
  )
}

/** 左侧图标栏：常驻高频页 + 「更多」浮层。 */
export interface NavRailProps {
  /** 当前页签 id。 */
  tab: string
  onSelect: (id: string) => void
  /** 保留位：把主操作注入到栏底（当前由工作区自己承载）。 */
  trailing?: unknown
}

/** 「更多」浮层里的图标。 */
const MORE_ICON =
  '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.35" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<circle cx="3.2" cy="3.2" r="1.1"/><circle cx="8" cy="3.2" r="1.1"/><circle cx="12.8" cy="3.2" r="1.1"/>'
  + '<circle cx="3.2" cy="8" r="1.1"/><circle cx="8" cy="8" r="1.1"/><circle cx="12.8" cy="8" r="1.1"/>'
  + '<circle cx="3.2" cy="12.8" r="1.1"/><circle cx="8" cy="12.8" r="1.1"/><circle cx="12.8" cy="12.8" r="1.1"/>'
  + '</svg>'

/**
 * 底部 dock：常驻 7 个高频入口 + 「更多」浮层 + 尾部主操作。
 *
 * 交互约定：
 *  - dock 可以**横向拖动/滚动**（鼠标拖、触控板横向滑、滚轮），窄窗口不会把按钮压扁；
 *  - 拖动超过 4px 就吞掉随后的 click，避免"滑一下顺手切了页签"；
 *  - 「更多」按钮固定在 rail 外侧（不随滚动消失），浮层原地弹出，点外部/按 Esc 关闭；
 *  - 浮层里的 10 个入口与常驻项共用同一套按钮样式与页签切换回调。
 *
 * @param props - 数据与回调。
 */
export function NavRail(props: NavRailProps): unknown {
  const { tab, onSelect, trailing } = props
  const railRef = useRef<HTMLElement | null>(null)
  const moreWrapRef = useRef<HTMLDivElement | null>(null)
  const drag = useRef({ active: false, startX: 0, scrollLeft: 0, moved: 0 })
  const [moreOpen, setMoreOpen] = useState(false)

  const primary = DOCK_PRIMARY
    .map(id => MODULES.find(m => m.id === id))
    .filter((m): m is NavModule => m !== undefined)
  const moreItems = DOCK_MORE
  const moreActive = moreItems.some(m => m.id === tab)

  // 点击外部 / Esc 关闭「更多」浮层（只在打开时挂监听）
  useEffect(() => {
    if (!moreOpen) return undefined
    const onDocDown = (event: MouseEvent): void => {
      const wrap = moreWrapRef.current
      if (wrap === null) return
      const target = event.target as Node | null
      if (target !== null && wrap.contains(target)) return
      setMoreOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('mousedown', onDocDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onDocDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [moreOpen])

  // 切换页签后把「更多」收起来（从命令面板/侧栏切页时也不该悬着）
  useEffect(() => { setMoreOpen(false) }, [tab])

  const item = (m: NavModule): unknown => createElement('button', {
    key: m.id,
    className: `agnes-rail-item${tab === m.id ? ' active' : ''}`,
    'data-tab': m.id,
    onClick: () => {
      if (drag.current.moved > 4) { drag.current.moved = 0; return }
      onSelect(m.id)
    },
    title: t(m.name),
  },
    createElement('span', {
      className: 'agnes-rail-icon',
      dangerouslySetInnerHTML: { __html: iconSvg(m.icon, 18) },
    }),
    createElement('span', { className: 'agnes-rail-label' }, t(m.name)),
  )

  const moreItem = (m: NavModule): unknown => createElement('button', {
    key: m.id,
    type: 'button',
    className: `agnes-dock-more-item${tab === m.id ? ' active' : ''}`,
    'data-tab': m.id,
    title: t(m.name),
    onClick: () => {
      onSelect(m.id)
      setMoreOpen(false)
    },
  },
    createElement('span', {
      className: 'agnes-dock-more-icon',
      dangerouslySetInnerHTML: { __html: iconSvg(m.icon, 16) },
    }),
    createElement('span', { className: 'agnes-dock-more-label' }, t(m.name)),
  )

  // 拖动滚动：鼠标按下即抓取，位移超过阈值就当成滑动而不是点击
  const onPointerDown = (event: MouseEvent | TouchEvent): void => {
    const node = railRef.current
    if (node === null) return
    const point = 'touches' in event ? event.touches[0] : (event as MouseEvent)
    drag.current = { active: true, startX: point.clientX, scrollLeft: node.scrollLeft, moved: 0 }
    node.dataset.dragging = 'true'
  }
  const onPointerMove = (event: MouseEvent | TouchEvent): void => {
    const node = railRef.current
    if (node === null || !drag.current.active) return
    const point = 'touches' in event ? event.touches[0] : (event as MouseEvent)
    const dx = point.clientX - drag.current.startX
    drag.current.moved = Math.max(drag.current.moved, Math.abs(dx))
    if (drag.current.moved > 4) node.scrollLeft = drag.current.scrollLeft - dx
  }
  const onPointerUp = (): void => {
    const node = railRef.current
    drag.current.active = false
    if (node !== null) delete node.dataset.dragging
    // 让 click 先跑完再复位，避免误判为滑动
    setTimeout(() => { drag.current.moved = 0 }, 0)
  }

  // 切换页签后把当前项带回视窗内：滑走之后不能让人不知道自己在哪
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const node = railRef.current
      if (node === null || node.scrollWidth <= node.clientWidth + 1) return
      const active = node.querySelector<HTMLElement>('.agnes-rail-item.active')
      if (active === null) return
      // offsetLeft 是布局值：面板入场动画的 transform 不会让它失真
      const itemLeft = active.offsetLeft
      const viewLeft = node.scrollLeft
      const inside = itemLeft >= viewLeft - 1 && itemLeft + active.offsetWidth <= viewLeft + node.clientWidth + 1
      if (inside) return
      node.scrollTo({
        left: Math.max(0, itemLeft - (node.clientWidth - active.offsetWidth) / 2),
        behavior: 'smooth',
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [tab])

  // 滚轮：一次滚轮 = 一格，把后面的图标"依次"带出来。
  // 必须用原生监听（React 的 onWheel 在部分环境是 passive，preventDefault 无效）。
  useEffect(() => {
    const node = railRef.current
    if (node === null) return undefined
    let lockedUntil = 0
    const onWheel = (event: WheelEvent): void => {
      // 触摸板的横向手势交给浏览器原生处理
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      if (node.scrollWidth <= node.clientWidth + 1) return
      event.preventDefault()
      const now = Date.now()
      // 220ms 闸门：一次滚轮手感的"一格"内不重复推进
      if (now < lockedUntil) return
      lockedUntil = now + 220
      const item = node.querySelector<HTMLElement>('.agnes-rail-item')
      const step = (item?.offsetWidth ?? 58) + 2
      const max = node.scrollWidth - node.clientWidth
      const next = node.scrollLeft + (event.deltaY > 0 ? step : -step)
      node.scrollTo({ left: Math.min(max, Math.max(0, next)), behavior: 'smooth' })
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => { node.removeEventListener('wheel', onWheel) }
  }, [])

  return createElement('div', { className: 'agnes-dock-wrap' },
    createElement('nav', {
      className: 'agnes-rail',
      ref: railRef,
      onMouseDown: onPointerDown,
      onMouseMove: onPointerMove,
      onMouseUp: onPointerUp,
      onMouseLeave: onPointerUp,
      onTouchStart: onPointerDown,
      onTouchMove: onPointerMove,
      onTouchEnd: onPointerUp,
    },
      ...primary.map(item),
    ),
    createElement('div', {
      className: 'agnes-dock-more-wrap',
      ref: moreWrapRef,
    },
      createElement('button', {
        type: 'button',
        className: `agnes-rail-item agnes-rail-more${moreOpen || moreActive ? ' active' : ''}`,
        'data-ag-more': '',
        'aria-haspopup': 'true',
        'aria-expanded': moreOpen ? 'true' : 'false',
        title: t('更多'),
        onClick: () => setMoreOpen((v: boolean) => !v),
      },
        createElement('span', {
          className: 'agnes-rail-icon',
          dangerouslySetInnerHTML: { __html: MORE_ICON },
        }),
        createElement('span', { className: 'agnes-rail-label' }, t('更多')),
      ),
      moreOpen
        ? createElement('div', {
            className: 'agnes-dock-more',
            role: 'menu',
          }, ...moreItems.map(moreItem))
        : null,
    ),
    trailing ?? null,
  )
}
