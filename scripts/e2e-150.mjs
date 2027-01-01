#!/usr/bin/env node
/**
 * 1.5.0 · 真实浏览器端到端验证（注入本地构建的 lib/client.js，不修改 profile、不重启 DSH）。
 *
 * 覆盖两件事：
 *   A. 全屏图片查看器（桌面 1280×735）：历史缩略图双击打开灯箱 → 放大按钮 / 滚轮缩放
 *      → 下一张切换 → Esc 关闭；动作条「放大」按钮也能打开。
 *   B. 手机 / 窄屏（390×844，touch）：面板铺满视口、主体改为上下单列、参数栏满宽、
 *      不横向溢出；手机灯箱打开并截图。截图写入 screenshots/22-24。
 *
 * 没有可用 Chromium / 登录凭据 / DSH 页面时打印 SKIP 并退出 0（与其他 smoke 一致）。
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

// 演示图：SVG 数据 URL，离线可渲染；每张颜色不同，便于确认“下一张”确实换了图
const svg = (bg, fg, text) => 'data:image/svg+xml;base64,' + Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="${bg}"/><text x="512" y="540" font-size="120" text-anchor="middle" fill="${fg}">${text}</text></svg>`,
).toString('base64')
const now = Date.now()
const history = [
  { id: 'h-demo-1', type: 'image', url: svg('#33264d', '#ffd166', 'A'), rel: 'demo-a.svg', prompt: '雨夜霓虹街道上的橘猫侦探，电影感，浅景深', model: 'agnes-image-2.5-flash', at: now - 60000, size: '1024x1024', ratio: '1:1', seed: 1, durationMs: 8000 },
  { id: 'h-demo-2', type: 'image', url: svg('#123a4a', '#8ef0ff', 'B'), rel: 'demo-b.svg', prompt: '春日樱花树下的白色小猫，柔光，插画风', model: 'agnes-image-2.1-flash', at: now - 30000, size: '1024x1024', ratio: '1:1', seed: 2, durationMs: 7900 },
]

const browser = await puppeteer.launch({
  executablePath: chromePath, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  // 宿主繁忙时单次协议调用会超过默认 180s，放宽以免把"加载慢"误报成功能失败
  protocolTimeout: 300000,
})

async function newPage(viewport) {
  const page = await browser.newPage()
  await page.setViewport(viewport)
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
          if (replaced !== null) {
            await request.respond({ status: 200, contentType: 'application/javascript; charset=utf-8', body: replaced })
            return
          }
        }
      } catch { /* ignore */ }
      try { await request.continue() } catch { /* ignore */ }
    })()
  })
  await browser.setCookie({ name: cookie.name, value: cookie.value, domain: u.hostname, path: '/', httpOnly: true })
  await page.evaluateOnNewDocument((items) => {
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
    try { localStorage.setItem('agnes-studio-history', JSON.stringify(items)) } catch { /* ignore */ }
    try { localStorage.setItem('agnes-onboarding-dismissed', '1') } catch { /* ignore */ }
  }, history)
  return { page, errors }
}

async function openPanel(page) {
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })
  await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 240000 })
  await page.evaluate(() => { document.querySelector('[data-dsh-agnes-studio-entry]')?.click() })
  await page.waitForFunction(() => {
    const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
  }, { timeout: 60000 })
  await sleep(1200)
}

async function openTab(page, tabId) {
  await page.evaluate((id) => {
    const items = [...document.querySelectorAll(`[data-tab="${id}"]`)]
    const visible = items.find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    if (visible) { visible.click(); return }
    const more = document.querySelector('.agnes-dock-more')
    if (more) more.click()
  }, tabId)
  await sleep(350)
  await page.evaluate((id) => {
    const el = document.querySelector(`.agnes-dock-more-item[data-tab="${id}"]`) || document.querySelector(`.agnes-dock-more-wrap [data-tab="${id}"]`)
    if (el) el.click()
  }, tabId)
  await sleep(900)
}

// ═══ A. 桌面：灯箱 ═══
console.log('dsh-agnes-studio 1.5.0 灯箱 / 手机适配 E2E\n')
const desktop = await newPage({ width: 1280, height: 735, deviceScaleFactor: 1 })
let page = desktop.page
await openPanel(page)
await openTab(page, 'image')
await page.waitForSelector('.agnes-history-thumb', { timeout: 20000 })
check('桌面：历史缩略图已渲染', true)

// 双击第一张 → 灯箱
await page.evaluate(() => {
  const el = document.querySelector('.agnes-history-thumb')
  el?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
})
await sleep(500)
const lbOpen = await page.evaluate(() => {
  const el = document.querySelector('.agnes-lightbox')
  if (!el) return null
  const r = el.getBoundingClientRect()
  const img = el.querySelector('.agnes-lightbox-img')
  return { w: Math.round(r.width), h: Math.round(r.height), srcHead: (img?.getAttribute('src') || '').slice(0, 40), count: el.querySelector('.agnes-lightbox-count')?.textContent || '' }
})
check('双击历史缩略图打开灯箱', lbOpen !== null && lbOpen.w > 300 && lbOpen.h > 300, JSON.stringify(lbOpen))
check('灯箱显示第 1 / 2 张', lbOpen !== null && lbOpen.count.includes('/ 2'), lbOpen?.count)

// 放大按钮
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.agnes-lightbox-zoom button')]
  const plus = btns.find((b) => (b.textContent || '').includes('＋'))
  plus?.click()
})
await sleep(300)
const scaleAfterPlus = await page.evaluate(() => {
  const img = document.querySelector('.agnes-lightbox-img')
  const tr = img?.style.transform || ''
  const m = /scale\(([\d.]+)\)/.exec(tr)
  return m ? Number(m[1]) : 0
})
check('工具栏「＋」放大（scale > 1）', scaleAfterPlus > 1, String(scaleAfterPlus))

// 双击缩略图区域外——这里双击灯箱图片复位到 1×
await page.evaluate(() => {
  const img = document.querySelector('.agnes-lightbox-img')
  img?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 600, clientY: 350 }))
})
await sleep(300)
const scaleAfterDbl = await page.evaluate(() => {
  const img = document.querySelector('.agnes-lightbox-img')
  const m = /scale\(([\d.]+)\)/.exec(img?.style.transform || '')
  return m ? Number(m[1]) : 0
})
check('双击复位到 1×', Math.abs(scaleAfterDbl - 1) < 0.01, String(scaleAfterDbl))

// 滚轮缩放（原生 wheel 事件走 stage 的 non-passive 监听）
await page.evaluate(() => {
  const stage = document.querySelector('.agnes-lightbox-stage')
  const r = stage?.getBoundingClientRect()
  stage?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: (r?.left || 0) + (r?.width || 0) / 2, clientY: (r?.top || 0) + (r?.height || 0) / 2 }))
})
await sleep(300)
const scaleAfterWheel = await page.evaluate(() => {
  const img = document.querySelector('.agnes-lightbox-img')
  const m = /scale\(([\d.]+)\)/.exec(img?.style.transform || '')
  return m ? Number(m[1]) : 0
})
check('滚轮向上放大（scale > 1）', scaleAfterWheel > 1.01, String(scaleAfterWheel))

// 下一张
const beforeSrc = await page.evaluate(() => document.querySelector('.agnes-lightbox-img')?.getAttribute('src') || '')
await page.evaluate(() => { document.querySelector('.agnes-lightbox-next')?.click() })
await sleep(350)
const afterNext = await page.evaluate(() => ({
  src: document.querySelector('.agnes-lightbox-img')?.getAttribute('src') || '',
  count: document.querySelector('.agnes-lightbox-count')?.textContent || '',
}))
check('「下一张」切换到 2 / 2 且换图', afterNext.count.includes('2 / 2') && afterNext.src !== beforeSrc, JSON.stringify({ count: afterNext.count }))

await page.screenshot({ path: OUT + '22-lightbox.png' })
console.log('  shot 22-lightbox.png')

// Esc 关闭
await page.keyboard.press('Escape')
await sleep(350)
check('Esc 关闭灯箱', await page.evaluate(() => document.querySelector('.agnes-lightbox') === null))
check('Esc 关灯箱不会把面板一起关掉', await page.evaluate(() => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}))

// 动作条「放大」按钮再次打开
await page.evaluate(() => { document.querySelector('.agnes-history-thumb')?.click() })
await sleep(350)
await page.evaluate(() => {
  const bar = document.querySelector('.agnes-history-actions')
  const btn = bar ? [...bar.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '放大') : null
  btn?.click()
})
await sleep(400)
check('历史动作条「放大」按钮打开灯箱', await page.evaluate(() => document.querySelector('.agnes-lightbox') !== null))
await page.keyboard.press('Escape')
await sleep(250)
check('桌面无 pageerror', desktop.errors.length === 0, desktop.errors.slice(0, 3).join(' | '))
await page.close()

// ═══ B. 手机 390×844 ═══
const mobile = await newPage({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
page = mobile.page
await openPanel(page)
await openTab(page, 'image')
await sleep(600)
const geom = await page.evaluate(() => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  const r = el.getBoundingClientRect()
  const body = el.querySelector('.agnes-body')
  const right = el.querySelector('.agnes-right')
  const main = el.querySelector('.agnes-main')
  const cs = body ? getComputedStyle(body) : null
  const rw = right ? right.getBoundingClientRect() : null
  // 布局视口宽高（不含滚动条）：无头 Chromium 的 window.innerWidth 会把滚动条算进去
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight
  const overflow = []
  for (const node of el.querySelectorAll('*')) {
    // 横向可滚动容器（dock 导航 rail）里的条目本来就允许超出视口
    if (node.closest('.agnes-rail') || node.closest('.agnes-dock-more')) continue
    const b = node.getBoundingClientRect()
    if (b.width > 0 && b.right > vw + 2) {
      overflow.push(((node.className || '').toString().slice(0, 48)) + ':' + Math.round(b.right))
      if (overflow.length >= 8) break
    }
  }
  return {
    vw, vh,
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    bodyDir: cs?.flexDirection || '',
    rightW: rw ? Math.round(rw.width) : 0,
    mainOverflowX: main ? getComputedStyle(main).overflowX : '',
    overflow,
  }
})
check('手机：面板铺满视口（x=0,y=0,w=vw,h=vh）',
  geom.rect.x === 0 && geom.rect.y === 0 && Math.abs(geom.rect.w - 390) <= 1 && Math.abs(geom.rect.h - 844) <= 2,
  JSON.stringify(geom.rect) + ` client=${geom.vw}x${geom.vh}`)
check('手机：主体改为上下单列', geom.bodyDir === 'column', geom.bodyDir)
check('手机：参数栏满宽（>= 340px）', geom.rightW >= 340, String(geom.rightW))
check('手机：无横向溢出元素', geom.overflow.length === 0, geom.overflow.join(' | '))
await sleep(500)
await page.screenshot({ path: OUT + '23-mobile-image.png' })
console.log('  shot 23-mobile-image.png')

// 手机灯箱
await page.evaluate(() => {
  const el = document.querySelector('.agnes-history-thumb')
  el?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
})
await sleep(500)
const mLb = await page.evaluate(() => {
  const el = document.querySelector('.agnes-lightbox')
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }
})
check('手机：灯箱打开并铺满面板（覆盖整个视口）', mLb !== null && mLb.x === 0 && mLb.y === 0 && mLb.w >= 388 && mLb.h >= 840, JSON.stringify(mLb))
await page.screenshot({ path: OUT + '24-mobile-lightbox.png' })
console.log('  shot 24-mobile-lightbox.png')
await page.keyboard.press('Escape')
await sleep(300)

// 设置页（长表单页）在手机上；等模型清单加载完再截图（避免截到「正在读取模型清单…」）
await openTab(page, 'settings')
await page.waitForSelector('[data-agnes-settings-tabs]', { timeout: 10000 })
for (let i = 0; i < 30; i++) {
  const loaded = await page.evaluate(() => !(document.querySelector('[data-agnes-settings-panel="models"]')?.textContent || '').includes('正在读取模型清单'))
  if (loaded) break
  await sleep(300)
}
await sleep(500)
await page.screenshot({ path: OUT + '25-mobile-settings.png' })
console.log('  shot 25-mobile-settings.png')
check('手机：设置页无 pageerror', mobile.errors.length === 0, mobile.errors.slice(0, 3).join(' | '))
await page.close()

console.log('')
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  await browser.close()
  process.exit(1)
}
console.log('✅ 1.5.0 灯箱 / 手机适配 E2E 全部通过')
await browser.close()
