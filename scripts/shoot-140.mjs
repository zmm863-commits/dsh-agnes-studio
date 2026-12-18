#!/usr/bin/env node
/**
 * 1.4.0 截图重拍：用本地构建的 lib/client.js 注入（与 e2e-shell14.mjs 同款），
 * 不修改 profile、不重启 DSH。1280×735、zh-CN，覆盖 README 的 20 张截图。
 *
 * 历史/对比/批次三张通过 localStorage 种入演示历史（指向宿主现有媒体索引里的
 * 真实图片 URL），其余页面直接点开截图。
 */
import { createHmac, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(root, 'screenshots') + '/'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function loadPuppeteer() {
  try {
    const mod = await import('puppeteer-core')
    return mod.default ?? mod
  } catch { /* fallbacks */ }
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
    for (const dir of readdirSync(base)) {
      for (const sub of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome']) {
        const p = join(base, dir, sub)
        if (existsSync(p)) return p
      }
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

const puppeteer = await loadPuppeteer()
const chromePath = findChrome()
if (!puppeteer || !chromePath) { console.log('SKIP: 缺少 puppeteer 或 Chromium'); process.exit(0) }
const credentialsPath = process.env.DSH_CREDENTIALS || '/dsh/.credentials.yaml'
const base = 'http://192.168.3.6:3080'
const u = new URL(base)
const cookie = mintCookie(u.host, credentialsPath)
if (!cookie) { console.log('SKIP: 无法生成登录 cookie'); process.exit(0) }
const localBundle = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

// 取现有媒体索引做演示历史（图片优先）
let media = []
try {
  const resp = await fetch(base + '/agnes-studio/api/media/index?limit=40', { headers: { cookie: `${cookie.name}=${cookie.value}` } })
  const data = await resp.json()
  media = (data.items || []).filter((x) => x.kind === 'image' && x.url).slice(0, 8)
} catch { /* ignore */ }
const demo = media.length > 0 ? media : [{ rel: 'demo.png', url: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiPjxyZWN0IHdpZHRoPSIxMDI0IiBoZWlnaHQ9IjEwMjQiIGZpbGw9IiMzMzQ0NjYiLz48L3N2Zz4=' }]

const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  defaultViewport: { width: 1280, height: 735, deviceScaleFactor: 1 },
})
const page = await browser.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
await page.setRequestInterception(true)
page.on('request', (request) => {
  void (async () => {
    try {
      const url = request.url()
      if (!request.isNavigationRequest() && url.includes('/plugins/') && url.includes('??') && url.includes('dsh-agnes-studio/client.js')) {
        const original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((r) => r.text())
        const replaced = replaceAgnesChunk(original, localBundle)
        if (replaced !== null) { await request.respond({ status: 200, contentType: 'application/javascript; charset=utf-8', body: replaced }); return }
      }
    } catch { /* ignore */ }
    try { await request.continue() } catch { /* ignore */ }
  })()
})
await browser.setCookie({ name: cookie.name, value: cookie.value, domain: u.hostname, path: '/', httpOnly: true })

// 种入演示历史（同批次两张 + 另外两张），供 16/17/20 截图
const now = Date.now()
const history = [
  { id: 'h-demo-1', type: 'image', url: demo[0].url, rel: demo[0].rel, mediaUrl: demo[0].url, prompt: '雨夜霓虹街道上的橘猫侦探，电影感，浅景深', model: 'agnes-image-2.5-flash', at: now - 60000, size: '1024x1024', ratio: '1:1', seed: 20261218, durationMs: 8200, batchId: 'batch-demo', starred: true },
  { id: 'h-demo-2', type: 'image', url: (demo[1] || demo[0]).url, rel: (demo[1] || demo[0]).rel, mediaUrl: (demo[1] || demo[0]).url, prompt: '雨夜霓虹街道上的橘猫侦探，电影感，浅景深', model: 'agnes-image-2.5-flash', at: now - 30000, size: '1024x1024', ratio: '1:1', seed: 20261219, durationMs: 7900, batchId: 'batch-demo' },
  { id: 'h-demo-3', type: 'image', url: (demo[2] || demo[0]).url, rel: (demo[2] || demo[0]).rel, mediaUrl: (demo[2] || demo[0]).url, prompt: '春日樱花树下的白色小猫，柔光，插画风', model: 'agnes-image-2.1-flash', at: now - 120000, size: '1024x1024', ratio: '1:1', seed: 7777, durationMs: 9100 },
]
await page.evaluateOnNewDocument((items) => {
  Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
  Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
  try { localStorage.setItem('agnes-studio-history', JSON.stringify(items)) } catch { /* ignore */ }
  try { localStorage.setItem('agnes-onboarding-dismissed', '1') } catch { /* ignore */ }
}, history)

await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 60000 })
await page.click('[data-dsh-agnes-studio-entry]')
await page.waitForFunction(() => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}, { timeout: 15000 })
await sleep(1200)

async function shot(name) {
  await sleep(700)
  await page.screenshot({ path: OUT + name })
  console.log('shot', name)
}
async function openTab(id) {
  // 先尝试常驻栏里的项（可见的）
  const clicked = await page.evaluate((tabId) => {
    const items = [...document.querySelectorAll(`[data-tab="${tabId}"]`)]
    const visible = items.find((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    })
    if (visible) { visible.click(); return 'primary' }
    const more = document.querySelector('.agnes-dock-more')
    if (more) { more.click(); return 'more' }
    return null
  }, id)
  if (clicked === 'more') {
    await sleep(350)
    await page.evaluate((tabId) => {
      const el = document.querySelector(`.agnes-dock-more-item[data-tab="${tabId}"]`) || document.querySelector(`.agnes-dock-more-wrap [data-tab="${tabId}"]`)
      if (el) el.click()
    }, id)
  }
  await sleep(1100)
}

await openTab('image'); await shot('01-image.png')
await openTab('video'); await shot('02-video.png')
await openTab('ohstory'); await shot('03-ohstory.png')
await openTab('storyboard'); await shot('04-drama.png')
await openTab('bgvideo'); await shot('05-bgvideo.png')
await openTab('mv'); await shot('06-mtv.png')
await openTab('novel-split'); await shot('07-novel.png')
await openTab('toolbox'); await shot('08-toolbox.png')
await openTab('videoparse'); await shot('09-videoparse.png')
await openTab('wechat'); await shot('10-wechat.png')
await openTab('canvas'); await shot('11-canvas.png')
await openTab('anchor'); await shot('12-anchor.png')
await openTab('cover'); await shot('13-cover.png')
await openTab('expert'); await shot('14-prompt.png')
await openTab('settings'); await shot('15-settings.png')
await openTab('library'); await shot('19-library.png')

// 历史动作 / 对比 / 批次归组（用种入的历史）
await openTab('image')
await page.evaluate(() => {
  const strip = document.querySelector('.agnes-history-strip')
  if (strip) strip.scrollIntoView({ block: 'center' })
})
await sleep(500)
const clickedHistory = await page.evaluate(() => {
  const thumb = document.querySelector('.agnes-history-thumb, .agnes-history-item, .agnes-history-strip img, .agnes-history-strip [role="button"]')
  const target = thumb?.closest('button, [role="button"]') || thumb
  if (target) { target.click(); return true }
  return false
})
await sleep(700)
await shot('16-history-actions.png')
if (clickedHistory) {
  await page.evaluate(() => {
    const bar = document.querySelector('.agnes-history-actions')
    const btn = bar ? [...bar.querySelectorAll('button')].find((b) => (b.textContent || '').includes('对比')) : null
    if (btn) btn.click()
  })
  await sleep(800)
  await shot('17-compare.png')
  await page.evaluate(() => {
    const exit = [...document.querySelectorAll('[data-dsh-agnes-studio] button')].find((b) => (b.textContent || '').includes('退出对比'))
    if (exit) exit.click()
  })
}
await page.evaluate(() => {
  const strip = document.querySelector('.agnes-history-strip')
  if (strip) strip.scrollIntoView({ block: 'center' })
})
await shot('20-batch-group.png')

// 停靠模式
await openTab('image')
await page.evaluate(() => { const b = document.querySelector('[data-ag-mount]'); if (b) b.click() })
await sleep(1400)
await shot('18-dock.png')
await page.evaluate(() => { const b = document.querySelector('[data-ag-mount]'); if (b) b.click() })
await sleep(600)

if (errors.length > 0) console.log('pageerrors:', errors.slice(0, 5))
console.log('done')
await browser.close()
