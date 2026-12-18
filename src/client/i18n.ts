/**
 * 客户端界面本地化（跟随 DSH 的语言设置）。
 *
 * 【为什么用中文原文当 key】16 个页面长期硬编码中文；逐条另起英文 key 只会多出
 * 一层无语义的映射，还会让「改了中文忘了改 key」静默失配。中文原文本身唯一、可读，
 * 缺英文翻译时原样退回中文 —— 不会出现空白或把 key 漏到界面上。
 * 【为什么默认 zh】离线冒烟 / 精简 profile 没有 locale 服务；连不上时保持改造前的
 * 中文界面，冒烟断言与老用户看到的都不变。
 * 【怎么跟随】installI18n(ctx) 读 DSH 的 locale 服务（ctx.get('locale')，运行期
 * 按需取 —— 不写进 inject：服务缺失时不能把 apply() 挂起，这是历史教训）。启动时按
 * 当前 active 判定中/英（非中文一律回落英文），并订阅变化；useI18n() 让组件在切换
 * 语言时重渲染。
 * 【不配这层的文案】持久化的默认值（画布节点默认标题等）、协议字段、日志保持中文，
 * 它们不是「界面文案」，翻译了反而会把数据写脏。
 */
import { useEffect, useState } from './react-shim.ts'

/** (中文原文 → 英文) 词典按文件分片，避免多个包并行改同一文件。 */
import { EN_A } from './i18n-en-a.ts'
import { EN_B } from './i18n-en-b.ts'
import { EN_C } from './i18n-en-c.ts'
import { EN_D } from './i18n-en-d.ts'

const EN: Record<string, string> = { ...EN_A, ...EN_B, ...EN_C, ...EN_D }

export type LocaleTag = 'zh' | 'en'

let active: LocaleTag = 'zh'
const listeners = new Set<() => void>()

/** 当前界面语言（'zh' | 'en'）。 */
export function getLocaleTag(): LocaleTag {
  return active
}

/** DSH locale id → 本插件的两档语言；非中文一律按英文（DSH 的其它语言回落 en）。 */
function tagOf(id: unknown): LocaleTag {
  return typeof id === 'string' && id.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

/**
 * 接上 DSH 的 locale 服务。服务不存在或接口变化时静默保持中文，绝不抛
 * （客户端加载期/apply 期抛异常会让整个面板下线）。
 * @returns 清理函数（取消订阅）。
 */
export function installI18n(ctx: any): () => void {
  let locale: any
  try {
    locale = typeof ctx?.get === 'function' ? ctx.get('locale') : undefined
  } catch { locale = undefined }
  if (locale == null) {
    try { locale = ctx?.locale } catch { locale = undefined }
  }
  if (locale == null || typeof locale !== 'object') return () => {}

  // 注册字典：让 DSH 的语言切换器知道有这个命名空间（失败不影响下面 t() 的工作）。
  try {
    if (typeof locale.register === 'function') {
      const zh: Record<string, string> = {}
      for (const key of Object.keys(EN)) zh[key] = key
      locale.register('agnes', { zh, en: EN })
    }
  } catch { /* ignore */ }

  const read = (): LocaleTag => {
    try {
      const snap = typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : undefined
      return tagOf(snap?.active)
    } catch { return active }
  }
  active = read()

  const onChange = (): void => {
    const next = read()
    if (next === active) return
    active = next
    for (const fn of listeners) {
      try { fn() } catch { /* ignore */ }
    }
  }
  let off: any
  try {
    if (typeof locale.subscribe === 'function') {
      off = locale.subscribe(onChange)
    } else if (typeof locale.on === 'function') {
      locale.on('locale/change', onChange)
      off = () => { try { locale.off?.('locale/change', onChange) } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
  return () => { try { if (typeof off === 'function') off() } catch { /* ignore */ } }
}

/**
 * 取当前语言下的文案。key = 中文原文；英文缺翻译时原样返回中文（安全降级）。
 * 占位符：数组按位置 `{0}` `{1}`；对象按名 `{name}`（值缺省时保留占位符）。
 */
export function t(text: string, params?: Record<string, unknown> | unknown[]): string {
  let out = text
  if (active === 'en' && typeof EN[text] === 'string' && EN[text] !== '') out = EN[text]
  if (Array.isArray(params)) {
    out = out.replace(/\{(\d+)\}/g, (m: string, i: string) => {
      const v = params[Number(i)]
      return v === undefined ? m : String(v)
    })
  } else if (params !== null && typeof params === 'object') {
    out = out.replace(/\{(\w+)\}/g, (m: string, k: string) => {
      const v = (params as Record<string, unknown>)[k]
      return v === undefined ? m : String(v)
    })
  }
  return out
}

/** 组件订阅：语言切换时触发重渲染（在组件顶部调用，渲染里用 t() 取文案）。 */
export function useI18n(): void {
  const [, setTick] = useState(0)
  useEffect(() => {
    const fn = (): void => {
      try { setTick((n: number) => n + 1) } catch { /* ignore */ }
    }
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  }, [])
}

/** 非组件场景（如模块级渲染函数）订阅语言切换。 */
export function subscribeI18n(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
