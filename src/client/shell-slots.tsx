/**
 * 1.7.0 · DSH 0.4 官方侧栏插槽接入（全部可选：旧宿主没有这些槽时自动不显示）。
 *
 * 接入三处，都是「不改变默认浮层行为」的增量入口：
 *  - `sidebar.session.action`（HOC）：新建会话行右侧多一个「打开影视工具」按钮；
 *  - `sidebar.workspaces.header.action`（list）：会话区标题栏（搜索/视图旁）再放一个
 *    快捷图标按钮（新建会话行被隐藏时也能进面板）；
 *  - `sidebar.panellist.trailing`（list）：停靠模式下我方侧栏行尾显示队列里正在跑 /
 *    排队的任务数（非交互）。
 *
 * 注意 `sidebar.toggle.badge` 是 single 槽，官方 settings-general 已占用（priority 0），
 * 再注册同优先级会直接抛 Loading 错误 —— 所以折叠态的任务数改挂在我们自己的侧栏入口
 * 按钮上（见 index.ts 的队列徽标），不去抢这个槽。
 *
 * 样式用 DSH 自己的 --dsw-alias-* 变量（侧栏在插件面板之外，不能依赖面板内的
 * --ag-* 主题令牌）；根节点只带自己的 .agnes-dsh-* 类名，**不要**再带
 * data-dsh-agnes-studio —— 那个属性是面板根节点的作用域标记，面板根布局规则
 * 会命中它，把侧栏按钮 fixed 到视口中央（issue #10）。规则写在 11-shell-host。
 * 点击统一走 setStudioOpener 注入的「打开面板」函数（由 index.ts 提供三处自愈逻辑）。
 */
import { createElement, useEffect, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { queue } from './queue.ts'
import { sidebarIconAt } from './panel-chrome.tsx'

let opener: (() => void) | null = null

/** 由 index.ts 注入「打开影视工具面板」的函数（带停靠 / 浮层自愈）。 */
export function setStudioOpener(fn: (() => void) | null): void {
  opener = fn
}

function openStudio(): void {
  try {
    if (opener !== null) opener()
  } catch (error) {
    console.warn('[dsh-agnes-studio] open from sidebar slot failed:', error)
  }
}

/** 队列里正在运行 / 排队的任务数。 */
function mergeCount(): number {
  try {
    const c = queue.counts()
    return (Number(c.running) || 0) + (Number(c.queued) || 0)
  } catch {
    return 0
  }
}

function useQueueCount(): number {
  const [count, setCount] = useState<number>(() => mergeCount())
  useEffect(() => {
    const off = queue.subscribe(() => { setCount(mergeCount()) })
    setCount(mergeCount())
    return off
  }, [])
  return count
}

/**
 * `sidebar.session.action` HOC：只给展开态（wide）加一个图标按钮，折叠窄栏
 * 原样返回 children（不挤占新建会话的图标位）。
 */
export function AgnesNewSessionAction(props: { children?: unknown; wide?: boolean }): unknown {
  const children = props.children
  if (props.wide !== true) return children
  return createElement('span', { className: 'agnes-dsh-quick-wrap' },
    children,
    createElement('button', {
      type: 'button',
      className: 'agnes-dsh-quick',
      title: t('打开影视工具（生图 / 生视频 / 短剧）'),
      'aria-label': t('打开影视工具'),
      'data-agnes-quick-open': '',
      onClick: (event: Event) => {
        event.preventDefault()
        event.stopPropagation()
        openStudio()
      },
    }, createElement('span', {
      className: 'agnes-dsh-quick-icon',
      dangerouslySetInnerHTML: { __html: sidebarIconAt(15) },
    })),
  )
}

/** `sidebar.workspaces.header.action`：会话区标题栏的快捷入口按钮。 */
export function AgnesWorkspaceHeaderAction(): unknown {
  return createElement('button', {
    type: 'button',
    className: 'agnes-dsh-quick',
    title: t('打开影视工具（生图 / 生视频 / 短剧）'),
    'aria-label': t('打开影视工具'),
    'data-agnes-workspace-action': '',
    onClick: (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      openStudio()
    },
  }, createElement('span', {
    className: 'agnes-dsh-quick-icon',
    dangerouslySetInnerHTML: { __html: sidebarIconAt(15) },
  }))
}

/** `sidebar.panellist.trailing`：停靠模式下我方面板行尾的任务数（非交互）。 */
export function AgnesPanelTrailing(): unknown {
  const count = useQueueCount()
  if (count <= 0) return null
  return createElement('span', {
    className: 'agnes-dsh-trailing',
    'aria-hidden': 'true',
  }, String(count))
}
