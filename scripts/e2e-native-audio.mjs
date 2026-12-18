#!/usr/bin/env node
/**
 * 1.4.0 E1 · 原生音频真实浏览器路径验证（外部厂商网络用请求拦截 mock）。
 *
 * 验证：选到 doubao-seedance-2.5 时
 *   - 默认开启原生音频，生成请求打到火山方舟 `/contents/generations/tasks`，
 *     body 带 `generate_audio: true`、duration/resolution/ratio；
 *   - 手动关掉后第二次提交带 `generate_audio: false`；
 *   - 轮询走 `/contents/generations/tasks/{id}`（GET），而不是 `/v1/videos`。
 * 真实厂商调用仍需 Doubao Key（本机未配置）—— 这里只验证请求构造与状态机。
 * 环境缺失（puppeteer / Chromium / 凭据 / DSH 未监听）打印 SKIP 并 exit 0。
 */
import { createHmac, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}
const skip = (reason) => { console.log(`SKIP: ${reason}`); process.exit(0) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function loadPuppeteer() {
  try { const mod = await import('puppeteer-core'); return mod.default ?? mod } catch { /* fallback */ }
  for (const pkg of [process.env.AGNES_TEST_NODE_MODULES, '/root/办公/影视工具-测试/package.json'].filter(Boolean)) {
    try { return createRequire(pkg)('puppeteer-core') } catch { /* next */ }
  }
  return null
}
function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH
  const fixed = [
    '/root/.cache/puppeteer/chrome-headless-shell/linux-153.0.8010.36/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ]
  for (const p of fixed) if (existsSync(p)) return p
  try {
    const base = '/root/.cache/puppeteer/chrome-headless-shell'
    for (const dir of readdirSync(base)) for (const sub of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome']) {
      const p = join(base, dir, sub); if (existsSync(p)) return p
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
if (puppeteer === null) skip('未找到 puppeteer-core')
const chromePath = findChrome()
if (chromePath === null) skip('未找到 Chromium')
const credentialsPath = process.env.DSH_CREDENTIALS || '/dsh/.credentials.yaml'
if (!existsSync(credentialsPath)) skip('未找到 DSH 登录凭据')
const base = 'http://192.168.3.6:3080'
const u = new URL(base)
const cookie = mintCookie(u.host, credentialsPath)
if (cookie === null) skip('无法生成登录 cookie')
try {
  const r = await fetch(base + '/', { headers: { cookie: `${cookie.name}=${cookie.value}` }, signal: AbortSignal.timeout(4000) })
  if (r.status >= 500) skip('DSH 服务异常')
} catch { skip('DSH 服务未监听') }
const localBundlePath = join(root, 'lib', 'client.js')
if (!existsSync(localBundlePath)) skip('缺少 lib/client.js（先构建）')
const localBundle = readFileSync(localBundlePath, 'utf8')

const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'], defaultViewport: { width: 1280, height: 735 } })
const page = await browser.newPage()
const calls = []
const errors = []
const comboCache = new Map()
page.on('pageerror', (e) => errors.push(String(e)))
await page.evaluateOnNewDocument(() => {
  try {
    Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
    Object.defineProperty(navigator, 'language', { get: () => 'zh-CN' })
    localStorage.setItem('agnes-onboarding-dismissed', '1')
    localStorage.removeItem('agnes-studio-jobs')
  } catch { /* ignore */ }
})
await page.setRequestInterception(true)
page.on('request', (request) => {
  void (async () => {
    try {
      const url = request.url()
      if (!request.isNavigationRequest() && url.includes('/plugins/') && url.includes('??') && url.includes('dsh-agnes-studio/client.js')) {
        // DSH 首次生成全量插件组合包很慢（12–54s，11.8MB）——按 URL 缓存，只拉一次
        let cached = comboCache.get(url)
        if (cached === undefined) {
          const original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` }, signal: AbortSignal.timeout(180000) }).then((r) => r.text())
          cached = replaceAgnesChunk(original, localBundle) ?? ''
          comboCache.set(url, cached)
        }
        if (cached !== '') { await request.respond({ status: 200, contentType: 'application/javascript; charset=utf-8', body: cached }); return }
      }
      if (url.includes('/agnes-studio/api/models') && request.method() === 'GET') {
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
          textModels: { 'deepseek-chat': 'DeepSeek Chat' },
          imageModels: { 'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash' },
          videoModels: { 'agnes-video-2.5-flash': 'Agnes Video 2.5 Flash', 'doubao-seedance-2.5': '豆包 Seedance 2.5（原生音频）' },
          configuredVendors: ['agnes', 'doubao'], unavailableModels: [], imageSizes: ['1024x1024'],
        }) })
        return
      }
      if (url.endsWith('/agnes-studio/api/proxy') && request.method() === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.push(body)
        const ep = String(body.endpoint || '')
        if (ep === '/contents/generations/tasks') {
          await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'seed-e2e-1' }) }); return
        }
        if (ep.startsWith('/contents/generations/tasks/')) {
          await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'succeeded', content: { video_url: 'data:video/mp4;base64,AAAA' } }) }); return
        }
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ error: 'mock' }) }); return
      }
      if (url.includes('/agnes-studio/api/agent/save')) {
        await request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false }) }); return
      }
    } catch { /* fallthrough */ }
    try { await request.continue() } catch { /* ignore */ }
  })()
})
await browser.setCookie({ name: cookie.name, value: cookie.value, domain: u.hostname, path: '/', httpOnly: true })
await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
await page.click('[data-dsh-agnes-studio-entry]')
await sleep(1500)
await page.evaluate(() => { const el = document.querySelector('.agnes-rail [data-tab="video"]'); if (el) el.click() })
await sleep(900)
await page.waitForFunction(() => [...document.querySelectorAll('[data-dsh-agnes-studio] select')].some((s) => [...s.options].some((o) => o.value === 'doubao-seedance-2.5')), { timeout: 10000 }).catch(() => {})
const picked = await page.evaluate(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  for (const s of [...document.querySelectorAll('[data-dsh-agnes-studio] select')].filter(visible)) {
    if ([...s.options].some((o) => o.value === 'doubao-seedance-2.5')) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'doubao-seedance-2.5')
      s.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }
  }
  return false
})
check('选中 doubao-seedance-2.5', picked)
await sleep(700)
const toggle = () => page.evaluate(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const lab = [...document.querySelectorAll('[data-dsh-agnes-studio] label')].filter(visible).find((l) => (l.textContent || '').includes('原生音频'))
  const cb = lab ? lab.querySelector('input[type=checkbox]') : null
  return cb ? { checked: cb.checked, text: lab.textContent.trim() } : null
})
const initial = await toggle()
check('支持原生音频的模型默认开启开关', initial !== null && initial.checked === true, JSON.stringify(initial))
await page.evaluate(() => {
  const ta = [...document.querySelectorAll('[data-dsh-agnes-studio] textarea')].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
  if (!ta) return
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, '雨夜街道上的橘猫侦探，电影感')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
})
await sleep(400)
const clickGenerate = () => page.evaluate(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const btn = [...document.querySelectorAll('[data-dsh-agnes-studio] button')].filter(visible).find((x) => (x.textContent || '').trim() === '生成' && !x.disabled)
  if (btn) { btn.click(); return true }
  return false
})
check('点击生成', await clickGenerate())
await sleep(2000)
const off = await page.evaluate(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const lab = [...document.querySelectorAll('[data-dsh-agnes-studio] label')].filter(visible).find((l) => (l.textContent || '').includes('原生音频'))
  const cb = lab ? lab.querySelector('input[type=checkbox]') : null
  if (cb) { cb.click(); return cb.checked }
  return null
})
check('手动关闭原生音频开关', off === false, String(off))
await sleep(500)
await clickGenerate()
await sleep(2500)
const submits = calls.filter((c) => c.endpoint === '/contents/generations/tasks')
const polls = calls.filter((c) => String(c.endpoint || '').startsWith('/contents/generations/tasks/'))
const legacy = calls.filter((c) => c.endpoint === '/v1/videos')
check('生成请求走火山方舟 /contents/generations/tasks（2 次提交）', submits.length === 2, JSON.stringify(calls.map((c) => c.endpoint)))
check('首次提交带 generate_audio: true', submits[0]?.params?.generate_audio === true, JSON.stringify(submits[0]?.params))
check('关闭后提交带 generate_audio: false', submits[1]?.params?.generate_audio === false, JSON.stringify(submits[1]?.params))
check('时长/分辨率/比例按能力表透传', submits[0]?.params?.duration === 5 && submits[0]?.params?.resolution === '720p' && submits[0]?.params?.ratio === '16:9', JSON.stringify(submits[0]?.params))
check('轮询走 GET /contents/generations/tasks/{id}', polls.length >= 1 && polls[0].method === 'GET', JSON.stringify(polls.map((p) => p.endpoint)))
check('没有误发到 /v1/videos', legacy.length === 0, JSON.stringify(legacy.map((c) => c.endpoint)))
check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))

await browser.close()
if (failures.length > 0) { console.log(`\n${failures.length} 项失败：${failures.join(' / ')}`); process.exit(1) }
console.log('\nAll checks passed.')
