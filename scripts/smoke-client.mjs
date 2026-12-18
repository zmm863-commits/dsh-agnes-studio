/**
 * Headless smoke test for the dsh-agnes-studio client bundle.
 *
 * Reproduces the DSH browser loading contract without a browser:
 *   1. window.__ModuleLoader__.load({ id, factory }) is what the shell calls
 *   2. the factory receives `require`, which must resolve 'react' and
 *      'react-dom/client' from the shell
 *   3. apply(ctx) must place the sidebar entry and open the panel on click
 *
 * A regression here is exactly the "点击没反应" failure: if the entry is never
 * placed, or the click handler never reaches a render, this test fails.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = join(root, 'lib', 'client.js')
const source = readFileSync(clientPath, 'utf8')

// ── minimal DOM ────────────────────────────────────────────────────────
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.parentElement = null
    this.dataset = {}
    this.style = {
      cssText: '',
      cssProps: {},
      setProperty(name, value) { this.cssProps[name] = value },
      getPropertyValue(name) { return this.cssProps[name] ?? '' },
    }
    this.attributes = {}
    this.listeners = {}
    this.textContent = ''
    this.innerHTML = ''
    this.isConnected = true
  }
  set className(v) { this._class = v }
  get className() { return this._class ?? '' }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child }
  append(...nodes) { for (const n of nodes) this.appendChild(n) }
  insertBefore(node, ref) {
    node.parentElement = this
    const i = ref === undefined || ref === null ? this.children.length : this.children.indexOf(ref)
    this.children.splice(i < 0 ? this.children.length : i, 0, node)
    return node
  }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); child.parentElement = null }
  remove() { this.parentElement?.removeChild(this); this.isConnected = false }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
  removeEventListener(type, fn) { const l = this.listeners[type]; if (l) this.listeners[type] = l.filter(f => f !== fn) }
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners[type] ?? [])]) fn({ type, preventDefault() {}, stopPropagation() {}, ...event })
  }
  setAttribute(k, v) { this.attributes[k] = v }
  getAttribute(k) { return this.attributes[k] ?? null }
  /** Descendant search supporting the two selector shapes the plugin uses. */
  querySelector(selector) {
    return this.#find(el => matchesSelector(el, selector))
  }
  querySelectorAll(selector) { return this.#findAll(el => matchesSelector(el, selector)) }
  #findAll(pred) {
    const out = []
    const walk = el => {
      for (const child of el.children) {
        if (pred(child)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  #find(pred) { return this.#findAll(pred)[0] ?? null }
  closest(selector) {
    let el = this
    while (el !== null && el !== undefined) {
      if (matchesSelector(el, selector)) return el
      el = el.parentElement
    }
    return null
  }
  matches(sel) { return matchesSelector(this, sel) }
  contains(el) { return el === this || this.#findAll(x => x === el).length > 0 }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1100, height: 720 } }
  get firstElementChild() { return this.children[0] ?? null }
}

/** Minimal selector matching: attribute, class-substring, and tag forms. */
function matchesSelector(el, selector) {
  if (typeof selector !== 'string') return false
  for (const part of selector.split(',').map(s => s.trim())) {
    if (part.startsWith('[') && part.endsWith(']')) {
      const body = part.slice(1, -1)
      const eq = body.indexOf('=')
      if (eq < 0) {
        if (Object.prototype.hasOwnProperty.call(el.dataset, camel(body)) || el.attributes?.[body] !== undefined) return true
        continue
      }
      const attr = body.slice(0, eq)
      const raw = body.slice(eq + 1).replace(/^["']|["']$/g, '')
      if (attr.startsWith('data-')) {
        if (el.dataset[camel(attr)] === raw) return true
      } else if (attr === 'class') {
        if (raw.startsWith('*')) { if ((el.className ?? '').includes(raw.slice(1))) return true }
        else if ((el.className ?? '').split(/\s+/).includes(raw)) return true
      }
      continue
    }
    if (part.includes('[')) {
      // tag[attr*=value] / tag[attr=value]
      const m = part.match(/^(\w*)\[([\w-]+)([*^$]?)=(.*)\]$/)
      if (m !== null) {
        const [, tag, attr, op, rawValue] = m
        const value = rawValue.replace(/^["']|["']$/g, '')
        if (tag && el.tagName !== tag.toUpperCase()) continue
        const actual = attr.startsWith('data-')
          ? el.dataset[camel(attr)]
          : attr === 'class' ? el.className : el.attributes?.[attr]
        if (typeof actual !== 'string') continue
        if (op === '*') { if (actual.includes(value)) return true }
        else if (actual === value) return true
      }
      continue
    }
    if (part.startsWith('.')) {
      if ((el.className ?? '').split(/\s+/).includes(part.slice(1))) return true
      continue
    }
    if (el.tagName === part.toUpperCase()) return true
  }
  return false
}

/** data-attribute name → dataset camelCase key. */
function camel(attr) {
  return attr.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase())
}

const head = new FakeElement('head')
const body = new FakeElement('body')
const documentElement = new FakeElement('html')

// ── a faithful slice of the shell sidebar ──────────────────────────────
// column > wrapper > root(logoRow owner) > logoRow > newSession button
const sidebarColumn = new FakeElement('div')
sidebarColumn.dataset.pane = 'sidebar'
const sidebarWrapper = new FakeElement('div')
const sidebarRoot = new FakeElement('div')
const logoRow = new FakeElement('div')
logoRow.className = 'logoRow_abc'
const newSessionButton = new FakeElement('button')
newSessionButton.className = 'newSessionBtn_x1'
logoRow.appendChild(newSessionButton)
sidebarRoot.appendChild(logoRow)
sidebarWrapper.appendChild(sidebarRoot)
sidebarColumn.appendChild(sidebarWrapper)
body.appendChild(sidebarColumn)

const containers = {}

const document = {
  head,
  body,
  documentElement,
  createElement: tag => new FakeElement(tag),
  // Delegates to the same matcher the plugin's DOM queries rely on.
  querySelector: sel => body.querySelector(sel) ?? head.querySelector(sel),
  querySelectorAll: sel => body.querySelectorAll(sel),
  addEventListener() {},
  removeEventListener() {},
}

// ── React + ReactDOM stubs (what the shell's require() returns) ─────────
const rendered = []
const React = {
  createElement: (type, props, ...children) => ({ $$type: type, props, children }),
  useState: initial => [initial, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
  useRef: initial => ({ current: initial }),
}
const ReactDOM = {
  createRoot: container => ({
    render(element) { rendered.push({ container, element }) },
    unmount() {},
  }),
}
// Oh Story's client half requires react/jsx-runtime at module scope; its jsx()
// calls only run inside components, which this harness never renders.
const jsxRuntime = { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }

// ── module loader contract ─────────────────────────────────────────────
// The MERGED bundle registers TWO factories in one file: the vendored
// @oh-story/dsh half and the dsh-agnes-studio half. The shell's loader
// collects both, and a factory resolves its sibling through require().
const registrations = []
const window = {
  __ModuleLoader__: { load(spec) { registrations.push(spec) } },
  location: { origin: 'http://127.0.0.1:3080', search: '', href: '' },
  addEventListener() {}, removeEventListener() {},
}

// Oh Story's apply() registers into these; the stub plays the slot runtime:
// it records every registration (spec + occupant component) and invokes the
// inject callbacks exactly like the real slots service does, so the harness can
// later render the panel occupant the way the runtime renders it.
const slotCalls = []
const slotRegistrations = []
const ctx = {
  effect(fn) { fn(); return () => {} },
  get: () => undefined,
  on: () => () => {},
  slots: {
    inject(name, register) { slotCalls.push(['inject', name]); register(); return () => {} },
    register(spec, component) {
      slotCalls.push(['register', spec?.name])
      slotRegistrations.push({ spec, component })
      return () => {}
    },
  },
}

const sandbox = {
  window,
  document,
  globalThis: undefined,
  console,
  setTimeout,
  clearTimeout,
  fetch: async () => ({ ok: true, json: async () => ({}) }),
  MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
  TextEncoder, TextDecoder,
  navigator: { clipboard: { writeText() {} } },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
  URLSearchParams,
}
sandbox.globalThis = sandbox
sandbox.self = sandbox

// ── run ────────────────────────────────────────────────────────────────
const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio client smoke test\n')

const context = createContext(sandbox)
try {
  runInContext(source, context, { filename: 'client.js' })
} catch (error) {
  console.error('  ❌ client.js threw while loading:', error.message)
  process.exit(1)
}
check('client.js loads without throwing', true)

const byId = new Map(registrations.map(spec => [spec.id, spec]))
check('bundle registers exactly one factory', registrations.length === 1, `got ${registrations.length}`)
check('no vendored Oh Story client half is registered', !byId.has('dsh-agnes-studio/oh-story'), [...byId.keys()].join(', '))
check('registers the package own id', byId.has('dsh-agnes-studio'), [...byId.keys()].join(', '))
const loaded = byId.get('dsh-agnes-studio')
if (loaded === undefined) process.exit(1)
check('factory is a function', typeof loaded.factory === 'function')
if (typeof loaded.factory !== 'function') process.exit(1)

// The shell passes ctx into the module's apply through the factory result, and
// hands each factory a require() that resolves the sibling registration.
const requested = []
const factoryRequire = id => {
  requested.push(id)
  if (id === 'react') return React
  if (id === 'react-dom' || id === 'react-dom/client') return ReactDOM
  if (id === 'react/jsx-runtime') return jsxRuntime
  if (id === '@deepseek-ai/dsh-client-store') return { defineStore: spec => spec }
  const sibling = byId.get(id)
  if (sibling !== undefined) {
    if (sibling.exports === undefined) sibling.exports = sibling.factory(factoryRequire)
    return sibling.exports
  }
  throw new Error('Unknown module: ' + id)
}

let exportsObj
try {
  exportsObj = loaded.factory(factoryRequire)
} catch (error) {
  console.error('  ❌ factory threw:', error.message)
  process.exit(1)
}

check('inject declares slots',
  Array.isArray(exportsObj.inject) && exportsObj.inject.includes('slots'))
// sessions / uiConversation 是 **DSH 官方服务**，不是 Oh Story 的私有物。
// 名字必须与宿主实际注册的一致：DSH 0.2.x 是 uiConversation（不是 conversation），
// 写错时 apply() 永不执行，插件表现为「装好了但没入口、点了没反应」。
// 真正要防 Oh Story 残留的是下面那条：不得 require 已撤下的 vendored sibling。
// 只硬依赖 slots；对话通道在运行时按需解析，避免服务名变动把 apply() 挂死。
// 停靠模式要 `ctx.layout`，而它是 ui-layout 通过 provide 暴露的服务：官方插件
// （open-in-app / sidebar / workspace）无一例外都在 inject 里声明了它。
// 只做属性访问拿不到 —— 2026-12-14 真机实测，不声明时停靠模式恒报
// 「layout service unavailable」并回滚浮层，功能等于没做。
check('inject declares the layout service dock mode needs',
  Array.isArray(exportsObj.inject) && exportsObj.inject.includes('layout'),
  (exportsObj.inject ?? []).join(','))
// 回归：PanelSender 是函数，任何 setState(sender) 都会被 React 当 updater 调用，
// 进而 sendIntoSession(undefined) → text.trim() 抛错，整个浮层崩掉（issue #8）。
check('sender state is stored, never invoked as an updater',
  !/setSendTask\(\s*getPanelSender\(\)\s*\)/.test(source)
    && /setSendTask\(\(\) => getPanelSender\(\)\)/.test(source),
  'every setSendTask must wrap the sender in an arrow function')
check('sendIntoSession guards non-string input',
  /typeof text !== [\x27"]string[\x27"]/.test(source))
check('exports apply', typeof exportsObj.apply === 'function')
check('resolved react from the shell', requested.includes('react'))
check('does NOT require the withdrawn vendored sibling',
  !requested.includes('dsh-agnes-studio/oh-story'))
if (typeof exportsObj.apply !== 'function') process.exit(1)

// No sidebar in this harness: apply must still not throw, and the entry is
// created (placement waits for the shell's sidebar to appear).
let applyError = null
try {
  await exportsObj.apply(ctx)
} catch (error) {
  applyError = error
}
check('apply() runs without throwing', applyError === null, applyError?.message)

// The client half no longer vendors Oh Story at all (the 「✦ 创作套件」 tab was
// withdrawn 2026-09-26), so none of its slots or tool views may be registered
// from here. NOTE: this costs the dedicated tool-call views for the oh_story_*
// tools (they fall back to the shell's default rendering) — the tools
// themselves still work, they are provided by the host half.
check('client registers no Oh Story seat slot',
  !slotRegistrations.some(r => r.spec?.name === 'oh-story.panel-seat'))
check('client registers no Oh Story workbench slots',
  !slotRegistrations.some(r => String(r.spec?.name ?? '').includes('oh-story')))
check('client registers no Oh Story tool views',
  // 1.4.0 B1：agnes_generate_image 合法注册了专属图片工具卡；这里只守 Oh Story 不再注册。
  slotRegistrations.filter(r => r.spec?.name === 'tool.call.toolview'
    && String(r.spec?.key ?? '').startsWith('oh_story')).length === 0,
  JSON.stringify(slotRegistrations.map(r => r.spec?.name)))

// ── the click path: entry click must open the slot-rendered panel ──────
// The panel is an occupant of shell.overlay now, so the harness plays the slot
// runtime: it captures the registration and invokes the occupant component the
// way the runtime would (passing renderSlot).
const entries = body.querySelectorAll('[data-dsh-agnes-studio-entry]')
const entry = entries[0] ?? null
if (entry === null) {
  console.log('    · sidebar column found:', body.querySelector('[data-pane="sidebar"]') !== null)
  console.log('    · body child count:', body.children.length)
  const col = body.querySelector('[data-pane="sidebar"]')
  console.log('    · column children:', col?.children.length ?? 'n/a')
  console.log('    · logoRow owner found:', col?.querySelector('[class*="logoRow"]')?.parentElement !== undefined)
}
check('sidebar entry element was created', entry !== null)

if (entry !== null) {
  check('entry has a click listener', (entry.listeners.click ?? []).length > 0)
  check('entry has visible label', entry.innerHTML.includes('泡泡猫的影视工具'))

  // The panel seat: registered into shell.overlay, and the ONLY declarer of the
  // private slot that carries the Oh Story workbench (a child slot can be
  // declared exactly once — this is what makes the in-panel hosting legal).
  const seat = slotRegistrations.find(r => r.spec?.id === 'agnes-studio')
  check('panel seat registered in shell.overlay', seat !== undefined,
    JSON.stringify(slotRegistrations.map(r => r.spec)))
  // The withdrawn 「✦ 创作套件」 tab used to declare a private child slot here.
  // It must stay gone: a stale declaration would re-open the whole slot plumbing.
  check('panel seat declares no retired creative-suite child slot',
    seat?.spec?.children?.['oh-story.panel-seat'] === undefined,
    JSON.stringify(seat?.spec?.children))

  // Closed by default: the occupant renders nothing until the entry is clicked.
  check('panel is hidden before the click', seat.component({ renderSlot: () => null }) === null)
  entry.dispatch('click')
  check('entry click marks the sidebar row active', entry.dataset.active === 'true')

  // Now the occupant renders the panel tree, exactly like the runtime renders it.
  const suiteSlotCalls = []
  const renderSlot = (name, props) => { suiteSlotCalls.push([name, props]); return { $$type: 'slot', name } }
  const tree = seat.component({ renderSlot, SessionProvider: () => null })
  check('occupant renders a panel tree after the click', tree !== null && typeof tree === 'object')
  const treeText = JSON.stringify(tree)
  check('overlay container renders', treeText.includes('data-dsh-agnes-studio-container'))
  check('overlay layer owns the backdrop', treeText.includes('data-dsh-agnes-backdrop'))
  check('overlay frame is not the styled panel node',
    treeText.includes('data-dsh-agnes-studio-frame') && !treeText.includes('data-dsh-agnes-studio"'))

  // The panel is no longer wired to any slot renderer: the 创作套件 tab that
  // consumed `renderSlot` was withdrawn. Assert the prop did not come back.
  const findWithSuiteProp = (node, out = []) => {
    if (node === null || typeof node !== 'object') return out
    if (typeof node.$$type === 'function' && node.props?.creativeSuite !== undefined) out.push(node)
    for (const child of [node.children ?? [], node.props?.children ?? []].flat(2)) findWithSuiteProp(child, out)
    return out
  }
  const withSuiteProp = findWithSuiteProp(tree)
  check('StudioPanel is NOT wired to a creative-suite renderer', withSuiteProp.length === 0,
    String(withSuiteProp.length))
  // 座位现在**会**调 renderSlot —— 但用的是我们自己的会话作用域子槽 agnes.workspace
  // （sendTask 靠它注入，见 index.ts 的两段注册）。要防的是复活 Oh Story 已撤下的槽名。
  const RETIRED_SLOTS = ['oh-story.panel-seat', 'oh-story.workspace']
  check('panel never asks the slot runtime for a retired Oh Story seat',
    suiteSlotCalls.every(([name]) => !RETIRED_SLOTS.includes(name)),
    JSON.stringify(suiteSlotCalls))
  // 回归：`shell.overlay` 是 root 作用域，**绝不能**在这里再声明 session 作用域的子槽。
  // DSH 的槽运行时对此是硬报错（strict session slot … rendered without a scope binding），
  // 表现是面板一点开就整片空白 —— v0.6.0 起就踩过这个坑。
  check('panel seat declares no session-scoped child slot (root parent)',
    !Object.values(seat?.spec?.children ?? {}).some(child => child?.scope === 'session'),
    JSON.stringify(seat?.spec?.children))
  // 发送通道改为向会话作用域的 list 槽挂一个无渲染占用者。
  const bridge = slotRegistrations.find(r => r.spec?.id === 'agnes-studio-session-bridge')
  check('session bridge occupies the conversation actions list slot',
    bridge?.spec?.name === 'conversation.session.header.actions',
    JSON.stringify(bridge?.spec))
  check('panel seat no longer renders a slot child',
    suiteSlotCalls.every(([name]) => name !== 'agnes.workspace'),
    JSON.stringify(suiteSlotCalls))

  // Source-level regressions. The React stub never invokes the component, so
  // naming/tree assertions read the shipped bundle itself.
  check('panel title uses the product name (泡泡猫的影视工具)', source.includes('泡泡猫的影视工具'))
  check('no legacy "Agnes 创意工作站" UI title left in the client',
    !source.includes('Agnes 创意工作站'))
  check('first-use key guide ships with the panel',
    source.includes('platform.agnes-ai.cn') && source.includes('AGNES_API_KEY'))
  // issue #3：凭据 ref 名不允许连字符，带连字符的名字既存不进凭据文件，
  // 写进去还会让整份 .credentials.yaml 解析抛错。禁止引导文案再给出这种名字。
  check('key guide never asks for a kebab-case credential ref',
    !/code', null, '[a-z]+-api-key'/.test(source))
  // The seat owns the ONLY scrim now (the whole overlay lives in the slot tree),
  // so what must not come back is a second, imperatively created backdrop.
  check('no imperative scrim left behind (the seat owns the only backdrop)',
    !/dataset\.dshAgnesBackdrop\s*=/.test(source))
  const backdropNodes = (treeText.match(/data-dsh-agnes-backdrop/g) ?? []).length
  check('exactly one backdrop element in the panel tree', backdropNodes === 1, String(backdropNodes))
  // 创作套件相关的东西必须彻底消失（功能已撤，2026-09-26）。
  check('creative suite tab is gone from the rail', !source.includes('创作套件'))
  check('no workbench layout anchor is shipped', !source.includes('[data-agnes-suite]'))
  check('no session anchor for a portalled workbench', !source.includes('data-agnes-suite-session'))
  check('no Oh Story workbench slot names in the client',
    !source.includes('oh-story.panel-seat') && !source.includes('oh-story.panel-workspace'))

  // 短剧步骤条：completed 必须映射到「全部完成」。
  // 原来的实现直接返回 STEPS.findIndex(...)，而未列出的状态会得到 -1 —— completed
  // 恰好没列在 STEPS 里，于是 isActive(idx === -1) 与 isDone(idx < -1) 双双恒假：
  // 任务跑完时步骤条全灭，而且 stepIdx >= 1/2/3 那几处还会把剧本、镜头、素材一起藏掉。
  check('drama step index maps the completed boundary to "all done"',
    /getStepIndex[\s\S]{0,500}?task\.status === "completed"[\s\S]{0,120}?return STEPS\.length/.test(source))

  // The sidebar entry renders in the DSH sidebar, OUTSIDE the panel root, so
  // our panel-scoped --ag-* tokens are undefined there and would fall back to a
  // dark value on a dark surface (invisible text). It must use host tokens.
  const cssNoComments = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const entryBlocks = cssNoComments.match(/\.agnes-entry[^{]*\{[^}]*\}/g) ?? []
  check('sidebar entry CSS is present', entryBlocks.length >= 3, String(entryBlocks.length))
  check('sidebar entry uses host theme tokens, not panel-scoped --ag-*',
    entryBlocks.length > 0 && !entryBlocks.some(b => /--ag-/.test(b)),
    entryBlocks.filter(b => /--ag-/.test(b)).join(' ').slice(0, 160))
}

// ── v1.1.7 生成阅历层（社区对标后的回归门禁）──────────────────────────
// 1) 假进度必须绝迹：不允许再出现「定时器每拍把百分比 +N」的实现。
//    图片接口没有进度回调，编出来的百分比会在几秒内冲到上限再卡住，看起来像死机。
check('no fake percentage timer left in the client', !/Math\.min\(p \+ \d+, \d+\)/.test(source))

// 2) 历史必须带参数快照 —— 「回填参数」的整套动作都建立在它上面。
check('history items carry a parameter snapshot',
  source.includes('durationMs') && /ratio: imageRatio/.test(source) && /seed: usedSeed/.test(source))

// 3) 历史动作菜单（社区做法：Reuse from image）
check('history action bar ships (回填参数 / 复用种子 / 收藏)',
  source.includes('回填参数') && source.includes('复用种子'))

// 4) 批量出图网格与种子控件
check('batch grid and seed controls shipped',
  source.includes('agnes-batch-thumb') && source.includes('agnes-seed-mode'))

// 5) 没有真实进度时用不确定进度条，而不是编数字
check('indeterminate progress bar shipped', source.includes('agnes-progress-indeterminate'))

// 6) A/B 对比滑杆
check('A/B compare slider shipped', source.includes('agnes-compare-range'))

// 7) 提示词历史（流水 + 收藏）
check('prompt history chips shipped', source.includes('agnes-prompt-chip'))

// 8) 「复制诊断」必须带构建期注入的版本号 —— 反馈时第一个要问的就是「哪一版」
check('diagnostics carry the injected plugin version', /插件：dsh-agnes-studio v/.test(source))

// 9) Ctrl/Cmd+Enter 开跑：必须在 capture 阶段注册，否则面板里的输入框会先吞掉按键
check('Ctrl/Cmd+Enter shortcut wired in capture phase',
  /addEventListener\("keydown", [A-Za-z_$][\w$]*, true\)/.test(source))

// 14) A/B 对比必须用 clip-path 叠放：外层定宽 + overflow:hidden 会让裁剪层里的图
//     按裁剪宽度缩放，两张图变成并排（2026-12-14 真机截图时发现）。
check('A/B compare stacks via clip-path, not a width-limited clip box',
  /clipPath: `inset\(0 /.test(source) && !source.includes('agnes-compare-clip'))

// 13) 批量缩略图的 key 不能是 url：固定种子 + 同提示词会产生相同 URL，
//     同 key 会让 React 只渲染一张（真机实测 2 张只显示 1 张）。
check('batch thumbnails key by index, not by url',
  /key: `\${i}:\${item.url}`/.test(source))

// 12) 历史条与预览动作只属于生图/生视频页。切到短剧等工作台时若仍挂着，
//     会让人以为那些图是当前页面生成的（2026-12-14 真机截图时发现）。
check('history and preview actions are gated to image/video tabs',
  /isMedia && history\.length > 0/.test(source) && /isMedia && \(result \|\| loading \|\| project/.test(source))

// 11) 种子必须按厂商限制范围：Agnes 实测只收 -1~999，用通用 32 位上限会直接 400。
//     这条断言来自 2026-12-14 真机跑批量出图时厂商返回的错误原文。
check(`seed range is vendor-scoped (Agnes -1..999)`,
  source.includes(`Agnes 只接受 -1 ~ 999`) && /seedRangeFor/.test(source))

// 10) 粘贴截图直接进参考图
check('clipboard image paste wired',
  /addEventListener\("paste"/.test(source) && source.includes('clipboardData'))

// 裸标识符会让点击批量小样时抛 ReferenceError（setResult({ type: image }) 曾在基线里
// 存在很久，因为 tsc 把 TS2552 归为“历史噪音”而没人点过那条路径）。
check('no bare identifier used where a string literal is required',
  !/type:\s*image[,}]/.test(source) && !/type:\s*video[,}]/.test(source))

// ── 1.1.9 · A 组客户端侧 ────────────────────────────────────────────
// T1 落盘：调 save 接口拿 rel/mediaUrl，展示优先本地副本、失败静默回落厂商 URL
check('history archives to host and prefers local copy',
  source.includes('attachHistoryMedia') && source.includes('agent/save'))
// T2 参数指纹去重：同参数重跑合并而非新增（按 URL 去重挡不住厂商换 URL）
check('parameter fingerprint dedupes repeated runs',
  source.includes('fpFor') && source.includes('runs'))
// T3 历史搜索与筛选：80 条已无从查找
check('history search and filters shipped',
  source.includes('historyQuery') && source.includes('agnes-history'))

console.log('')
// ── 1.1.8 · 客户端体验（C 包）──────────────────────────────────────
// 队列：任务元数据落盘，且**绝不存 base64**（dataURL 会瞬间撑爆配额）
// 落盘前必须剔除 dataURL：实现里**必然**出现 data: 字面量（那正是用来识别的），
// 所以断言「剔除函数存在」而不是「没有 data:」。
check('job queue strips local dataURLs before persisting',
  source.includes('agnes-studio-jobs') && source.includes('stripLocalImages'))
// 刷新后 running 必须标 interrupted，不能假装还在跑、更不能自动续跑（那会背着用户花钱）
check('refresh marks running jobs interrupted, never auto-resumes',
  source.includes('interrupted') && source.includes('queued'))
// 预设 + 提交前校验（keyframe 没首帧必须拦在点提交之前）
check('presets ship with pre-submit keyframe validation',
  source.includes('agnes-studio-presets') && (source.includes('blockReason') || source.includes('首帧')))
// 页签懒挂载 + 页级错误边界（一个页崩不能让整个面板白屏）
check('per-page error boundary and lazy mounting shipped',
  source.includes('PageBoundary') || source.includes('getDerivedStateFromError'))
// 画布选中即给下一步动作
check('canvas selection offers next actions', source.includes('agnes-canvas-actions') || source.includes('作为参考图新建生图'))
// 运镜 chips 与续接
check('camera-move chips and video handoff shipped',
  source.includes('推近') && source.includes('续接'))

// ── 1.1.8 · 壳与入口（D 包）────────────────────────────────────────
// 停靠模式开关与停靠态标记（默认浮层，所以这些是「额外能力」的证据）
check('dock mode is opt-in and marked on the panel',
  source.includes('agnes-panel-mount') && source.includes('data-ag-dock'))
// 停靠态注册官方 main + sidebar.panellist；浮层态一个都不多注册
check('official main and sidebar.panellist slots are registered',
  source.includes('PANELLIST_SLOT') && source.includes('MAIN_SLOT'))
// 与兄弟面板的互斥改走官方 activePanelId，同时保留跨插件事件作为降级通道
check('panel mutual exclusion uses the official layout signal',
  source.includes('activePanelId') && source.includes('dsh-panel-activate'))

// ── 1.2.2 · 浮层「点了回不去」三处自愈 ────────────────────────────────
// ① 入口点击先让出别的 main 面板的选区 —— 不让的话浮层刚打开就被下面那条
//    互斥规则拍掉，用户看到的就是「点了浮层没反应」。
//    断言只能盯代码特征：打包会把 PANEL_KEY 内联成 "agnes-studio"、并剥掉注释。
check('entry click yields a foreign main-panel selection first',
  source.includes('const active = readActivePanelId()') && source.includes('selectPanelSafely(null)'))
// ② 互斥只认选中态「变化」，不认「打开时就带着别人的选区」。
check('mutual exclusion reacts to a change, not to a stale selection',
  source.includes('prevActiveRef') && source.includes('prev === activePanelId'))
// ③ 停靠页没落地（关掉停靠页后 mode 仍停在 dock）时自动回浮层，
//    否则几何 effect 会把容器永久 display:none。
check('a dead dock page falls back to the overlay instead of hiding',
  source.includes('dockActiveRef') && source.includes('setMountMode("overlay")'))

// ── 1.1.8 · 更新徽标（B 包客户端半）────────────────────────────────
check('update badge ships in titlebar and settings',
  source.includes('agnes-upd-chip') && source.includes('registerUpdateBadgeSlot'))

// ── 1.2.0 · B 组客户端侧 ────────────────────────────────────────────
// T1 产物总览页：新页签 + 网格 + 来源筛选（mediaRoots 扫 12 个目录终于有页面消费）
check('media library page ships',
  source.includes('media-library') && source.includes('agnes-lib-'))
// T2 同批归组：组头 ×N 角标 + 展开，单张与存量条目保持平铺
check('batch grouping renders group header with count',
  source.includes('expandedBatch') && source.includes('agnes-batch-badge'))
// T3 画布：A→B→A 成环必须被挡（原先只挡自连与重复边）
check('canvas rejects cyclic links',
  source.includes('wouldCreateCycle'))
// T3 撤销/重做：快照栈 + 30 步上限，且不落盘
check('canvas undo stack ships',
  source.includes('undoPast') && source.includes('undoFuture'))


// 产物库只有 image 才走 <img>：video 与 other（task.json/字幕/文案）塞进 <img> 会必然
// onError 被 markBroken 藏掉 —— 2026-12-15 真机实测 61 项里 16 个 other 全不可见。
check('media library only renders images through img tags',
  source.includes('agnes-lib-file-mark') && source.includes('agnes-lib-video-mark')
    && /kind === ["']other["']/.test(source))

if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}

console.log('All checks passed.')
