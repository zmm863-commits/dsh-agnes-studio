/**
 * 1.4.0 · P5 冒烟：DSH 官方能力接入（客户端 B1–B6 / B8–B10 + 侧栏更新圆点）。
 *
 * 两部分：
 *  1. 在 Node vm 里按 DSH 的 client module loader 契约装载 lib/client.js，用一套
 *     假的官方服务（sessionPanelActivities / contextMenus / commandUi / shortcuts /
 *     uiWorkspace / fileDrag / sidebarRight / sidebarRightTabs / theme）调用 apply(ctx)：
 *     断言每项都注册成功、不抛错，并把注册到的组件 / 命令 / 活动 / 菜单 / 快捷键
 *     实际跑一遍（任务卡渲染、右侧栏正文渲染、右键动作、/studio 选项、快捷键 resolve）。
 *     另外验证可选服务缺失时 apply() 仍然不抛错。
 *  2. 若当前 Node 支持 TypeScript 类型剥离（Node 22.18+/24），直接导入纯 TS 模块
 *     做单元级验证：导航总线、主题 store、无会话发送、17 页命令、快捷键默认值
 *     （含 Web/Linux 允许组合）、右键菜单 blob→dataURL、活动映射与停止等待。
 *     不支持时这一部分显式 SKIP，不影响第一部分与二进制断言。
 *
 * 无第三方依赖。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const clientPath = join(root, 'lib', 'client.js')
const source = readFileSync(clientPath, 'utf8')
const srcRead = (name) => readFileSync(join(root, 'src', 'client', name), 'utf8')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}
const skip = (label, detail) => { console.log(`  ⚠️  SKIP ${label}${detail ? ' — ' + detail : ''}`) }

console.log('dsh-agnes-studio 1.4.0 P5 (DSH official client APIs) smoke test\n')

// ═══════════════════════════════════════════════════════════════════════
// A. bundle 字符串断言（关键槽名 / 命令 / 快捷键 / 活动 / 主题订阅）
// ═══════════════════════════════════════════════════════════════════════
console.log('A. bundle assertions')

check('bundle ships the agnes_generate_image tool view in tool.call.toolview',
  source.includes('tool.call.toolview') && source.includes('agnes_generate_image'))
check('bundle registers sessionPanelActivities with the 影视生成 activity',
  source.includes('sessionPanelActivities') && source.includes('影视生成') && /order:\s*350/.test(source))
check('bundle registers the image context menu',
  source.includes('agnes-studio.image') && source.includes('图生图') && source.includes('作为视频首帧'))
check('bundle registers the /studio command as popupSelect',
  source.includes('popupSelect') && source.includes('buildStudioPageOptions') && source.includes('novel-split'))
check('bundle registers the studio.toggle shortcut defaults',
  source.includes('studio.toggle') && source.includes('agnes studio') && source.includes('KeyJ'))
check('bundle injects uiWorkspace / fileDrag / theme / sidebarRight / contextMenus / commandUi / shortcuts',
  ['uiWorkspace', 'fileDrag', 'theme/change', 'sidebarRightTabs', 'contextMenus', 'commandUi', 'shortcuts']
    .every(token => source.includes(token)))
check('bundle declares the media right-sidebar tab type and body',
  source.includes('@dsh-agnes-studio/media') && source.includes('agnes-media')
    && source.includes('sidebar.right.pane.tab') && source.includes('keepMounted') && source.includes('影视产物'))
check('bundle wires the sidebar update dot to update-store',
  source.includes('agnesUpdateDot') && source.includes('subscribeUpdateInfo') && source.includes('refreshUpdateInfo'))
check('bundle resolves DraggableImage lazily from the official primitives client',
  source.includes('DraggableImage') && source.includes('@deepseek-ai/dsh-client-ui-primitives/client'))
check('B6/B9 integration points stay in their modules (tree-shaken until panel/media-library import them)',
  srcRead('workspace-sender.ts').includes("whenDraftExists: 'append'")
    && srcRead('workspace-sender.ts').includes('startSession(undefined, { prompt: text')
    && srcRead('sidebar-tab.tsx').includes('openContent(MEDIA_TAB_KIND')
    && srcRead('sidebar-tab.tsx').includes('{ key: url }'))

// ═══════════════════════════════════════════════════════════════════════
// B. 假 ctx 调 apply + 假官方服务验证注册与行为
// ═══════════════════════════════════════════════════════════════════════
console.log('\nB. apply() with fake official services')

// ── minimal DOM ────────────────────────────────────────────────────────
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase()
    this.children = []
    this.parentElement = null
    this.dataset = {}
    this.style = {}
    this.attributes = {}
    this.listeners = {}
    this.textContent = ''
    this.innerHTML = ''
    this.isConnected = true
    this.hidden = false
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
  setAttribute(k, v) { this.attributes[k] = String(v) }
  getAttribute(k) { return this.attributes[k] ?? null }
  querySelector() { return null }
  querySelectorAll() { return [] }
  closest() { return null }
  contains(el) { return el === this || this.#descendants().includes(el) }
  #descendants() { const out = []; const walk = (n) => { for (const c of n.children) { out.push(c); walk(c) } }; walk(this); return out }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1100, height: 720 } }
  get firstElementChild() { return this.children[0] ?? null }
  setProperty(name, value) { this.style[name] = value }
  getPropertyValue(name) { return this.style[name] ?? '' }
}
const head = new FakeElement('head')
const body = new FakeElement('body')
const document = {
  head,
  body,
  documentElement: new FakeElement('html'),
  baseURI: 'http://127.0.0.1:3080/',
  createElement: (tag) => new FakeElement(tag),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
}

// ── fake React (enough to render our createElement trees) ───────────────
const React = {
  createElement(type, props, ...children) {
    const flat = []
    const push = (c) => {
      if (Array.isArray(c)) { for (const x of c) push(x); return }
      if (c === undefined || c === null || c === false || c === true) return
      flat.push(c)
    }
    for (const c of children) push(c)
    return { $$type: type, props: props ?? {}, children: flat }
  },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
  useLayoutEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(initial) { return { current: initial } },
  createContext: () => ({ Provider: 'Provider', Consumer: 'Consumer' }),
  Component: class {},
}
const ReactDOM = { createRoot: () => ({ render() {}, unmount() {} }) }
const jsxRuntime = { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }

// ── fake official modules & services ─────────────────────────────────────
function FakeDraggableImage() { return null }
const primitivesModule = { DraggableImage: FakeDraggableImage }
const fakeFileDragActions = {
  prepare: async () => ({ start: () => true, release() {} }),
  reportFailure() {},
}

let themeGetCalls = 0
const services = {
  sessionPanelActivities: { register(activity) { captured.activities.push(activity); return () => {} } },
  contextMenus: { register(contribution) { captured.contextMenus.push(contribution); return () => {} } },
  commandUi: { register(contribution) { captured.commands.push(contribution); return () => {} } },
  shortcuts: { register(command) { captured.shortcuts.push(command); return () => {} } },
  uiWorkspace: { startSession(...args) { captured.workspaceCalls.push(args) } },
  fileDrag: { actions: fakeFileDragActions, read() { return undefined } },
  sidebarRight: { openContent(...args) { captured.openContent.push(args) } },
  sidebarRightTabs: { register(definition) { captured.tabs.push(definition); return () => {} } },
  theme: { getTheme() { themeGetCalls += 1; return { active: { colorScheme: 'light' } } } },
}

const captured = {
  slots: [],
  slotInjects: [],
  activities: [],
  contextMenus: [],
  commands: [],
  shortcuts: [],
  tabs: [],
  openContent: [],
  workspaceCalls: [],
  events: [],
  effects: [],
  injectCallbackErrors: [],
  effectErrors: [],
}
const injectCalls = []
let capturedCtx = null

function makeScope(ctx, deps) {
  const scope = {
    effect(fn, label) {
      const dispose = fn()
      captured.effects.push({ label, dispose })
      return () => { if (typeof dispose === 'function') dispose() }
    },
    on(event, fn) { captured.events.push({ event, fn }); return () => {} },
    get(name) { return services[name] },
    slots: ctx.slots,
  }
  for (const name of deps) {
    if (services[name] !== undefined) scope[name] = services[name]
  }
  return scope
}

const ctx = {
  effect(fn, label) {
    try {
      const dispose = fn()
      captured.effects.push({ label, dispose })
    } catch (error) {
      captured.effectErrors.push(error)
    }
    return () => {}
  },
  get(name) { return services[name] },
  on(event, fn) { captured.events.push({ event, fn }); return () => {} },
  inject(deps, callback) {
    injectCalls.push(deps)
    const scope = makeScope(ctx, deps)
    try {
      callback(scope)
    } catch (error) {
      captured.injectCallbackErrors.push(error)
    }
    return { then: undefined }
  },
  slots: {
    inject(name, register) {
      captured.slotInjects.push(name)
      try { register() } catch (error) { captured.effectErrors.push(error) }
      return () => {}
    },
    register(spec, component) {
      captured.slots.push({ spec, component })
      return () => {}
    },
  },
}
capturedCtx = ctx

// ── execute the bundle factory ───────────────────────────────────────────
const loaderRegistrations = []
const sandbox = {
  window: {
    __ModuleLoader__: { load(spec) { loaderRegistrations.push(spec) } },
    location: { origin: 'http://127.0.0.1:3080', search: '', href: 'http://127.0.0.1:3080/' },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  },
  document,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  fetch: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }),
  MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
  TextEncoder,
  TextDecoder,
  URL,
  URLSearchParams,
  navigator: { clipboard: { writeText: async () => {} } },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
  Blob: globalThis.Blob,
  FileReader: globalThis.FileReader,
  AbortController: globalThis.AbortController,
  btoa: globalThis.btoa,
  atob: globalThis.atob,
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
  cancelAnimationFrame: (id) => clearTimeout(id),
}
sandbox.globalThis = sandbox
sandbox.self = sandbox

const requested = []
const factoryRequire = (id) => {
  requested.push(id)
  if (id === 'react') return React
  if (id === 'react-dom' || id === 'react-dom/client') return ReactDOM
  if (id === 'react/jsx-runtime') return jsxRuntime
  if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: (value) => ({ getSnapshot: () => value, set() {}, subscribe: () => () => {} }) }
  if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return primitivesModule
  if (id === '@deepseek-ai/dsh-client-ui-file-drag/client') return {}
  throw new Error('Unknown module: ' + id)
}

let bundleExports = null
try {
  runInContext(source, createContext(sandbox), { filename: 'client.js' })
  const loaded = loaderRegistrations.find(spec => spec.id === 'dsh-agnes-studio')
  if (loaded === undefined) throw new Error('bundle did not register dsh-agnes-studio')
  bundleExports = loaded.factory(factoryRequire)
  check('bundle loads and exposes apply/inject', typeof bundleExports.apply === 'function' && Array.isArray(bundleExports.inject))
  check('top-level inject remains exactly [slots, layout]',
    bundleExports.inject.length === 2 && bundleExports.inject[0] === 'slots' && bundleExports.inject[1] === 'layout',
    JSON.stringify(bundleExports.inject))
} catch (error) {
  console.error('  ❌ bundle failed to load:', error?.stack ?? error)
  process.exit(1)
}

let applyError = null
try {
  bundleExports.apply(ctx)
} catch (error) {
  applyError = error
}
check('apply() runs without throwing when official services are present', applyError === null, applyError?.message)
check('no scope callback / slot registration threw', captured.injectCallbackErrors.length === 0 && captured.effectErrors.length === 0,
  [...captured.injectCallbackErrors, ...captured.effectErrors].map(e => e?.message ?? String(e)).join('; '))
check('expected optional services were injected', ['theme', 'sessionPanelActivities', 'contextMenus', 'commandUi', 'shortcuts', 'uiWorkspace', 'fileDrag', 'sidebarRight', 'sidebarRightTabs']
  .every(name => injectCalls.some(deps => deps.includes(name))),
  JSON.stringify(injectCalls))
check('theme service was read and theme/change subscribed',
  themeGetCalls >= 1 && captured.events.some(event => event.event === 'theme/change'))

// ── B1 tool view ─────────────────────────────────────────────────────────
const toolSpec = captured.slots.find(entry => entry.spec?.name === 'tool.call.toolview' && entry.spec?.key === 'agnes_generate_image')
check('B1 tool.call.toolview registered for agnes_generate_image', toolSpec !== undefined && typeof toolSpec.component === 'function')
check('B1 tool view declares no tool.call.images child slot', toolSpec?.spec?.children === undefined,
  JSON.stringify(toolSpec?.spec?.children))
check('B1 slot inject was requested for tool.call.toolview', captured.slotInjects.includes('tool.call.toolview'))

const makeArgs = (obj) => ({
  text(key) { const v = obj[key]; return typeof v === 'string' ? v : undefined },
  value(key) { const v = obj[key]; return typeof v === 'string' ? undefined : v },
  has(key) { return key in obj },
  complete(key) { return key in obj },
  keys() { return Object.keys(obj) },
})
const walkTree = (node, visit) => {
  if (node === null || node === undefined) return
  if (typeof node !== 'object') return
  if (Array.isArray(node)) { for (const child of node) walkTree(child, visit); return }
  visit(node)
  for (const child of node.children ?? []) walkTree(child, visit)
}
const findAllTree = (node, predicate, out = []) => {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findAllTree(child, predicate, out); return out }
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) findAllTree(child, predicate, out)
  return out
}
const treeText = (node) => {
  const parts = []
  walkTree(node, (el) => {
    if (el.props && typeof el.props === 'object') {
      for (const key of ['title', 'alt']) if (typeof el.props[key] === 'string') parts.push(el.props[key])
    }
    for (const child of el.children ?? []) if (typeof child === 'string' || typeof child === 'number') parts.push(String(child))
  })
  return parts.join(' ')
}

if (typeof toolSpec?.component === 'function') {
  const attachment = { attachmentId: 'att-1', mediaType: 'image/png', bytes: 1234, width: 64, height: 64, name: 'cat.png' }
  const loadedUrl = 'blob:http://127.0.0.1:3080/attachment/att-1'
  const loadImage = async () => loadedUrl
  loadImage.peek = () => loadedUrl

  const preparingTree = toolSpec.component({
    phase: 'preparing',
    block: { phase: 'preparing', args: makeArgs({ prompt: '一只橘猫' }), content: [], subCalls: [] },
  })
  check('B1 preparing phase renders parameter summary (never null)',
    preparingTree !== null && preparingTree.props?.['data-agnes-toolview'] === 'image'
      && treeText(preparingTree).includes('一只橘猫') && treeText(preparingTree).includes('生成中'))

  const resultTree = toolSpec.component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      args: makeArgs({ prompt: '一只橘猫在窗台', model: 'agnes-image-2.5-flash', ratio: '1:1', size: '1024x1024', seed: 42 }),
      content: [{ type: 'text', text: '状态：ok' }, { type: 'image', attachment }],
      isError: false,
    },
    loadImage,
  })
  const imgNode = findAllTree(resultTree, el => el.$$type === 'img')[0]
  const resultText = treeText(resultTree)
  check('B1 result phase resolves image block through loadImage into <img>',
    imgNode !== undefined && imgNode.props?.src === loadedUrl && resultText.includes('一只橘猫在窗台'),
    JSON.stringify({ src: imgNode?.props?.src, hasPrompt: resultText.includes('一只橘猫在窗台') }))
  check('B1 result summary shows model/ratio/size',
    resultText.includes('agnes-image-2.5-flash') && resultText.includes('1:1') && resultText.includes('1024x1024'))
  const openBtn = findAllTree(resultTree, el => el.props?.['data-agnes-toolview-action'] === 'open-studio')[0]
  const downloadBtn = findAllTree(resultTree, el => el.props?.['data-agnes-toolview-action'] === 'download')[0]
  check('B1 renders 在影视工具中打开 and 下载 buttons',
    openBtn !== undefined && downloadBtn !== undefined
      && treeText(resultTree).includes('在影视工具中打开') && treeText(resultTree).includes('下载'))
  let clickError = null
  try { openBtn?.props?.onClick?.() } catch (error) { clickError = error }
  check('B1 open-studio button click does not throw', clickError === null, clickError?.message)

  const errorTree = toolSpec.component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      args: makeArgs({ prompt: '失败用例' }),
      content: [{ type: 'text', text: '缺少 AGNES_API_KEY' }],
      isError: true,
      error: { code: 'NO_KEY', reason: '缺少 AGNES_API_KEY' },
    },
    loadImage,
  })
  check('B1 failed result falls back to readable error + summary (never null)',
    errorTree !== null && treeText(errorTree).includes('生成失败') && treeText(errorTree).includes('缺少 AGNES_API_KEY')
      && treeText(errorTree).includes('失败用例'))

  const noImageTree = toolSpec.component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      args: makeArgs({ prompt: '无图块用例', model: 'agnes-image-2.5-flash' }),
      content: [{ type: 'text', text: '状态：ok' }],
      isError: false,
    },
    loadImage,
  })
  check('B1 result without image block still renders parameter summary',
    noImageTree !== null && treeText(noImageTree).includes('未返回图片块') && treeText(noImageTree).includes('无图块用例'))
}

// ── B2 sessionPanelActivities ────────────────────────────────────────────
const activity = captured.activities[0]
check('B2 registers activity id agnes-studio order 350',
  activity?.id === 'agnes-studio' && activity?.order === 350 && typeof activity?.title === 'function' && typeof activity?.observe === 'function')
check('B2 activity title is non-empty', typeof activity?.title?.() === 'string' && activity.title().length > 0, activity?.title?.())
if (typeof activity?.observe === 'function') {
  const store = activity.observe('session-1')
  const snapA = store.getSnapshot()
  const snapB = store.getSnapshot()
  check('B2 observe() store snapshot is an array and reference-stable',
    Array.isArray(snapA) && snapA === snapB)
  check('B2 observe() store subscribes', typeof store.subscribe === 'function' && typeof store.subscribe(() => {}) === 'function')
}

// ── B3 context menu ──────────────────────────────────────────────────────
const cm = captured.contextMenus.find(contribution => contribution.id === 'agnes-studio.image')
check('B3 registers contextMenus contribution for image target',
  cm !== undefined && cm.target === 'image' && cm.order === 300 && typeof cm.resolve === 'function')
if (cm !== undefined) {
  const actions = cm.resolve({ url: 'data:image/png;base64,AAAA', name: 'a.png' })
  check('B3 resolve returns 图生图 and 作为视频首帧 actions with failureLabel',
    Array.isArray(actions) && actions.length === 2
      && actions.some(action => action.label === '图生图' && typeof action.failureLabel === 'string' && action.failureLabel !== '')
      && actions.some(action => action.label === '作为视频首帧' && typeof action.failureLabel === 'string' && action.failureLabel !== ''),
    JSON.stringify(actions?.map?.(a => a.label)))
  let runError = null
  try {
    await actions[0].run()
    await actions[1].run()
  } catch (error) { runError = error }
  check('B3 action runs accept a data URL without throwing', runError === null, runError?.message)
  const emptyActions = cm.resolve({})
  check('B3 actions are disabled when the target has no url', emptyActions.every(action => action.disabled === true))
}

// ── B4 /studio command ───────────────────────────────────────────────────
const command = captured.commands.find(contribution => contribution.name === 'studio')
check('B4 registers /studio popupSelect command',
  command !== undefined && command.ui?.kind === 'popupSelect' && typeof command.ui?.options === 'function'
    && typeof command.ui?.onSelect === 'function' && typeof command.available === 'function')
if (command !== undefined) {
  const expectedIds = ['image', 'video', 'ohstory', 'storyboard', 'bgvideo', 'mv', 'novel-split', 'toolbox', 'videoparse', 'wechat', 'canvas', 'anchor', 'cover', 'expert', 'vpt', 'library', 'settings']
  const options = await command.ui.options()
  const ids = options.map(option => option.id)
  check('B4 options list all 17 pages', options.length === 17 && new Set(ids).size === 17 && expectedIds.every(id => ids.includes(id)),
    JSON.stringify(ids))
  check('B4 each option carries localized label/detail/group',
    options.every(option => typeof option.label === 'string' && option.label !== ''
      && typeof option.detail === 'string' && option.detail !== ''
      && typeof option.group?.name === 'string' && typeof option.group?.label === 'string'))
  check('B4 available() is true and labels resolve', command.available({}) === true
    && typeof command.label?.() === 'string' && command.label().length > 0
    && typeof command.description?.() === 'string' && command.description().length > 0)
  let selectError = null
  try { command.ui.onSelect({ id: 'image' }) } catch (error) { selectError = error }
  check('B4 onSelect opens the page without throwing', selectError === null, selectError?.message)
}

// ── B5 shortcuts ─────────────────────────────────────────────────────────
const shortcut = captured.shortcuts.find(candidate => candidate.id === 'studio.toggle')
check('B5 registers studio.toggle shortcut',
  shortcut !== undefined && Array.isArray(shortcut.aliases) && shortcut.aliases.includes('agnes studio')
    && typeof shortcut.label === 'function' && typeof shortcut.resolve === 'function')
if (shortcut !== undefined) {
  const profiles = ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows', 'web:linux']
  check('B5 declares all 6 device profiles',
    profiles.every(profile => shortcut.defaults?.[profile] !== undefined
      && typeof shortcut.defaults[profile].code === 'string'
      && Array.isArray(shortcut.defaults[profile].modifiers)))
  check('B5 regions cover page/editable/terminal and modals is empty',
    ['page', 'editable', 'terminal'].every(region => shortcut.regions.includes(region))
      && Array.isArray(shortcut.modals) && shortcut.modals.length === 0)
  const resolution = shortcut.resolve({ region: 'page', modal: null, target: null })
  check('B5 resolve returns handled with a run callback', resolution?.status === 'handled' && typeof resolution?.run === 'function')
  let hotkeyError = null
  try { resolution?.run?.() } catch (error) { hotkeyError = error }
  check('B5 shortcut run toggles the panel without throwing', hotkeyError === null, hotkeyError?.message)
}

// ── B6 uiWorkspace injection ─────────────────────────────────────────────
check('B6 uiWorkspace service is injected and untouched until needed', captured.workspaceCalls.length === 0)

// ── B8 fileDrag + DraggableImage through MediaTabBody ────────────────────
const mediaBody = captured.slots.find(entry => entry.spec?.name === 'sidebar.right.pane.tab' && entry.spec?.key === '@dsh-agnes-studio/media')
check('B9 registers sidebar.right.pane.tab body keyed by @dsh-agnes-studio/media',
  mediaBody !== undefined && typeof mediaBody.component === 'function'
    && captured.slotInjects.includes('sidebar.right.pane.tab'))
check('B9 registers the agnes-media tab type with keepMounted + title',
  captured.tabs.some(def => def.id === '@dsh-agnes-studio/media' && def.kind === 'agnes-media'
    && def.keepMounted === true && typeof def.title === 'function' && typeof def.title() === 'string' && def.title() !== ''))

if (typeof mediaBody?.component === 'function') {
  const imageTree = mediaBody.component({
    useTabInfo: () => ({ tab: { navigation: { params: { url: 'https://example.test/a.png', kind: 'image', name: 'a.png' } } } }),
  })
  // createElement 不会自动执行函数组件：先找到 MediaTabBody 渲染出的 AgnesImage 元素，
  // 再按 React 的方式调用它，检查它是否把 fileDrag actions 交给官方 DraggableImage。
  const agnesImageEl = findAllTree(imageTree, el => typeof el.$$type === 'function' && el.props?.src === 'https://example.test/a.png')[0]
  const agnesImageTree = agnesImageEl === undefined ? null : agnesImageEl.$$type(agnesImageEl.props)
  const draggable = findAllTree(agnesImageTree, el => el.$$type === FakeDraggableImage)[0]
  check('B8 image media body renders official DraggableImage with injected fileDrag actions',
    draggable !== undefined && draggable.props?.fileDrag === fakeFileDragActions && draggable.props?.src === 'https://example.test/a.png',
    JSON.stringify({ found: draggable !== undefined, hasActions: draggable?.props?.fileDrag === fakeFileDragActions }))
  check('B9 image media body shows the download button',
    findAllTree(imageTree, el => el.$$type === 'button').some(btn => treeText(btn).includes('下载')))

  const videoTree = mediaBody.component({
    useTabInfo: () => ({ tab: { navigation: { params: { url: '/agnes-studio/api/media/x/clip.mp4', kind: 'video', name: 'clip.mp4' } } } }),
  })
  const videoNode = findAllTree(videoTree, el => el.$$type === 'video')[0]
  check('B9 video media body renders <video controls> + download button',
    videoNode !== undefined && videoNode.props?.controls === true && videoNode.props?.src === '/agnes-studio/api/media/x/clip.mp4'
      && treeText(videoTree).includes('clip.mp4') && treeText(videoTree).includes('下载'))

  const emptyTree = mediaBody.component({})
  check('B9 media body with no params renders a readable empty state (never null)',
    emptyTree !== null && treeText(emptyTree).includes('无法查看此内容'))
}

// ── theme change handler ─────────────────────────────────────────────────
const themeEvent = captured.events.find(event => event.event === 'theme/change')
let themeError = null
try {
  themeEvent?.fn?.({ active: { colorScheme: 'dark' } })
  themeEvent?.fn?.({ active: { colorScheme: 'light' } })
} catch (error) { themeError = error }
check('B10 theme/change handler accepts snapshots without throwing', themeError === null, themeError?.message)

// ── apply() when optional services are absent ────────────────────────────
const minimalErrors = []
const minimalCtx = {
  effect(fn) {
    try { fn() } catch (error) { minimalErrors.push(error) }
    return () => {}
  },
  get() { return undefined },
  slots: {
    inject(name, register) {
      try { register() } catch (error) { minimalErrors.push(error) }
      return () => {}
    },
    register() { return () => {} },
  },
}
let minimalError = null
try {
  bundleExports.apply(minimalCtx)
} catch (error) {
  minimalError = error
}
check('apply() tolerates missing optional services (no inject / no services)',
  minimalError === null && minimalErrors.length === 0,
  minimalError?.message ?? minimalErrors.map(e => e?.message ?? String(e)).join('; '))

// ═══════════════════════════════════════════════════════════════════════
// C. 纯 TS 模块单元测试（Node 类型剥离可用时）
// ═══════════════════════════════════════════════════════════════════════
console.log('\nC. pure client modules (TypeScript type stripping)')

const loadTs = (name) => import(pathToFileURL(join(root, 'src', 'client', name)).href)
let tsReady = true
try {
  await loadTs('nav-bus.ts')
} catch (error) {
  tsReady = false
  skip('direct TS module tests', 'this Node runtime cannot strip TypeScript types (' + (error?.code ?? error?.message) + ')')
}

if (tsReady) {
  const navBus = await loadTs('nav-bus.ts')
  const panelState = await loadTs('panel-state.ts')
  const themeStore = await loadTs('theme-store.ts')
  const workspaceSender = await loadTs('workspace-sender.ts')
  const commands = await loadTs('commands.ts')
  const shortcuts = await loadTs('shortcuts.ts')
  const contextMenu = await loadTs('context-menu.ts')
  const activityModule = await loadTs('activity.ts')
  const queueModule = await loadTs('queue.ts')
  const i18n = await loadTs('i18n.ts')
  const { queue } = queueModule

  // ── nav-bus ────────────────────────────────────────────────────────────
  panelState.hidePanel()
  const seenPages = []
  const offPage = navBus.subscribePanelPage(page => seenPages.push(page))
  navBus.openPanelPage('video')
  check('C nav-bus openPanelPage shows the panel and notifies subscribers',
    panelState.isPanelVisible() === true && seenPages.length === 1 && seenPages[0] === 'video')
  offPage()
  navBus.openPanelPage('library')
  const replayedPages = []
  const offReplay = navBus.subscribePanelPage(page => replayedPages.push(page))
  check('C nav-bus replays a pending page to a late subscriber',
    replayedPages.length === 1 && replayedPages[0] === 'library')
  offReplay()

  const seedEvents = []
  const offSeed = navBus.subscribePanelSeed(() => seedEvents.push(navBus.takePanelSeed()))
  navBus.openPanelWithSeed({ page: 'image', refImages: ['data:image/png;base64,AAA'] })
  check('C nav-bus openPanelWithSeed stores the seed and notifies',
    seedEvents.length === 1 && seedEvents[0]?.page === 'image' && seedEvents[0]?.refImages?.[0] === 'data:image/png;base64,AAA')
  check('C nav-bus takePanelSeed clears the pending seed', navBus.takePanelSeed() === null)
  offSeed()
  navBus.openPanelWithSeed({ page: 'video', firstFrame: 'data:image/png;base64,BBB', videoMode: 'keyframe' })
  let lateSeed = null
  const offSeedLate = navBus.subscribePanelSeed(() => { lateSeed = navBus.takePanelSeed() })
  check('C nav-bus replays a pending seed to a late subscriber',
    lateSeed?.page === 'video' && lateSeed?.videoMode === 'keyframe' && lateSeed?.firstFrame === 'data:image/png;base64,BBB')
  offSeedLate()

  // ── theme-store ────────────────────────────────────────────────────────
  const schemes = []
  const offScheme = themeStore.subscribeColorScheme(() => schemes.push(themeStore.getColorScheme()))
  themeStore.setColorScheme('light')
  themeStore.setColorScheme('light')
  themeStore.setColorScheme('system')
  themeStore.setColorScheme('dark')
  check('C theme-store notifies on change only and ignores invalid values',
    schemes.length === 2 && schemes[0] === 'light' && schemes[1] === 'dark'
      && themeStore.getColorScheme() === 'dark', JSON.stringify(schemes))
  offScheme()
  themeStore.setColorScheme('light')
  check('C theme-store unsubscribe stops notifications', schemes.length === 2 && themeStore.getColorScheme() === 'light')
  themeStore.setColorScheme('dark')

  // ── workspace-sender ───────────────────────────────────────────────────
  check('C workspace-sender without service returns false',
    (await workspaceSender.startSessionWithPrompt('画一只猫')) === false)
  const wsCalls = []
  const disposeWs = workspaceSender.setWorkspaceStarter({
    startSession(...args) { wsCalls.push(args) },
  })
  const wsOk = await workspaceSender.startSessionWithPrompt('画一只猫')
  check('C startSessionWithPrompt uses startSession(undefined, { prompt, whenDraftExists: append })',
    wsOk === true && wsCalls.length === 1 && wsCalls[0][0] === undefined
      && wsCalls[0][1]?.prompt === '画一只猫' && wsCalls[0][1]?.whenDraftExists === 'append',
    JSON.stringify(wsCalls))
  check('C startSessionWithPrompt rejects blank text', (await workspaceSender.startSessionWithPrompt('   ')) === false)
  disposeWs()
  check('C workspace-sender dispose clears the starter', (await workspaceSender.startSessionWithPrompt('x')) === false)
  const disposeBadWs = workspaceSender.setWorkspaceStarter({ startSession() { throw new Error('boom') } })
  let badWsThrew = false
  let badWsResult = null
  try { badWsResult = await workspaceSender.startSessionWithPrompt('x') } catch { badWsThrew = true }
  check('C startSessionWithPrompt never throws when startSession throws', badWsThrew === false && badWsResult === false)
  disposeBadWs()

  // ── commands ───────────────────────────────────────────────────────────
  check('C commands STUDIO_PAGES lists exactly 17 unique pages',
    commands.STUDIO_PAGES.length === 17 && new Set(commands.STUDIO_PAGES.map(page => page.id)).size === 17)
  let registeredCommand = null
  const disposeCommand = commands.registerStudioCommand({ register(contribution) { registeredCommand = contribution; return () => {} } })
  const commandOptions = await registeredCommand?.ui?.options?.()
  check('C /studio options are built per call with 17 localized entries',
    Array.isArray(commandOptions) && commandOptions.length === 17
      && commandOptions.every(option => typeof option.label === 'string' && option.label !== ''
        && typeof option.detail === 'string' && option.detail !== ''
        && option.group && typeof option.group.name === 'string' && typeof option.group.label === 'string')
      && typeof registeredCommand?.ui?.searchLabels === 'function' && typeof registeredCommand.ui.searchLabels().placeholder === 'string')
  const commandPageHits = []
  const offCommandHit = navBus.subscribePanelPage(page => commandPageHits.push(page))
  registeredCommand?.ui?.onSelect?.({ id: 'library' })
  check('C /studio onSelect opens the chosen page', commandPageHits.includes('library') && panelState.isPanelVisible())
  offCommandHit()
  disposeCommand?.()
  let badCommandThrew = false
  let badCommandDispose = null
  try { badCommandDispose = commands.registerStudioCommand({ register() { throw new Error('duplicate command') } }) } catch { badCommandThrew = true }
  check('C /studio registration failure is caught (conflict does not throw)',
    badCommandThrew === false && typeof badCommandDispose === 'function')

  // ── shortcuts ──────────────────────────────────────────────────────────
  const defaults = shortcuts.buildStudioShortcutDefaults()
  const profileNames = ['desktop:macos', 'desktop:windows', 'desktop:linux', 'web:macos', 'web:windows', 'web:linux']
  check('C shortcut defaults define all 6 profiles',
    profileNames.every(profile => defaults[profile] !== undefined && Array.isArray(defaults[profile].modifiers)))
  check('C desktop defaults are KeyJ + primary + alt',
    ['desktop:macos', 'desktop:windows', 'desktop:linux'].every(profile =>
      defaults[profile].code === 'KeyJ' && defaults[profile].modifiers.includes('primary') && defaults[profile].modifiers.includes('alt')))
  check('C web linux default uses a Web-allowed combination (Mod+Shift+Comma)',
    defaults['web:linux'].code === 'Comma'
      && defaults['web:linux'].modifiers.includes('primary') && defaults['web:linux'].modifiers.includes('shift'))
  let toggled = 0
  let registeredShortcut = null
  const disposeShortcut = shortcuts.registerStudioShortcut({
    register(command) { registeredShortcut = command; return () => {} },
  }, () => { toggled += 1 })
  check('C shortcut registers studio.toggle with aliases/regions/modals',
    registeredShortcut?.id === 'studio.toggle' && registeredShortcut.aliases.includes('agnes studio')
      && ['page', 'editable', 'terminal'].every(region => registeredShortcut.regions.includes(region))
      && Array.isArray(registeredShortcut.modals) && registeredShortcut.modals.length === 0)
  const shortcutResolution = registeredShortcut?.resolve?.({ region: 'page', modal: null, target: null })
  shortcutResolution?.run?.()
  check('C shortcut resolve handles and run toggles the panel',
    shortcutResolution?.status === 'handled' && toggled === 1)
  disposeShortcut?.()
  let shortcutConflictThrew = false
  let shortcutDispose = null
  try {
    shortcutDispose = shortcuts.registerStudioShortcut({ register() { throw new Error('Conflicting shortcut defaults') } }, () => {})
  } catch { shortcutConflictThrew = true }
  check('C shortcut conflicts are caught and skipped', shortcutConflictThrew === false && typeof shortcutDispose === 'function')

  // ── context-menu ───────────────────────────────────────────────────────
  panelState.hidePanel()
  const imageActions = contextMenu.buildImageMenuActions({ url: 'data:image/png;base64,AAAA', name: 'a.png' })
  check('C image context menu builds 图生图 + 作为视频首帧 actions with failureLabel',
    imageActions.length === 2
      && imageActions.some(action => action.label === '图生图' && typeof action.failureLabel === 'string' && action.failureLabel !== '')
      && imageActions.some(action => action.label === '作为视频首帧' && typeof action.failureLabel === 'string' && action.failureLabel !== ''))
  let seed = null
  const offSeedCheck = navBus.subscribePanelSeed(() => { seed = navBus.takePanelSeed() })
  await imageActions[0].run()
  check('C 图生图 seeds image page with the reference image',
    seed?.page === 'image' && seed?.refImages?.length === 1 && seed.refImages[0] === 'data:image/png;base64,AAAA',
    JSON.stringify(seed))
  seed = null
  await imageActions[1].run()
  check('C 作为视频首帧 seeds video page in keyframe mode',
    seed?.page === 'video' && seed?.firstFrame === 'data:image/png;base64,AAAA' && seed?.videoMode === 'keyframe',
    JSON.stringify(seed))
  offSeedCheck()
  check('C disabled actions when url is missing',
    contextMenu.buildImageMenuActions({}).every(action => action.disabled === true))

  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('blob:')) {
      return { ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }) }
    }
    throw new Error('offline')
  }
  try {
    const dataUrl = await contextMenu.resolveImageSource('blob:http://127.0.0.1:3080/tmp')
    check('C blob: url is converted to a data URL', typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,'), dataUrl?.slice?.(0, 40))
    const fallback = await contextMenu.resolveImageSource('https://example.test/a.png')
    check('C fetch failure for http url falls back to the original url', fallback === 'https://example.test/a.png')
  } finally {
    globalThis.fetch = realFetch
  }
  globalThis.fetch = async () => ({ ok: false, blob: async () => new Blob([]) })
  let blobRejected = false
  try { await contextMenu.resolveImageSource('blob:http://127.0.0.1:3080/bad') } catch { blobRejected = true }
  check('C blob fetch failure rejects (menu shows failureLabel)', blobRejected)
  globalThis.fetch = realFetch

  let cmContribution = null
  const disposeCm = contextMenu.registerImageContextMenu({
    register(contribution) { cmContribution = contribution; return () => {} },
  })
  check('C registerImageContextMenu uses id agnes-studio.image / target image / order 300',
    cmContribution?.id === 'agnes-studio.image' && cmContribution?.target === 'image' && cmContribution?.order === 300
      && typeof cmContribution?.resolve === 'function')
  disposeCm?.()

  // ── activity ───────────────────────────────────────────────────────────
  check('C status mapping covers queue states',
    activityModule.mapJobStatus('running') === 'running'
      && activityModule.mapJobStatus('queued') === 'waiting'
      && activityModule.mapJobStatus('done') === 'done'
      && activityModule.mapJobStatus('failed') === 'failed'
      && activityModule.mapJobStatus('canceled') === 'canceled'
      && activityModule.mapJobStatus('interrupted') === 'failed')

  const imageParams = (prompt) => ({ kind: 'image', prompt, model: 'agnes-image-2.5-flash', size: '1024x1024', ratio: '1:1', seeds: [1], batch: 1 })
  const drainQueue = () => {
    for (const job of queue.snapshot()) {
      if (job.status === 'queued') queue.cancel(job.id)
    }
    queue.setExecutor(null)
    queue.clearFinished()
  }
  queue.setExecutor(null)
  drainQueue()

  const queuedJob = queue.enqueue('image', '排队测试任务', imageParams('a'))
  const snapA = activityModule.getActivitySnapshot()
  const snapB = activityModule.getActivitySnapshot()
  check('C activity snapshot is reference-stable while the queue is unchanged', snapA === snapB)
  const queuedItem = snapA.find(item => item.id === queuedJob.id)
  check('C queued job maps to waiting with action + onStop',
    queuedItem?.status === 'waiting' && queuedItem?.action?.kind === 'goto' && typeof queuedItem?.onStop === 'function'
      && typeof queuedItem?.time === 'number' && queuedItem?.time > 0,
    JSON.stringify({ status: queuedItem?.status, action: queuedItem?.action?.kind }))
  const activityPageHits = []
  const offActivityHit = navBus.subscribePanelPage(page => activityPageHits.push(page))
  queuedItem?.action?.onClick?.()
  check('C activity goto action opens the image page', activityPageHits.includes('image') && panelState.isPanelVisible())
  offActivityHit()
  const stopResult = queuedItem?.onStop ? await queuedItem.onStop() : null
  const afterStop = activityModule.getActivitySnapshot().find(item => item.id === queuedJob.id)
  check('C onStop cancels a queued job and resolves true',
    stopResult === true && afterStop?.status === 'canceled', JSON.stringify({ stopResult, status: afterStop?.status }))
  drainQueue()

  for (let index = 0; index < 12; index += 1) {
    queue.enqueue('image', `job-${index}`, imageParams('p'))
  }
  const manyItems = activityModule.getActivitySnapshot()
  check('C only the latest 10 items are reported',
    manyItems.length === 10 && manyItems[0].text.includes('job-2') && manyItems[9].text.includes('job-11'),
    JSON.stringify({ length: manyItems.length, first: manyItems[0]?.text, last: manyItems[9]?.text }))
  drainQueue()

  // running → onStop waits until the job leaves running (image abort path)
  queue.setExecutor(async (job, ctl) => new Promise((resolve) => {
    if (ctl.signal?.aborted) { resolve('canceled'); return }
    ctl.signal?.addEventListener('abort', () => resolve('canceled'))
    setTimeout(() => resolve('canceled'), 200)
  }))
  const runningJob = queue.enqueue('image', '运行中任务', imageParams('p'))
  await new Promise(resolve => setTimeout(resolve, 0))
  const runningItem = activityModule.getActivitySnapshot().find(item => item.id === runningJob.id)
  check('C running job maps to running', runningItem?.status === 'running' && typeof runningItem?.onStop === 'function')
  const runningStop = runningItem?.onStop ? await runningItem.onStop() : null
  const afterRunningStop = activityModule.getActivitySnapshot().find(item => item.id === runningJob.id)
  check('C onStop waits for a running job to leave running and resolves true',
    runningStop === true && afterRunningStop?.status === 'canceled',
    JSON.stringify({ runningStop, status: afterRunningStop?.status }))
  drainQueue()

  // video item details honestly mention the platform-side task may keep generating
  queue.setExecutor(async (job, ctl) => new Promise((resolve) => {
    if (ctl.signal?.aborted) { resolve('canceled'); return }
    setTimeout(() => resolve('canceled'), 50)
  }))
  const videoJob = queue.enqueue('video', '视频任务', {
    kind: 'video', prompt: 'p', model: 'agnes-video-2.5-flash', mode: 'text', seconds: '5', size: '720P', ratio: '16:9',
  })
  const videoItem = activityModule.getActivitySnapshot().find(item => item.id === videoJob.id)
  check('C video activity item explains stop only stops waiting (platform task may still run)',
    videoItem?.status === 'running'
      && (videoItem?.details?.description ?? []).some(line => line.includes('平台侧任务可能仍在生成')),
    JSON.stringify(videoItem?.details))
  drainQueue()

  // i18n change re-computes and notifies subscribers (run late; restores zh afterwards)
  let localeActive = 'zh'
  const localeListeners = new Set()
  const disposeI18n = i18n.installI18n({
    get(name) {
      return name === 'locale'
        ? {
          register() {},
          getSnapshot() { return { active: localeActive } },
          subscribe(fn) { localeListeners.add(fn); return () => localeListeners.delete(fn) },
        }
        : undefined
    },
  })
  queue.enqueue('image', '语言测试', imageParams('p'))
  activityModule.getActivitySnapshot()
  let i18nNotifications = 0
  const offActivitySub = activityModule.subscribeActivity(() => { i18nNotifications += 1 })
  const englishBefore = activityModule.getActivitySnapshot()[0]?.text ?? ''
  localeActive = 'en'
  for (const listener of [...localeListeners]) listener()
  const englishAfter = activityModule.getActivitySnapshot()[0]?.text ?? ''
  check('C activity store subscribes to i18n changes and rebuilds localized text',
    i18nNotifications >= 1 && englishBefore !== englishAfter,
    JSON.stringify({ i18nNotifications, englishBefore, englishAfter }))
  localeActive = 'zh'
  for (const listener of [...localeListeners]) listener()
  offActivitySub()
  disposeI18n()
  drainQueue()

  // long-task queue subscriptions: subscribeActivity subscribes queue.subscribe
  let queueNotifications = 0
  const offQueueSub = activityModule.subscribeActivity(() => { queueNotifications += 1 })
  const watchedJob = queue.enqueue('image', '订阅测试', imageParams('p'))
  queue.cancel(watchedJob.id)
  check('C activity store subscribes to queue changes', queueNotifications >= 1, String(queueNotifications))
  offQueueSub()
  drainQueue()

  // registration helpers tolerate missing services
  check('C registration helpers tolerate missing services',
    typeof shortcuts.registerStudioShortcut(undefined, () => {}) === 'function'
      && typeof contextMenu.registerImageContextMenu(undefined) === 'function'
      && typeof commands.registerStudioCommand(undefined) === 'function')
}

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
