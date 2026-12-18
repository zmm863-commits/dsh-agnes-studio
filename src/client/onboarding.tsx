/**
 * 1.4.0 D3 · 首启三步清单（客户端）：挂载在 panel.tsx 根部。
 *
 * 三步自动打勾：
 *  1. 配好任一厂商 Key（/agnes-studio/api/status，兼容 /models 的 configuredVendors）；
 *  2. 成功生成过一张图 / 一段视频（本地历史 agnes-studio-history 或产物索引有内容）；
 *  3. 新建或绑定过项目（宿主项目列表或创作台本地项目）。
 * 挂载时请求一次并缓存；全部完成、点「×」或「不再提示」后返回 null。
 * 「不再提示」写入 localStorage `agnes-onboarding-dismissed`。
 */
import { createElement, useEffect, useRef, useState } from './react-shim.ts'
import { t } from './i18n.ts'

/** 首启清单 props（panel.tsx 根部挂载）。 */
export interface OnboardingProps {
  onOpenPage: (id: string) => void
  onOpenSettings: () => void
}

const DISMISS_KEY = 'agnes-onboarding-dismissed'
const HISTORY_KEY = 'agnes-studio-history'
const STUDIO_PROJECTS_KEY = 'agnes-studio-projects'
const API = '/agnes-studio/api'

function readDismissed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

function writeDismissed(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(DISMISS_KEY, '1')
  } catch { /* ignore */ }
}

/** 本地数组存储是否非空（历史 / 创作台项目）。 */
function hasLocalList(key: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    const raw = localStorage.getItem(key)
    if (raw === null || raw.trim() === '') return false
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) && parsed.length > 0
  } catch {
    return false
  }
}

async function fetchJson(url: string): Promise<unknown> {
  try {
    const resp = await fetch(url, { credentials: 'same-origin' })
    if (!resp.ok) return null
    return await resp.json()
  } catch {
    return null
  }
}

/** 任一厂商已配置 Key（status 或 models.configuredVendors 任一为真）。 */
async function checkKeyConfigured(): Promise<boolean> {
  const [status, models] = await Promise.all([
    fetchJson(`${API}/status`),
    fetchJson(`${API}/models`),
  ])
  const s = status !== null && typeof status === 'object' ? status as Record<string, unknown> : null
  if (s !== null) {
    if (s.configured === true) return true
    const vendors = s.vendors
    if (vendors !== null && typeof vendors === 'object') {
      for (const value of Object.values(vendors as Record<string, unknown>)) {
        if (value !== null && typeof value === 'object' && (value as Record<string, unknown>).configured === true) return true
      }
    }
  }
  const m = models !== null && typeof models === 'object' ? models as Record<string, unknown> : null
  if (m !== null && Array.isArray(m.configuredVendors) && m.configuredVendors.length > 0) return true
  return false
}

/** 成功生成过内容：本地历史非空，或产物索引至少 1 条。 */
async function checkGenerated(historyDone: boolean): Promise<boolean> {
  if (historyDone) return true
  const data = await fetchJson(`${API}/media/index?limit=1`)
  const obj = data !== null && typeof data === 'object' ? data as Record<string, unknown> : null
  return obj !== null && obj.ok === true && Array.isArray(obj.items) && obj.items.length > 0
}

/** 项目存在：创作台本地项目非空，或宿主项目列表非空。 */
async function checkProject(studioDone: boolean): Promise<boolean> {
  if (studioDone) return true
  const data = await fetchJson(`${API}/project/list`)
  const obj = data !== null && typeof data === 'object' ? data as Record<string, unknown> : null
  return obj !== null && obj.ok === true && Array.isArray(obj.projects) && obj.projects.length > 0
}

const POPOVER_STYLE: Record<string, unknown> = {
  position: 'absolute',
  left: 0,
  bottom: 'calc(100% + 10px)',
  zIndex: 60,
  width: 'min(360px, calc(100vw - 32px))',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '14px',
  borderRadius: '14px',
  border: '1px solid var(--ag-line, rgba(255,255,255,0.14))',
  // 实底（不是半透明 surface）：浮层底下是参数区/控件，半透明会叠字
  background: 'var(--ag-bg-1, #101731)',
  color: 'var(--ag-text-1, #eef2fb)',
  boxShadow: '0 18px 48px rgba(0,0,0,0.5)',
  fontSize: '12px',
  lineHeight: 1.5,
  textAlign: 'left',
}
const HINT_STYLE: Record<string, unknown> = { fontSize: '11px', lineHeight: 1.5, color: 'var(--ag-text-3, #6e80a3)' }
const TRIGGER_STYLE: Record<string, unknown> = {
  border: '1px solid var(--ag-line, rgba(255,255,255,0.16))',
  background: 'var(--ag-surface-2, rgba(255,255,255,0.06))',
  color: 'var(--ag-text-2, #c3cbe0)',
  fontSize: '11px',
  lineHeight: 1.4,
  padding: '1px 8px',
  borderRadius: '999px',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

/**
 * 首启三步清单（1.4.0 D3）。
 *
 * 形态：状态栏里的一个小胶囊「三步上手 2/3」，点开才是清单浮层。
 * 为什么不常驻展开：1.4.0 初版把它做成 fixed 浮卡，盖在参数区与「更多」浮层上，
 * 又是半透明底，底下的控件文字透上来像乱码；改成面板内横条又会挤占固定高度页面
 * （短剧「新建短剧」表单会被切掉）。收进状态栏后不占内容区高度、不遮挡任何控件，
 * 点开时浮层用实底 + 高 z-index，点外面或 Esc 自动收起。
 */
export function OnboardingChecklist(props: OnboardingProps): unknown {
  const { onOpenPage, onOpenSettings } = props
  const [hidden, setHidden] = useState(readDismissed)
  const [closed, setClosed] = useState(false)
  const [open, setOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [keyOk, setKeyOk] = useState(false)
  const [generated, setGenerated] = useState(false)
  const [projectOk, setProjectOk] = useState(false)
  const [refreshToken, setRefreshToken] = useState(0)
  const wrapRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    let alive = true
    setLoaded(false)
    const historyDone = hasLocalList(HISTORY_KEY)
    const studioDone = hasLocalList(STUDIO_PROJECTS_KEY)
    void Promise.all([
      checkKeyConfigured(),
      checkGenerated(historyDone),
      checkProject(studioDone),
    ]).then(([a, b, c]) => {
      if (!alive) return
      setKeyOk(a)
      setGenerated(b)
      setProjectOk(c)
      setLoaded(true)
    })
    return () => { alive = false }
  }, [refreshToken])

  // 点外面 / Esc 收起浮层
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      const el = wrapRef.current
      if (el !== null && event.target instanceof Node && !el.contains(event.target)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // 不再提示（持久化）或全部完成：不渲染（状态栏里不占位）
  if (hidden || closed || !loaded) return null
  const doneCount = (keyOk ? 1 : 0) + (generated ? 1 : 0) + (projectOk ? 1 : 0)
  if (doneCount >= 3) return null

  const dismissForever = (): void => {
    writeDismissed()
    setOpen(false)
    setHidden(true)
  }

  const steps: Array<{ key: string; title: string; desc: string; done: boolean; actionLabel: string; action: () => void }> = [
    {
      key: 'key',
      title: t('配置任一厂商 Key'),
      desc: t('在设置里填好 Agnes / DeepSeek / Qwen / 豆包 / MiniMax 任一厂商的 Key（Ollama 需本地运行）。'),
      done: keyOk,
      actionLabel: t('去设置'),
      action: onOpenSettings,
    },
    {
      key: 'generate',
      title: t('成功生成过一张图或一段视频'),
      desc: t('生成历史或产物库里有内容后自动打勾。'),
      done: generated,
      actionLabel: t('去生图'),
      action: () => onOpenPage('image'),
    },
    {
      key: 'project',
      title: t('新建或绑定一个项目'),
      desc: t('在产物库顶部新建项目，把产物归入某个项目。'),
      done: projectOk,
      actionLabel: t('去产物库'),
      action: () => onOpenPage('library'),
    },
  ]

  return createElement('span', {
    ref: wrapRef,
    style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
    'data-ag-onboarding': '',
  },
    createElement('button', {
      type: 'button',
      style: TRIGGER_STYLE,
      title: t('首启三步清单：配置 Key / 生成一次 / 新建项目'),
      'aria-expanded': open,
      onClick: () => setOpen((v: boolean) => !v),
    }, `${t('三步上手')} ${doneCount}/3`),
    open
      ? createElement('div', { style: POPOVER_STYLE, role: 'dialog', 'aria-label': t('三步上手') },
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            createElement('span', { style: { fontSize: '13.5px', fontWeight: 600 } }, t('三步上手')),
            createElement('span', { style: { flex: '1 1 auto' } }),
            createElement('span', { style: HINT_STYLE }, t('已完成 {0}/3', [doneCount])),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('本次先关闭'),
              'aria-label': t('关闭'),
              onClick: () => setOpen(false),
            }, '×'),
          ),
          ...steps.map((step, i) => createElement('div', {
            key: step.key,
            style: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '6px 0', borderTop: '1px solid var(--ag-line, rgba(255,255,255,0.08))' },
          },
            createElement('span', {
              style: {
                flex: '0 0 auto',
                width: '20px',
                height: '20px',
                borderRadius: '999px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '11px',
                fontWeight: 600,
                color: step.done ? '#0b1a10' : 'var(--ag-text-3, #6e80a3)',
                background: step.done ? '#2ecc71' : 'var(--ag-surface-2, rgba(255,255,255,0.06))',
                border: step.done ? '1px solid #2ecc71' : '1px solid var(--ag-line, rgba(255,255,255,0.14))',
              },
            }, step.done ? '✓' : String(i + 1)),
            createElement('div', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
              createElement('span', { style: { fontSize: '12px', fontWeight: 600, color: step.done ? 'var(--ag-text-3, #6e80a3)' : 'var(--ag-text-1, #eef2fb)', textDecoration: step.done ? 'line-through' : 'none' } }, step.title),
              createElement('span', { style: HINT_STYLE }, step.desc),
            ),
            !step.done
              ? createElement('button', {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                  style: { flex: '0 0 auto' },
                  onClick: () => { setOpen(false); step.action() },
                }, step.actionLabel)
              : null,
          )),
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' } },
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('重新检查三步的完成状态'),
              onClick: () => setRefreshToken((n: number) => n + 1),
            }, t('刷新状态')),
            createElement('span', { style: { flex: '1 1 auto' } }),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              title: t('以后不再自动弹出这个清单（存 localStorage）'),
              onClick: dismissForever,
            }, t('不再提示')),
          ),
        )
      : null,
  )
}
