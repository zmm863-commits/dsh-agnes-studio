#!/usr/bin/env node
/**
 * 1.6.0 · 真实浏览器端到端验证（注入本地构建的 lib/client.js，不修改 profile、不重启 DSH）。
 * 覆盖 3 个新功能：
 *   A. 多模型同屏 PK（生图页选 2 个模型 → 串行各出 1 张、同提示词同种子、历史共用 batchId）
 *   B. 视频解析支持在线链接（输入 URL → 先调 /video/url 下载 → 再把本机路径交给 /video/parse）
 *   C. 素材库多选图片 → 合成 GIF（勾选 2 张 → POST /media/gif + 提示语）
 * 厂商请求全部请求拦截 mock，不产生任何真实费用；没有 Chromium/凭据/DSH 服务时 SKIP 退出 0。
 */
import { createHmac, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, mkdirSync } from 'node:fs'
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

/** 请求记录（断言用）。 */
const calls = { proxy: [], videoUrl: [], videoParse: [], gif: [] }
const models = {
  'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash',
  'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash',
}
const libraryItems = [
  { rel: 'agent/images/pk-a.png', url: svg('#33264d', '#ffd166', 'A'), kind: 'image', source: 'agent/images', bytes: 1200, mtime: Date.now() - 1000 },
  { rel: 'agent/images/pk-b.png', url: svg('#123a4a', '#8ef0ff', 'B'), kind: 'image', source: 'agent/images', bytes: 1300, mtime: Date.now() - 2000 },
  { rel: 'agent/images/pk-c.png', url: svg('#4a1230', '#ff8ab3', 'C'), kind: 'image', source: 'agent/images', bytes: 1400, mtime: Date.now() - 3000 },
]
let indexCalls = 0

await page.setRequestInterception(true)
page.on('request', (request) => {
  void (async () => {
    const url = request.url()
    const method = request.method()
    const send = async (status, body, type = 'application/json') => {
      try { await request.respond({ status, contentType: type, body: typeof body === 'string' ? body : JSON.stringify(body) }) } catch { /* ignore */ }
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
      if (url.includes('/agnes-studio/api/proxy') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        const ep = String(body.endpoint || '')
        if (ep === '/v1/images/generations') {
          const payload = body.body && typeof body.body === 'object' ? body.body : body.params && typeof body.params === 'object' ? body.params : body
          calls.proxy.push(payload)
          const model = String(payload.model || '')
          return send(200, { data: [{ url: svg('#28324a', '#9ee7ff', model.includes('2.1') ? 'M2' : 'M1') }] })
        }
        return send(200, { error: 'mock' })
      }
      if (url.includes('/agnes-studio/api/agent/save') && method === 'POST') return send(200, { ok: false })
      if (url.includes('/agnes-studio/api/video/url') && method === 'POST') {
        calls.videoUrl.push(JSON.parse(request.postData() || '{}'))
        return send(200, { ok: true, video_file: '/tmp/mock-downloaded.mp4' })
      }
      if (url.includes('/agnes-studio/api/video/parse') && !url.includes('/parse/status/') && method === 'POST') {
        calls.videoParse.push(JSON.parse(request.postData() || '{}'))
        return send(200, { success: true, id: 't1' })
      }
      if (url.includes('/agnes-studio/api/video/parse/status/t1') && method === 'GET') {
        return send(200, { success: true, task: {
          id: 't1', status: 'completed', message: '解析完成', video_file: '/tmp/mock-downloaded.mp4', created_at: 1, updated_at: 2,
          analysis: {
            durationSec: 12.5, segmentation: 'scene-cut',
            digest: { summary: '一只橘猫侦探在雨夜霓虹街道上寻找线索。', characters: ['橘猫侦探'], settings: ['雨夜街道'], pacing: '紧凑', style: '电影感冷色霓虹' },
            scenes: [{ index: 1, start: 0, end: 4.2, description: '雨夜霓虹街道，橘猫侦探走过积水路面', prompt: '雨夜霓虹街道，一只橘猫侦探走过积水路面，电影感，浅景深', shotSize: '全景', camera: '缓慢推近', mood: '悬疑', dialogue: '', speaker: '', frames: [] }],
            transcript: '', hasSpeech: false, warnings: [],
          },
        } })
      }
      if (url.includes('/agnes-studio/api/media/index') && method === 'GET') {
        indexCalls += 1
        return send(200, { ok: true, items: libraryItems })
      }
      if (url.includes('/agnes-studio/api/media/gif') && method === 'POST') {
        calls.gif.push(JSON.parse(request.postData() || '{}'))
        return send(200, { ok: true, rel: 'agent/images/gif-test.gif', url: svg('#1d2f1d', '#b6ffb6', 'GIF'), name: 'gif-test.gif', frames: 2, fps: 2, bytes: 1234 })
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
  Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
  Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
  try {
    localStorage.setItem('agnes-studio-history', '[]')
    localStorage.removeItem('agnes-studio-jobs')
    localStorage.setItem('agnes-onboarding-dismissed', '1')
  } catch { /* ignore */ }
})

async function openPanel(p) {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })
  await p.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 240000 })
  await p.evaluate(() => { document.querySelector('[data-dsh-agnes-studio-entry]')?.click() })
  await p.waitForFunction(() => {
    const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
  }, { timeout: 60000 })
  await sleep(1200)
}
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
async function setField(p, selector, value, tag = 'textarea') {
  await p.evaluate((sel, val, kind) => {
    const el = document.querySelector(sel)
    if (el === null) return
    const proto = kind === 'input' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
    setter?.call(el, val)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, selector, value, tag)
}
async function waitFor(p, fn, timeoutMs, label) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await p.evaluate(fn)) return true
    await sleep(250)
  }
  console.log('  timeout waiting:', label)
  return false
}

console.log('dsh-agnes-studio 1.6.0 E2E（多模型 PK / 视频链接解析 / 素材库合成 GIF）\n')
await openPanel(page)

// ═══ A. 多模型同屏 PK ═══
await openTab(page, 'image')
await page.waitForSelector('.agnes-pk-chip', { timeout: 15000 })
const chipInfo = await page.evaluate(() => [...document.querySelectorAll('.agnes-pk-chip')].map((b) => (b.textContent || '').trim()))
check('生图页出现 PK 模型选择 chip（2 个模型）', chipInfo.length === 2, chipInfo.join(' | '))
await page.evaluate(() => { document.querySelectorAll('.agnes-pk-chip')[0]?.click() })
await sleep(250)
await page.evaluate(() => { document.querySelectorAll('.agnes-pk-chip')[1]?.click() })
await sleep(400)
const pkUi = await page.evaluate(() => ({
  active: document.querySelectorAll('.agnes-pk-chip.active').length,
  hint: [...document.querySelectorAll('.agnes-pk-section .agnes-hint')].map((e) => e.textContent).join(' '),
}))
check('选 2 个模型后高亮 2 个并提示已选 2 个', pkUi.active === 2 && pkUi.hint.includes('已选 2 个模型'), JSON.stringify(pkUi))

await setField(page, '.agnes-right textarea', '两只小猫在草地上打滚', 'textarea')
await sleep(300)
await page.evaluate(() => { document.querySelector('.agnes-dock-go')?.click() })
await waitFor(page, () => true, 10, 'noop')
const gotCalls = await (async () => {
  for (let i = 0; i < 40; i++) {
    if (calls.proxy.length >= 2) return true
    await sleep(250)
  }
  return false
})()
check('点击生成后对 2 个模型各发 1 次生图请求', gotCalls && calls.proxy.length === 2, String(calls.proxy.length))
const modelsUsed = calls.proxy.map((b) => String(b.model || '')).sort()
check('两次请求分别使用两个选中的模型', modelsUsed.join(',') === Object.keys(models).sort().join(','), modelsUsed.join(','))
check('两次请求同提示词、同种子（公平对比）', calls.proxy[0]?.prompt === calls.proxy[1]?.prompt
  && calls.proxy[0]?.prompt === '两只小猫在草地上打滚' && calls.proxy[0]?.seed === calls.proxy[1]?.seed, JSON.stringify(calls.proxy.map((b) => ({ p: b.prompt, s: b.seed }))))
const thumbsOk = await (async () => {
  for (let i = 0; i < 40; i++) {
    const ok = await page.evaluate(() => {
      const labels = [...document.querySelectorAll('.agnes-batch-thumb-model')].map((e) => (e.textContent || '').trim())
      return labels.length === 2 && document.querySelector('.agnes-batch-view') !== null
        && labels.join('|') === 'Agnes Image 2.5 Flash|Agnes Image 2.1 Flash'
    })
    if (ok) return true
    await sleep(250)
  }
  return false
})()
check('预览区出现 PK 小样条且每张标模型名', thumbsOk, await page.evaluate(() => [...document.querySelectorAll('.agnes-batch-thumb-model')].map((e) => e.textContent).join('|')))
const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('agnes-studio-history') || '[]').slice(0, 2).map((h) => ({ model: h.model, batchId: h.batchId, prompt: h.prompt })))
check('历史里两条用同一 batchId 且模型不同', hist.length === 2 && hist[0].batchId && hist[0].batchId === hist[1].batchId && hist[0].model !== hist[1].model, JSON.stringify(hist))
// 截图前把参数栏滚到 PK 区，让「多模型同屏 PK」选择器也进画面
await page.evaluate(() => { document.querySelector('.agnes-pk-section')?.scrollIntoView({ block: 'center' }) })
await sleep(400)
await page.screenshot({ path: OUT + '26-pk.png' })
console.log('  shot 26-pk.png')

// ═══ B. 视频解析：在线链接 ═══
await openTab(page, 'videoparse')
await page.waitForSelector('.videoparse-page', { timeout: 15000 })
await setField(page, '.parse-form input', 'https://example.com/demo.mp4', 'input')
await sleep(300)
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.parse-btn-primary')][0]
  btn?.click()
})
for (let i = 0; i < 40 && calls.videoParse.length === 0; i++) await sleep(250)
check('输入视频链接：先调用 /video/url 下载', calls.videoUrl.length === 1 && calls.videoUrl[0]?.url === 'https://example.com/demo.mp4', JSON.stringify(calls.videoUrl))
check('再把下载后的本机路径交给 /video/parse', calls.videoParse.length === 1 && calls.videoParse[0]?.video_file === '/tmp/mock-downloaded.mp4', JSON.stringify(calls.videoParse))
const vpInput = await page.evaluate(() => document.querySelector('.parse-form input')?.value || '')
check('输入框回填为下载后的本机路径', vpInput === '/tmp/mock-downloaded.mp4', vpInput)
await waitFor(page, () => (document.body.textContent || '').includes('橘猫侦探在雨夜霓虹街道上寻找线索'), 8000, 'parse analysis result')
const parsedUi = await page.evaluate(() => ({
  head: document.querySelector('.parse-analysis-head')?.textContent || '',
  digest: document.querySelector('.parse-digest')?.textContent || '',
  scenes: document.querySelectorAll('.parse-scene').length,
  input: document.querySelector('.parse-form input')?.value || '',
}))
check('解析结果显示在页面（时长/镜头数/整体理解/分镜表）',
  parsedUi.head.includes('12.5') && parsedUi.digest.includes('橘猫侦探') && parsedUi.scenes === 1 && parsedUi.input === '/tmp/mock-downloaded.mp4',
  JSON.stringify(parsedUi))
await page.screenshot({ path: OUT + '27-video-url.png' })
console.log('  shot 27-video-url.png')

// ═══ C. 素材库：多选图片合成 GIF ═══
await openTab(page, 'library')
await page.waitForSelector('.agnes-lib-card', { timeout: 15000 })
await page.waitForSelector('.agnes-lib-card input[type=checkbox]', { timeout: 15000 })
const before = indexCalls
await page.evaluate(() => {
  const boxes = [...document.querySelectorAll('.agnes-lib-card input[type=checkbox]')]
  boxes[0]?.click()
  boxes[1]?.click()
})
await sleep(400)
const gifUi = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.agnes-lib-head button')]
  const b = btns.find((x) => (x.textContent || '').includes('合成 GIF'))
  return { text: b?.textContent || '', disabled: b ? b.disabled : true }
})
check('勾选 2 张图片后「合成 GIF（2）」可用', gifUi.text.includes('合成 GIF（2）') && gifUi.disabled === false, JSON.stringify(gifUi))
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.agnes-lib-head button')]
  btns.find((x) => (x.textContent || '').includes('合成 GIF'))?.click()
})
for (let i = 0; i < 40 && calls.gif.length === 0; i++) await sleep(250)
check('点击后 POST /media/gif 带上选中的 rels 与 fps', calls.gif.length === 1
  && JSON.stringify(calls.gif[0]?.rels) === JSON.stringify([libraryItems[0].rel, libraryItems[1].rel]) && calls.gif[0]?.fps === 2, JSON.stringify(calls.gif))
await waitFor(page, () => (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成 GIF'), 5000, 'gif notice')
check('界面提示已合成 GIF', await page.evaluate(() => (document.querySelector('.agnes-lib-notice')?.textContent || '').includes('已合成 GIF')))
for (let i = 0; i < 20 && indexCalls === before; i++) await sleep(250)
check('合成成功后刷新素材库索引', indexCalls > before, `${before} → ${indexCalls}`)
await page.screenshot({ path: OUT + '28-library-gif.png' })
console.log('  shot 28-library-gif.png')

check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log('')
await browser.close()
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  process.exit(1)
}
console.log('✅ 1.6.0 E2E 全部通过')
