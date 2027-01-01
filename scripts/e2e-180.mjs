#!/usr/bin/env node
/**
 * 1.8.0 · 本地生图（ComfyUI）真实浏览器 E2E（注入本地 lib/client.js，不修改 profile、不重启 DSH）。
 * 覆盖：
 *   A. 设置 → ComfyUI：用本机 8188 → 测试并读取模型（状态/显卡/模型数）→ 选默认 checkpoint → 保存
 *   B. 生图页：模型下拉出现「本地 · local-sd」并带「本地」标签；选 768×1024 生成 → 走 /api/comfy/generate
 *      （不走 /api/proxy）→ 结果显示、历史记录 model=comfyui:local-sd、产物落盘接口被调用
 *   C. 图生图：上传参考图（data URL）→ 再次生成，请求带 images
 *   D. 错误路径：宿主返回 502 可读错误时界面显示原因
 * 所有厂商 / ComfyUI 请求均 mock，不产生费用、不需要真 ComfyUI。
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
const uploadPath = '/tmp/agnes-e2e-comfy-ref.png'
writeFileSync(uploadPath, pngBytes)
const svg = (bg, fg, text) => 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="${bg}"/><text x="256" y="290" font-size="72" text-anchor="middle" fill="${fg}">${text}</text></svg>`,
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

/** 请求记录与 mock 状态。 */
const calls = { config: [], generate: [], proxy: [], status: 0, checkpoints: 0, save: 0, models: 0 }
let comfyConfig = { baseUrl: '', checkpoint: '', hasToken: false, token: '' }
let comfyErrorMode = false
const models = {
  'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash',
  'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash',
}
const cloudSvg = svg('#33264d', '#ffd166', 'LOCAL')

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
        calls.models += 1
        const imageModels = { ...models }
        const configured = comfyConfig.baseUrl !== ''
        if (configured) {
          imageModels['comfyui:local-sd'] = '本地 · local-sd'
          imageModels['comfyui:local-xl'] = '本地 · local-xl'
        }
        return send(200, {
          textModels: { 'deepseek-chat': 'DeepSeek Chat' }, imageModels, videoModels: {},
          configuredVendors: ['agnes'], unavailableModels: [], imageSizes: ['1024x1024'],
          comfyui: { configured, reachable: configured, checkpoints: configured ? ['local-sd', 'local-xl'] : [] },
        })
      }
      if (url.includes('/agnes-studio/api/characters') && method === 'GET') {
        return send(200, { ok: true, characters: [] })
      }
      if (url.includes('/agnes-studio/api/comfy/config')) {
        if (method === 'GET') {
          return send(200, { ok: true, baseUrl: comfyConfig.baseUrl, checkpoint: comfyConfig.checkpoint, hasToken: comfyConfig.hasToken })
        }
        if (method === 'POST') {
          const body = JSON.parse(request.postData() || '{}')
          calls.config.push(body)
          const nextToken = typeof body.token === 'string' && body.token !== '' ? body.token : comfyConfig.token
          comfyConfig = {
            baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl.trim() : comfyConfig.baseUrl,
            checkpoint: typeof body.checkpoint === 'string' ? body.checkpoint : comfyConfig.checkpoint,
            token: nextToken,
            hasToken: nextToken !== '',
          }
          return send(200, { ok: true, baseUrl: comfyConfig.baseUrl, checkpoint: comfyConfig.checkpoint, hasToken: comfyConfig.hasToken })
        }
      }
      if (url.includes('/agnes-studio/api/comfy/status') && method === 'POST') {
        calls.status += 1
        if (comfyConfig.baseUrl === '') return send(200, { ok: false, detail: '连接失败：还没有配置 ComfyUI 地址' })
        return send(200, {
          ok: true, detail: '连接正常（ComfyUI 0.3.99-mock）', version: '0.3.99-mock',
          devices: [{ name: 'Mock RTX 4090', type: 'cuda', index: 0, vram_total: 24 * 1024 ** 3, vram_free: 20 * 1024 ** 3 }],
        })
      }
      if (url.includes('/agnes-studio/api/comfy/checkpoints') && method === 'POST') {
        calls.checkpoints += 1
        return send(200, { ok: true, checkpoints: ['local-sd', 'local-xl'] })
      }
      if (url.includes('/agnes-studio/api/comfy/generate') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.generate.push(body)
        if (comfyErrorMode) return send(502, { ok: false, error: 'ComfyUI 执行失败：CUDA out of memory', detail: 'ComfyUI 执行失败：CUDA out of memory' })
        return send(200, {
          ok: true, url: cloudSvg, urls: [cloudSvg], detail: '1 张已保存', seed: body.seed, checkpoint: body.model,
        })
      }
      if (url.includes('/agnes-studio/api/proxy') && method === 'POST') {
        const pbody = JSON.parse(request.postData() || '{}')
        calls.proxy.push(pbody)
        return send(200, { error: 'E2E: local model must not hit /api/proxy' })
      }
      if (url.includes('/agnes-studio/api/agent/save') && method === 'POST') {
        calls.save += 1
        return send(200, { ok: false })
      }
      if (url.includes('/agnes-studio/api/storage/')) {
        return send(200, { ok: true, total: { bytes: 1200, files: 1 }, bySource: [] })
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
async function openSettingsLocal(p) {
  await openTab(p, 'settings')
  await p.waitForSelector('[data-agnes-settings-tab="local"]', { timeout: 15000 })
  await p.evaluate(() => { document.querySelector('[data-agnes-settings-tab="local"]')?.click() })
  await sleep(350)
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

console.log('dsh-agnes-studio 1.8.0 E2E（本地 ComfyUI 生图）\n')
await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })
await page.waitForSelector('[data-agnes-quick-open]', { timeout: 240000 })
await page.evaluate(() => { document.querySelector('[data-agnes-quick-open]')?.click() })
await waitFor(page, () => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}, 8000, 'panel opened')
await sleep(800)

// ═══ A. 设置 → ComfyUI ═══
await openSettingsLocal(page)
await page.waitForSelector('[data-agnes-comfy-section]', { timeout: 15000 })
const secText0 = await page.evaluate(() => document.querySelector('[data-agnes-comfy-section]')?.textContent || '')
check('设置页出现「ComfyUI（本地生图）」分区与未配置提示', secText0.includes('ComfyUI（本地生图）') && secText0.includes('还没配置'), secText0.slice(0, 120))
await clickByText(page, '[data-agnes-comfy-section] button', '用本机 8188')
await sleep(200)
check('「用本机 8188」填入 http://127.0.0.1:8188', await page.evaluate(() => {
  const input = document.querySelector('[data-agnes-comfy-section] input[data-agnes-comfy-baseurl]')
  return input !== null && input.value === 'http://127.0.0.1:8188'
}))
await clickByText(page, '[data-agnes-comfy-section] button', '测试并读取模型')
await waitFor(page, () => document.querySelector('[data-agnes-comfy-section] [data-agnes-comfy-status="ok"]') !== null, 8000, 'comfy status ok')
await waitFor(page, () => document.querySelector('[data-agnes-comfy-models]') !== null, 6000, 'comfy models count')
const statusUi = await page.evaluate(() => ({
  status: document.querySelector('[data-agnes-comfy-section] [data-agnes-comfy-status]')?.textContent || '',
  models: document.querySelector('[data-agnes-comfy-section] [data-agnes-comfy-models]')?.textContent || '',
  text: document.querySelector('[data-agnes-comfy-section]')?.textContent || '',
  options: [...document.querySelectorAll('.agnes-comfy-checkpoint option')].map(o => o.value),
}))
check('测试后显示状态 / 显卡 / 模型数', statusUi.status.includes('连接正常') && statusUi.text.includes('Mock RTX 4090 · 24.0GB')
  && statusUi.models.includes('读到 2 个模型'), JSON.stringify({ s: statusUi.status, m: statusUi.models }))
check('checkpoint 下拉列出读到的模型', statusUi.options.includes('local-sd') && statusUi.options.includes('local-xl'), JSON.stringify(statusUi.options))
check('配置请求已保存地址（POST /comfy/config baseUrl=本机）', calls.config.some(b => b.baseUrl === 'http://127.0.0.1:8188'), JSON.stringify(calls.config))
// 选默认 checkpoint 并保存
await page.evaluate(() => {
  const sel = document.querySelector('.agnes-comfy-checkpoint')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  setter?.call(sel, 'local-sd')
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})
await sleep(200)
await clickByText(page, '[data-agnes-comfy-section] button', '保存')
await sleep(600)
check('保存默认 checkpoint：POST /comfy/config 带 local-sd', calls.config[calls.config.length - 1]?.checkpoint === 'local-sd', JSON.stringify(calls.config[calls.config.length - 1]))
await waitFor(page, () => document.querySelector('[data-agnes-comfy-section]')?.textContent?.includes('已保存'), 4000, 'saved note')
// 截图前把 ComfyUI 分区滚到视口中间，让状态 / 显卡 / 模型下拉都入镜
await page.evaluate(() => { document.querySelector('[data-agnes-comfy-section]')?.scrollIntoView({ block: 'center' }) })
await sleep(400)
await page.screenshot({ path: OUT + '34-comfy-settings.png' })
console.log('  shot 34-comfy-settings.png')

// ═══ B. 生图页：本地模型 ═══
await openTab(page, 'image')
await page.waitForSelector('.agnes-model-select', { timeout: 10000 })
const modelOpts = await page.evaluate(() => [...document.querySelectorAll('.agnes-model-select option')].map(o => ({ v: o.value, t: (o.textContent || '').trim() })))
check('保存后生图页模型下拉出现本地模型（无需刷新页面）', modelOpts.some(o => o.v === 'comfyui:local-sd' && o.t.includes('本地 · local-sd')), JSON.stringify(modelOpts))
await page.evaluate(() => {
  const sel = document.querySelector('.agnes-model-select')
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
  setter?.call(sel, 'comfyui:local-sd')
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})
await sleep(500)
const tagUi = await page.evaluate(() => ({
  info: document.querySelector('.agnes-model-info')?.textContent || '',
  tagClass: document.querySelector('.agnes-model-info .agnes-model-tag')?.className || '',
}))
check('选本地模型后显示「本地」标签而不是「付费」', tagUi.info.includes('本地') && !tagUi.info.includes('付费') && tagUi.tagClass.includes('agnes-model-tag-free'), JSON.stringify(tagUi))
// 选 768×1024 尺寸
const sizeClicked = await clickByText(page, '.agnes-size-btn', '768×1024')
check('尺寸按钮可选 768×1024', sizeClicked)
await setField(page, '.agnes-right textarea', '一只橘猫在雨夜霓虹街道上', 'textarea')
await sleep(300)
await page.evaluate(() => { document.querySelector('.agnes-dock-go')?.click() })
for (let i = 0; i < 60 && calls.generate.length === 0; i++) await sleep(150)
const genBody = calls.generate[0]
const imageProxyCalls = calls.proxy.filter(p => String(p.endpoint || '').includes('/images/generations'))
check('点生图走 /api/comfy/generate（生图不走 /api/proxy）', calls.generate.length === 1 && imageProxyCalls.length === 0, JSON.stringify({ gen: calls.generate.length, imageProxy: imageProxyCalls.length, otherProxyEndpoints: calls.proxy.map(p => p.endpoint) }))
check('请求带 model=local-sd / prompt / size=768x1024 / 数字种子', genBody?.model === 'local-sd' && genBody?.prompt === '一只橘猫在雨夜霓虹街道上'
  && genBody?.size === '768x1024' && typeof genBody?.seed === 'number', JSON.stringify(genBody))
const shown = await waitFor(page, () => document.querySelector('.agnes-preview-img')?.getAttribute('src')?.startsWith('data:image/svg+xml') === true, 8000, 'preview image')
check('生成结果展示在预览区', shown)
const histOk = await waitFor(page, () => {
  try {
    const h = JSON.parse(localStorage.getItem('agnes-studio-history') || '[]')
    return Array.isArray(h) && h.some(x => x.model === 'comfyui:local-sd' && x.prompt === '一只橘猫在雨夜霓虹街道上')
  } catch { return false }
}, 6000, 'history entry model=comfyui:local-sd')
check('历史记录带本地模型 id（comfyui:local-sd）', histOk)
check('历史缩略图出现', await page.evaluate(() => document.querySelectorAll('.agnes-history-thumb').length >= 1))
// 让右侧参数栏滚到底，模型选择器与「本地」标签一起入镜
await page.evaluate(() => { const r = document.querySelector('.agnes-right'); if (r) r.scrollTop = r.scrollHeight })
await sleep(400)
await page.screenshot({ path: OUT + '33-local-comfy.png' })
console.log('  shot 33-local-comfy.png')

// ═══ C. 图生图（上传参考图） ═══
const [chooser] = await Promise.all([
  page.waitForFileChooser({ timeout: 6000 }),
  page.evaluate(() => { document.querySelector('.agnes-ref-chip-add')?.click() }),
])
await chooser.accept([uploadPath])
await waitFor(page, () => document.querySelectorAll('.agnes-ref-chip').length === 1, 8000, 'ref chip added')
check('上传参考图后参考图列表 +1', await page.evaluate(() => document.querySelectorAll('.agnes-ref-chip').length === 1))
await page.evaluate(() => { document.querySelector('.agnes-dock-go')?.click() })
for (let i = 0; i < 60 && calls.generate.length < 2; i++) await sleep(150)
const gen2 = calls.generate[1]
check('带参考图生成：请求带 images（data URL）', Array.isArray(gen2?.images) && gen2.images.length === 1 && String(gen2.images[0]).startsWith('data:image/'), JSON.stringify(gen2 && { model: gen2.model, images: gen2.images?.map(x => String(x).slice(0, 30)) }))
check('图生图请求仍是同一本地模型 + 768x1024', gen2?.model === 'local-sd' && gen2?.size === '768x1024')

// ═══ D. 错误路径 ═══
comfyErrorMode = true
await waitFor(page, () => document.querySelector('.agnes-dock-go') !== null && !document.querySelector('.agnes-dock-go')?.disabled, 15000, 'generate button enabled')
await page.evaluate(() => { document.querySelector('.agnes-dock-go')?.click() })
await waitFor(page, () => (document.body.textContent || '').includes('CUDA out of memory'), 8000, 'error message shown')
check('宿主返回 502 可读错误时界面显示原因', await page.evaluate(() => (document.body.textContent || '').includes('CUDA out of memory')))
comfyErrorMode = false

check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log('')
await browser.close()
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  process.exit(1)
}
console.log('✅ 1.8.0 E2E 全部通过')
