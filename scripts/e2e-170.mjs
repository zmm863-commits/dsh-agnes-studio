#!/usr/bin/env node
/**
 * 1.7.0 · 真实浏览器端到端验证（注入本地构建的 lib/client.js，不修改 profile、不重启 DSH）。
 * 覆盖：
 *   A. DSH 0.4 侧栏插槽：新建会话旁的「打开影视工具」按钮（点击打开面板）+ 折叠侧栏的队列徽标
 *   B. 角色卡：新建（含上传参考图）→ 生图页套用（提示词 + 参考图）→ 删除
 *   C. 创作台导出 EPUB（按钮 → 请求参数 → 下载 + 成功提示）
 *   D. 素材库 GIF：帧率/最长边参数进入请求；视频弹层「截 GIF」带起止/时长
 * 厂商请求全部请求拦截 mock，不产生任何真实费用；没有 Chromium/凭据/DSH 服务时 SKIP 退出 0。
 */
import { createHmac, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'screenshots') + '/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function loadPuppeteer() {
  try { const mod = await import('puppeteer-core'); return mod.default ?? mod } catch { /* fallbacks */ }
  for (const pkg of ['/root/办公/影视工具-测试/package.json', '/root/重要会话区/原始DSH备份/dsh-home/package.json']) {
    try { return createRequire(pkg)('puppeteer-core') } catch { /* next */ }
  }
  return null
}
function findChrome() {
  const fixed = [
    '/root/.cache/puppeteer/chrome-headless-shell/linux-153.0.8010.36/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ]
  for (const p of fixed) if (existsSync(p)) return p
  try {
    const base = '/root/.cache/puppeteer/chrome-headless-shell'
    for (const dir of readdirSync(base)) for (const sub of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome']) {
      const p = join(base, dir, sub)
      if (existsSync(p)) return p
    }
  } catch { /* ignore */ }
  return null
}
function mintCookie(authority, credentialsPath) {
  let cred
  try { cred = readFileSync(credentialsPath, 'utf8') } catch { return null }
  const secretB64 = /secret:\s*([A-Za-z0-9_\-]+)/.exec(cred)?.[1]
  if (!secretB64) return null
  const secret = Buffer.from(secretB64.replaceAll('-', '+').replaceAll('_', '/'), 'base64')
  if (secret.byteLength !== 32) return null
  const b64url = (buf) => Buffer.from(buf).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
  const now = Date.now()
  const payload = { version: 1, authority, issuedAt: now, expiresAt: now + 6 * 3600_000 }
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = b64url(createHmac('sha256', secret).update(body).digest())
  return { name, value: `v1.${body}.${sig}` }
}
function replaceAgnesChunk(combo, localBundle) {
  let start = combo.indexOf('// ── dsh-agnes-studio client half')
  if (start < 0) {
    const match = /window\.__ModuleLoader__\.load\(\{\s*id:\s*[`"']dsh-agnes-studio[`"']/.exec(combo)
    if (match === null) return null
    start = match.index
  }
  const ownLoad = combo.indexOf('window.__ModuleLoader__.load(', start)
  if (ownLoad < 0) return null
  const next = combo.indexOf('window.__ModuleLoader__.load(', ownLoad + 20)
  const end = next < 0 ? combo.length : next
  return combo.slice(0, start) + localBundle.trimEnd() + '\n;\n' + combo.slice(end)
}
const failures = []
const check = (label, ok, detail) => {
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures.push(label)
}

const puppeteer = await loadPuppeteer()
const chromePath = findChrome()
if (!puppeteer || !chromePath) { console.log('SKIP: 缺少 puppeteer 或 Chromium'); process.exit(0) }
const credentialsPath = process.env.DSH_CREDENTIALS || '/dsh/.credentials.yaml'
const base = process.env.DSH_URL || 'http://192.168.3.6:3080'
const u = new URL(base)
const cookie = mintCookie(u.host, credentialsPath)
if (!cookie) { console.log('SKIP: 无法生成登录 cookie'); process.exit(0) }
const localBundle = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
mkdirSync(OUT, { recursive: true })

const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==', 'base64')
const uploadPath = '/tmp/agnes-e2e-char.png'
writeFileSync(uploadPath, pngBytes)
const svg = (bg, fg, text) => 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="${bg}"/><text x="256" y="290" font-size="80" text-anchor="middle" fill="${fg}">${text}</text></svg>`,
).toString('base64')

const browser = await puppeteer.launch({
  executablePath: chromePath, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  protocolTimeout: 300000,
})
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 735, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('dialog', async (d) => { try { await d.accept() } catch { /* ignore */ } })

/** 请求记录（断言用）。 */
const calls = { characters: [], deletes: [], epub: [], proxy: [], gif: [] }
const models = {
  'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash',
  'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash',
}
const e2ePng = svg('#2a2f4a', '#9ee7ff', '角色')
const libraryItems = [
  { rel: 'agent/images/e2e-a.png', url: svg('#33264d', '#ffd166', 'A'), kind: 'image', source: 'agent/images', bytes: 1200, mtime: Date.now() - 1000 },
  { rel: 'agent/images/e2e-b.png', url: svg('#123a4a', '#8ef0ff', 'B'), kind: 'image', source: 'agent/images', bytes: 1300, mtime: Date.now() - 2000 },
  { rel: 'agent/videos/e2e.mp4', url: '/agnes-studio/api/media/agent/videos/e2e.mp4', kind: 'video', source: 'agent/videos', bytes: 4000, mtime: Date.now() - 3000 },
]
let charCards = []
let proxyStarted = false
let proxyFinished = false
let epubRequestUrl = ''

await page.setRequestInterception(true)
page.on('request', (request) => {
  void (async () => {
    const url = request.url()
    const method = request.method()
    const send = async (status, body, type = 'application/json', extraHeaders = undefined) => {
      try {
        const init = { status, contentType: type, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) }
        if (extraHeaders !== undefined) init.headers = extraHeaders
        await request.respond(init)
      } catch { /* ignore */ }
    }
    try {
      if (!request.isNavigationRequest() && url.includes('/plugins/') && url.includes('??') && url.includes('dsh-agnes-studio/client.js')) {
        const original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((r) => r.text())
        const replaced = replaceAgnesChunk(original, localBundle)
        if (replaced !== null) return send(200, replaced, 'application/javascript; charset=utf-8')
      }
      if (url.includes('/agnes-studio/api/models') && method === 'GET') {
        return send(200, { textModels: { 'deepseek-chat': 'DeepSeek Chat' }, imageModels: models, videoModels: {}, configuredVendors: ['agnes'], unavailableModels: [], imageSizes: ['1024x1024'] })
      }
      if (url.includes('/agnes-studio/api/characters')) {
        if (method === 'GET') return send(200, { ok: true, characters: charCards })
        if (method === 'POST') {
          const body = JSON.parse(request.postData() || '{}')
          calls.characters.push(body)
          if (typeof body.id === 'string' && body.id !== '') {
            const idx = charCards.findIndex(c => c.id === body.id)
            if (idx < 0) return send(400, { ok: false, error: '角色不存在或已被删除' })
            charCards[idx] = { ...charCards[idx], ...body, updatedAt: Date.now() }
            return send(200, { ok: true, character: charCards[idx] })
          }
          const card = {
            id: 'c-e2e-1', name: body.name, prompt: body.prompt, refImages: body.refImages || [], tags: body.tags || [],
            createdAt: Date.now(), updatedAt: Date.now(),
          }
          charCards = [...charCards, card]
          return send(200, { ok: true, character: card })
        }
        if (method === 'DELETE') {
          const id = decodeURIComponent(url.split('/characters/')[1] || '')
          calls.deletes.push(id)
          charCards = charCards.filter(c => c.id !== id)
          return send(200, { ok: true, deleted: id })
        }
      }
      if (url.includes('/agnes-studio/api/ohstory/workspaces') && method === 'GET') {
        return send(200, { workspaces: [{ id: 'w-e2e', path: '/tmp/e2e-ws', title: 'E2E 工作区', sessionCount: 1 }] })
      }
      if (url.includes('/agnes-studio/api/ohstory/projects') && method === 'GET') {
        return send(200, { projects: [{ dir: 'E2E小说', kind: 'long', name: 'E2E小说' }] })
      }
      if (url.includes('/agnes-studio/api/ohstory/list') && method === 'GET') {
        return send(200, { entries: [] })
      }
      if (url.includes('/agnes-studio/api/ohstory/export-epub') && method === 'GET') {
        epubRequestUrl = url
        const body = Buffer.concat([Buffer.from('PK\u0003\u0004', 'binary'), Buffer.from('fake-epub-bytes')])
        return send(200, body, 'application/epub+zip', {
          'Content-Disposition': `attachment; filename="book.epub"; filename*=UTF-8''${encodeURIComponent('E2E小说.epub')}`,
          'X-Agnes-Epub-Rel': encodeURIComponent('E2E小说/导出/E2E小说.epub'),
          'X-Agnes-Epub-Chapters': '3',
          'X-Agnes-Epub-Bytes': String(body.length),
        })
      }
      if (url.includes('/agnes-studio/api/proxy') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        const ep = String(body.endpoint || '')
        if (ep === '/v1/images/generations') {
          proxyStarted = true
          const payload = body.body && typeof body.body === 'object' ? body.body : body
          calls.proxy.push(payload)
          await sleep(2600)
          proxyFinished = true
          return send(200, { data: [{ url: e2ePng }] })
        }
        return send(200, { error: 'mock' })
      }
      if (url.includes('/agnes-studio/api/agent/save') && method === 'POST') return send(200, { ok: false })
      if (url.includes('/agnes-studio/api/media/index') && method === 'GET') {
        return send(200, { ok: true, items: libraryItems })
      }
      if (url.includes('/agnes-studio/api/media/gif') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.gif.push(body)
        if (typeof body.video === 'string') {
          return send(200, { ok: true, rel: 'agent/images/gif-video-e2e.gif', url: '/agnes-studio/api/media/agent/images/gif-video-e2e.gif', name: 'gif-video-e2e.gif', frames: 16, bytes: 9999, fps: body.fps || 8, startSec: Number(body.start) || 0, durationSec: Number(body.duration) || 5 })
        }
        return send(200, { ok: true, rel: 'agent/images/gif-e2e.gif', url: '/agnes-studio/api/media/agent/images/gif-e2e.gif', name: 'gif-e2e.gif', frames: 2, fps: body.fps || 2, bytes: 1234 })
      }
      if (url.includes('/agnes-studio/api/storage/')) {
        return send(200, { ok: true, total: { bytes: 3900000, files: 3 }, bySource: [{ source: 'agent/images', bytes: 3900000, files: 3 }] })
      }
    } catch { /* fallthrough */ }
    try { await request.continue() } catch { /* ignore */ }
  })()
})
await browser.setCookie({ name: cookie.name, value: cookie.value, domain: u.hostname, path: '/', httpOnly: true })
await page.evaluateOnNewDocument(() => {
  try {
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
    localStorage.setItem('agnes-studio-history', '[]')
    localStorage.removeItem('agnes-studio-jobs')
    localStorage.setItem('agnes-onboarding-dismissed', '1')
  } catch { /* ignore */ }
})

async function openTab(p, tabId) {
  await p.evaluate((id) => {
    const items = [...document.querySelectorAll(`[data-tab="${id}"]`)]
    const visible = items.find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    if (visible) { visible.click(); return }
    const more = document.querySelector('[data-ag-more]')
    if (more) more.click()
  }, tabId)
  await sleep(400)
  await p.evaluate((id) => {
    const el = document.querySelector(`.agnes-dock-more-item[data-tab="${id}"]`) || document.querySelector(`.agnes-dock-more-wrap [data-tab="${id}"]`)
    if (el) el.click()
  }, tabId)
  await sleep(1000)
}
async function setField(p, selector, value, tag = 'textarea', index = 0) {
  await p.evaluate((sel, val, kind, idx) => {
    const el = document.querySelectorAll(sel)[idx]
    if (el === undefined || el === null) return
    const proto = kind === 'input' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(el, val)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, selector, value, tag, index)
}
async function waitFor(p, fn, timeoutMs, label) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await p.evaluate(fn)) return true
    await sleep(200)
  }
  console.log('  timeout waiting:', label)
  return false
}
async function clickByText(p, selector, text) {
  return await p.evaluate((sel, txt) => {
    const el = [...document.querySelectorAll(sel)].find((e) => (e.textContent || '').includes(txt))
    if (el === undefined) return false
    el.click()
    return true
  }, selector, text)
}

console.log('dsh-agnes-studio 1.7.0 E2E（侧栏插槽 / 角色卡 / EPUB 导出 / GIF 增强）\n')
await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })

// ═══ A. 侧栏插槽：新建会话行快捷入口 ═══
await page.waitForSelector('[data-agnes-quick-open]', { timeout: 240000 })
check('宽侧栏的新建会话行出现「打开影视工具」按钮', await page.evaluate(() => {
  const b = document.querySelector('[data-agnes-quick-open]')
  if (b === null) return false
  const r = b.getBoundingClientRect()
  return r.width > 10 && r.height > 10
}))
check('会话区标题栏出现快捷入口（sidebar.workspaces.header.action）', await page.evaluate(() => {
  const b = document.querySelector('[data-agnes-workspace-action]')
  if (b === null) return false
  const r = b.getBoundingClientRect()
  return r.width > 10 && r.height > 10
}))
check('issue #10：工作区标题栏按钮采用 .agnes-dsh-quick 样式且没有被面板根规则 fixed 到视口中央', await page.evaluate(() => {
  const b = document.querySelector('[data-agnes-workspace-action]')
  if (b === null) return false
  const r = b.getBoundingClientRect()
  const cs = getComputedStyle(b)
  const nearViewportCenter = Math.abs((r.left + r.right) / 2 - window.innerWidth / 2) < 8
    && Math.abs((r.top + r.bottom) / 2 - window.innerHeight / 2) < 8
  return b.getAttribute('data-dsh-agnes-studio') === null
    && cs.position !== 'fixed'
    && !nearViewportCenter
    && cs.borderRadius === '8px'
    && r.width >= 24 && r.width <= 40
    && r.left < window.innerWidth / 2
}))
await page.screenshot({ path: OUT + '32-sidebar-quick.png' })
console.log('  shot 32-sidebar-quick.png')
await page.evaluate(() => { document.querySelector('[data-agnes-quick-open]')?.click() })
const panelOpened = await waitFor(page, () => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}, 8000, 'panel opened from sidebar quick button')
check('点侧栏「打开影视工具」按钮即打开面板', panelOpened)
await sleep(800)

// ═══ B. 角色卡：新建（含上传参考图） ═══
await openTab(page, 'characters')
await page.waitForSelector('.agnes-char-page', { timeout: 15000 })
check('「更多」里出现角色卡入口并打开管理页', true)
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.agnes-char-page button')].find(b => (b.textContent || '').includes('新建角色卡'))
  btn?.click()
})
await page.waitForSelector('.agnes-char-form', { timeout: 5000 })
await setField(page, '.agnes-char-form .agnes-char-input', '银发少女', 'input', 0)
await setField(page, '.agnes-char-prompt', '银发，黑色风衣，冷静的眼神', 'textarea')
await setField(page, '.agnes-char-form .agnes-char-input', '主角，银发', 'input', 1)
const fileInput = await page.$('.agnes-char-upload input[type=file]')
if (fileInput !== null) await fileInput.uploadFile(uploadPath)
await waitFor(page, () => document.querySelectorAll('.agnes-char-refs .agnes-char-ref img').length === 1, 6000, 'uploaded ref preview')
await clickByText(page, '.agnes-char-form button', '保存角色卡')
await waitFor(page, () => document.querySelectorAll('.agnes-char-card').length === 1, 8000, 'character card saved')
const charPost = calls.characters[calls.characters.length - 1]
check('保存角色：POST /characters 带名字/提示词/标签/压缩后的参考图',
  charPost?.name === '银发少女' && charPost?.prompt === '银发，黑色风衣，冷静的眼神'
  && Array.isArray(charPost?.tags) && charPost.tags.join(',') === '主角,银发'
  && Array.isArray(charPost?.refImages) && charPost.refImages.length === 1 && String(charPost.refImages[0]).startsWith('data:image/'),
  JSON.stringify({ ...charPost, refImages: charPost?.refImages?.map((r) => String(r).slice(0, 30)) }))
check('列表里出现角色卡（名字 + 提示词 + 参考图缩略）', await page.evaluate(() => {
  const card = document.querySelector('.agnes-char-card')
  return card !== null && (card.querySelector('.agnes-char-name')?.textContent || '') === '银发少女'
    && (card.textContent || '').includes('银发，黑色风衣')
    && card.querySelectorAll('.agnes-char-thumbs img').length === 1
}))
// 打开编辑表单再截图：同时展示已存卡片 + 表单（名字/提示词/参考图/标签）
await clickByText(page, '.agnes-char-card button', '编辑')
await waitFor(page, () => document.querySelector('.agnes-char-form') !== null, 4000, 'character edit form')
await sleep(300)
await page.screenshot({ path: OUT + '30-characters.png' })
console.log('  shot 30-characters.png')
await clickByText(page, '.agnes-char-form button', '取消')
await waitFor(page, () => document.querySelector('.agnes-char-form') === null, 3000, 'character form closed')

// ═══ C. 生图页套用角色 → 生成中折叠侧栏看队列徽标 ═══
await openTab(page, 'image')
await page.waitForSelector('.agnes-char-apply-select', { timeout: 10000 })
const applyUi = await page.evaluate(() => {
  const sel = document.querySelector('.agnes-char-apply-select')
  return { options: sel ? [...sel.querySelectorAll('option')].map(o => (o.textContent || '').trim()) : [], disabled: sel?.disabled }
})
check('生图页出现角色卡选择器并列出已存角色', applyUi.options.some(x => x.includes('银发少女')) && applyUi.disabled === false, JSON.stringify(applyUi))
await page.select('.agnes-char-apply-select', 'c-e2e-1')
await sleep(500)
const applied = await page.evaluate(() => ({
  prompt: document.querySelector('.agnes-right textarea')?.value || '',
  refs: document.querySelectorAll('.agnes-ref-chips .agnes-ref-chip').length,
  note: document.querySelector('.agnes-char-apply-note')?.textContent || '',
}))
check('选角色后：提示词追加 + 参考图并入 + 行内提示',
  applied.prompt.includes('银发，黑色风衣，冷静的眼神') && applied.refs === 1 && applied.note.includes('银发少女'),
  JSON.stringify(applied))

await page.evaluate(() => { document.querySelector('.agnes-dock-go')?.click() })
await waitFor(page, () => true, 50, 'noop')
for (let i = 0; i < 40 && !proxyStarted; i++) await sleep(100)
check('点击生成后模型请求已发出（mock 慢响应中）', proxyStarted)
const badgeOk = await waitFor(page, () => {
  const b = document.querySelector('.agnes-entry-queue')
  return b !== null && (b.textContent || '').trim() === '1'
}, 6000, 'entry queue badge with running job')
check('任务运行中，侧栏入口出现队列徽标 1（入口队列计数）', badgeOk, String(await page.evaluate(() => document.querySelector('.agnes-entry-queue')?.textContent || '')))
for (let i = 0; i < 80 && !proxyFinished; i++) await sleep(100)
await waitFor(page, () => document.querySelector('.agnes-entry-queue') === null, 8000, 'badge cleared after job done')
check('任务结束后队列徽标消失', await page.evaluate(() => document.querySelector('.agnes-entry-queue') === null))

// ═══ D. 创作台导出 EPUB ═══
await openTab(page, 'ohstory')
await page.waitForSelector('.agnes-settings', { timeout: 10000 })
await waitFor(page, () => [...document.querySelectorAll('button')].some(b => (b.textContent || '').includes('长篇·E2E小说')), 8000, 'project button')
check('创作台加载 mock 工作区 + 项目', await clickByText(page, 'button', '长篇·E2E小说'))
await waitFor(page, () => [...document.querySelectorAll('button')].some(b => (b.textContent || '').trim() === '导出 EPUB'), 8000, 'export button')
const hasEpubBtn = await page.evaluate(() => [...document.querySelectorAll('button')].some(b => (b.textContent || '').trim() === '导出 EPUB'))
check('项目操作区出现「导出 EPUB」按钮', hasEpubBtn)
await clickByText(page, 'button', '导出 EPUB')
await waitFor(page, () => (document.body.textContent || '').includes('已导出 EPUB：E2E小说/导出/E2E小说.epub'), 8000, 'epub notice')
const epubUi = await page.evaluate(() => ({
  notice: [...document.querySelectorAll('div')].map(d => d.textContent || '').find(t => t.includes('已导出 EPUB')) || '',
}))
check('点导出：请求带 root+dir，下载文件名中文，页面提示章数', epubRequestUrl.includes('root=%2Ftmp%2Fe2e-ws') && epubRequestUrl.includes('dir=' + encodeURIComponent('E2E小说'))
  && epubUi.notice.includes('3 章'), `${epubRequestUrl} | ${epubUi.notice.slice(0, 80)}`)
await sleep(400)
await page.screenshot({ path: OUT + '29-epub.png' })
console.log('  shot 29-epub.png')

// ═══ E. 素材库 GIF：参数 + 视频截 GIF ═══
await openTab(page, 'library')
await page.waitForSelector('.agnes-lib-card', { timeout: 15000 })
await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.agnes-lib-card')].filter(c => c.querySelector('.agnes-lib-video-mark') === null)
  cards.slice(0, 2).forEach(c => { c.querySelector('input[type=checkbox]')?.click() })
})
await sleep(300)
const gifOpts = await page.evaluate(() => [...document.querySelectorAll('select.agnes-lib-gif-opt')].map(s => ({ cls: s.className, options: [...s.options].map(o => o.textContent) })))
check('素材库工具条出现 GIF 最长边/帧率两个下拉', gifOpts.length === 2 && gifOpts[0].options.includes('640px') && gifOpts[1].options.includes('8 fps'), JSON.stringify(gifOpts))
await page.evaluate(() => {
  const sels = [...document.querySelectorAll('select.agnes-lib-gif-opt')]
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  const pick = (want) => sels.find(s => [...s.options].some(o => o.textContent === want))
  const side = pick('640px')
  const fps = pick('8 fps')
  for (const [el, val] of [[side, '640'], [fps, '8']]) {
    if (el === undefined) continue
    setter?.call(el, val)
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
})
await sleep(300)
await clickByText(page, '.agnes-lib-head button', '合成 GIF')
for (let i = 0; i < 30 && calls.gif.length === 0; i++) await sleep(100)
const imageGifCall = calls.gif[0]
check('图片合成 GIF 请求带上所选最长边/帧率', imageGifCall?.fps === 8 && imageGifCall?.maxSide === 640 && imageGifCall?.rels?.length === 2 && imageGifCall?.video === undefined, JSON.stringify(imageGifCall))
await waitFor(page, () => (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成 GIF'), 6000, 'image gif notice')
check('图片合成成功提示显示', await page.evaluate(() => (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成 GIF')))

// 打开视频弹层 → 截 GIF
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.agnes-lib-card')].find(c => c.querySelector('.agnes-lib-video-mark') !== null)
  card?.querySelector('.agnes-lib-thumb')?.click()
})
await page.waitForSelector('.agnes-lib-video-wrap', { timeout: 5000 })
await setField(page, '.agnes-lib-gif-num', '1', 'input', 0)
await setField(page, '.agnes-lib-gif-num', '2', 'input', 1)
await sleep(300)
await page.screenshot({ path: OUT + '31-video-gif.png' })
console.log('  shot 31-video-gif.png')
await clickByText(page, '.agnes-lib-gif-row button', '截取 GIF')
for (let i = 0; i < 30 && calls.gif.length < 2; i++) await sleep(100)
const videoGifCall = calls.gif[1]
check('视频截 GIF 请求带 video/start/duration/fps/maxSide',
  videoGifCall?.video === 'agent/videos/e2e.mp4' && videoGifCall?.start === 1 && videoGifCall?.duration === 2 && videoGifCall?.fps === 8 && videoGifCall?.maxSide === 640,
  JSON.stringify(videoGifCall))
await waitFor(page, () => (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成视频 GIF'), 6000, 'video gif notice')
check('视频截 GIF 成功后关闭弹层并提示', await page.evaluate(() => document.querySelector('.agnes-lib-video-wrap') === null && (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成视频 GIF')))

// ═══ F. 删除角色卡 ═══
await openTab(page, 'characters')
await page.waitForSelector('.agnes-char-card', { timeout: 8000 })
await clickByText(page, '.agnes-char-card button', '删除')
await waitFor(page, () => document.querySelectorAll('.agnes-char-card').length === 0, 8000, 'character deleted from list')
check('删除角色卡：发 DELETE 并从列表移除', calls.deletes.includes('c-e2e-1') && await page.evaluate(() => document.querySelectorAll('.agnes-char-card').length === 0), JSON.stringify(calls.deletes))

check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log('')
await browser.close()
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  process.exit(1)
}
console.log('✅ 1.7.0 E2E 全部通过')
