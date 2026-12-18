#!/usr/bin/env node
/**
 * 1.4.0 · A10 / A9 真实浏览器 E2E（headless Chromium / Puppeteer）。
 *
 * 用户指出「任务提醒与续查的真实任务路径未点过一次」—— 这里用真实 Chromium
 * 点一遍完整链路，只把**外部厂商网络**拦截成 mock，客户端/队列/持久化/面板
 * 全部走真实构建产物 `lib/client.js`（注入 DSH 插件组合包，不改 profile、
 * 不重启 DSH）。
 *
 * 场景 A（A10 长任务完成提醒）：
 *   - 面板关闭时任务完成 → 真实 running→done 触发 Notification（假类只记录调用）
 *   - 运行中 / 排队中不提前提醒；面板打开时完成不打扰（不触发）
 *   - Notification 权限 denied 时回退：document.title 加 ✓ 前缀，重新打开面板清除
 *
 * 场景 B（A9 视频任务刷新后续查）：
 *   - 提交返回 platform video_id → 落盘 remoteId（刷新前）
 *   - 刷新页面 → 任务变为「已中断」且队列抽屉出现「继续查询」
 *   - 点继续查询只轮询 `/agnesapi?...`：running 保持可再续查；completed → done
 *     全程没有第二次 `/v1/videos` 提交（不重复扣费）
 *
 * 默认自动跳过（exit 0 并打印 SKIP: 原因）：没有 puppeteer-core / 没有可用
 * Chromium / 没有登录凭据 / DSH 没在监听 / 没有本地构建。可用环境变量覆盖：
 *   DSH_URL=http://192.168.3.6:3080
 *   DSH_CREDENTIALS=/dsh/.credentials.yaml
 *   CHROME_PATH=/path/to/chrome
 *   AGNES_TEST_NODE_MODULES=/root/办公/影视工具-测试/package.json（puppeteer-core 来源）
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
  else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}
const skip = (reason) => {
  console.log(`SKIP: ${reason}`)
  process.exit(0)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 轮询等待条件成立（Node 侧）；超时抛出可读错误。 */
async function waitFor(fn, { timeout = 12000, interval = 100, label = 'condition' } = {}) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(interval)
  }
  throw new Error(`等待超时（${timeout}ms）：${label}${last instanceof Error ? `（${last.message}）` : ''}`)
}

/** 找 puppeteer-core：本仓库依赖里没有，借测试目录已安装的那一份。 */
async function loadPuppeteer() {
  try {
    const mod = await import('puppeteer-core')
    return mod.default ?? mod
  } catch { /* try fallbacks */ }
  const candidates = [
    process.env.AGNES_TEST_NODE_MODULES,
    '/root/办公/影视工具-测试/package.json',
    '/root/重要会话区/原始DSH备份/dsh-home/package.json',
  ].filter(Boolean)
  for (const pkg of candidates) {
    try {
      const req = createRequire(pkg)
      return req('puppeteer-core')
    } catch { /* next */ }
  }
  return null
}

/** 在常见缓存目录里找 chrome-headless-shell / chrome。 */
function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH
  const fixed = [
    '/root/.cache/puppeteer/chrome-headless-shell/linux-153.0.8010.36/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ]
  for (const p of fixed) if (existsSync(p)) return p
  try {
    const base = '/root/.cache/puppeteer/chrome-headless-shell'
    if (existsSync(base)) {
      for (const dir of readdirSync(base)) {
        for (const sub of ['chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux64/chrome']) {
          const p = join(base, dir, sub)
          if (existsSync(p)) return p
        }
      }
    }
  } catch { /* ignore */ }
  return null
}

/** 从 /dsh/.credentials.yaml 的 browser-session secret 生成登录 cookie。 */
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

/** 用刚构建的本地 bundle 替换组合脚本里的 dsh-agnes-studio factory 片段。 */
function replaceAgnesChunk(combo, localBundle) {
  let start = combo.indexOf('// ── dsh-agnes-studio client half')
  if (start < 0) {
    const match = /window\.__ModuleLoader__\.load\(\{\s*id:\s*[`"']dsh-agnes-studio[`"']/.exec(combo)
    if (match === null) return null
    start = match.index
  }
  // 跳过本插件自己的 `__ModuleLoader__.load(`，找**下一个**模块的注册起点。
  const ownLoad = combo.indexOf('window.__ModuleLoader__.load(', start)
  if (ownLoad < 0) return null
  const next = combo.indexOf('window.__ModuleLoader__.load(', ownLoad + 20)
  const end = next < 0 ? combo.length : next
  return combo.slice(0, start) + localBundle.trimEnd() + '\n;\n' + combo.slice(end)
}

const puppeteer = await loadPuppeteer()
if (puppeteer === null) skip('未找到 puppeteer-core（可在 AGNES_TEST_NODE_MODULES 指定测试目录 package.json）')
const chromePath = findChrome()
if (chromePath === null) skip('未找到可用 Chromium / chrome-headless-shell，跳过真实浏览器 E2E')
const credentialsPath = process.env.DSH_CREDENTIALS || '/dsh/.credentials.yaml'
if (!existsSync(credentialsPath)) skip(`未找到 DSH 登录凭据 ${credentialsPath}，跳过真实浏览器 E2E（不触外网）`)

const urlCandidates = [
  process.env.DSH_URL,
  'http://192.168.3.6:3080',
  'http://127.0.0.1:3080',
].filter(Boolean)
let base = null
let cookie = null
for (const candidate of urlCandidates) {
  try {
    const u = new URL(candidate)
    const c = mintCookie(u.host, credentialsPath)
    if (c === null) continue
    const resp = await fetch(u.origin + '/', {
      headers: { cookie: `${c.name}=${c.value}` },
      signal: AbortSignal.timeout(4000),
    })
    if (resp.status < 500) {
      base = u.origin
      cookie = c
      break
    }
  } catch { /* try next */ }
}
if (base === null || cookie === null) skip('DSH 服务未在监听或无法用登录 cookie 访问，跳过真实浏览器 E2E')

const localBundlePath = join(root, 'lib', 'client.js')
if (!existsSync(localBundlePath)) {
  skip('未找到 lib/client.js，请先运行 npx tsdown && node build.mjs 构建当前工作区')
}
const localBundle = readFileSync(localBundlePath, 'utf8')
console.log(`dsh-agnes-studio 1.4.0 任务提醒 + 视频续查 E2E（${base}，注入本地 lib/client.js）\n`)

// ── 插件组合包预取 / 缓存 ─────────────────────────────────────────────────────
// DSH 的组合脚本（含全部客户端插件）在服务端生成一次可能要几十秒（实测 12–50s），
// 而真实 E2E 会打开多个页面；不缓存的话每次页面加载都要等一次。这里启动前先取
// 一次，之后所有页面共用同一份原始组合包，只替换我们自己的 factory 片段。
const comboCache = new Map()
async function warmCombo() {
  try {
    const home = await fetch(base + '/', {
      headers: { cookie: `${cookie.name}=${cookie.value}` },
      signal: AbortSignal.timeout(20000),
    }).then((r) => r.text())
    const urls = [...home.matchAll(/["']([^"']*plugins\/\?\?[^"']+)["']/g)]
      .map((m) => m[1].replaceAll('&amp;', '&'))
    const entry = urls.find((u) => u.includes('dsh-agnes-studio/client.js'))
    if (entry === undefined) return false
    const comboUrl = new URL(entry, base + '/').toString()
    const started = Date.now()
    const text = await fetch(comboUrl, {
      headers: { cookie: `${cookie.name}=${cookie.value}` },
      signal: AbortSignal.timeout(180000),
    }).then((r) => r.text())
    if (!text.includes('dsh-agnes-studio')) return false
    comboCache.set(comboUrl, text)
    console.log(`  · 已预取插件组合包（${(text.length / 1024 / 1024).toFixed(1)} MB，${((Date.now() - started) / 1000).toFixed(1)}s）`)
    return true
  } catch (error) {
    console.log(`  ! 预取组合包失败（将按需重试）：${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

// ── mock 素材 ────────────────────────────────────────────────────────────────
const IMAGE_DATA_URL = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#22d3ee"/></svg>',
  'utf8',
).toString('base64')
const VIDEO_DATA_URL = 'data:video/mp4;base64,' + Buffer.from('e2e-mock-video', 'utf8').toString('base64')
const VIDEO_ID = 'vid-e2e-1'

/** 每个页面一份 mock 状态（外部厂商请求全在这里被拦截）。 */
function makeMock() {
  return {
    imageDelayMs: 1500,
    imageRequests: 0,
    videoSubmits: 0,
    videoPollMode: 'running',
    proxyRequests: [],
    injectionState: 'pending',
    injectionError: '',
  }
}

const isBundleRequest = (url) => url.includes('/plugins/') && url.includes('??') && url.includes('dsh-agnes-studio/client.js')

/** 注入到页面、在页面脚本之前执行的桩：假 Notification + zh-CN + 清空测试态。 */
function pageInitScript(permission) {
  return `(() => {
    // 只在本次标签页的第一次文档加载时清理业务 localStorage，刷新（场景 B）不能清掉队列。
    try {
      if (sessionStorage.getItem('__e2e_tasks14_init__') !== '1') {
        sessionStorage.setItem('__e2e_tasks14_init__', '1')
        for (const key of [
          'agnes-studio-jobs', 'agnes-studio-history', 'agnes-studio-projects',
          'agnes-studio-custom-models', 'agnes-studio-prompt-history',
          'agnes-panel-mount', 'agnes-panel-size', 'agnes-params-open', 'agnes-task-notify',
        ]) localStorage.removeItem(key)
        localStorage.setItem('agnes-onboarding-dismissed', '1')
      }
    } catch (e) { /* localStorage 不可用不阻塞 */ }
    try {
      Object.defineProperty(navigator, 'language', { configurable: true, get: () => 'zh-CN' })
      Object.defineProperty(navigator, 'languages', { configurable: true, get: () => ['zh-CN', 'zh'] })
    } catch (e) { /* ignore */ }
    window.__notified = []
    class E2ENotification {
      static permission = '${permission}'
      static requestPermission = () => Promise.resolve('${permission}')
      constructor(title, options) {
        const opts = options || {}
        this.title = String(title || '')
        this.body = String(opts.body || '')
        this.tag = opts.tag
        this.silent = opts.silent
        window.__notified.push({ title: this.title, body: this.body, tag: opts.tag, silent: opts.silent, at: Date.now() })
      }
      close() {}
      addEventListener() {}
      removeEventListener() {}
    }
    Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: E2ENotification })
  })()`
}

/** 统一请求拦截：注入本地 bundle；厂商 proxy / 状态 / 落盘走 mock，其余放行。 */
async function handleRequest(request, mock) {
  try {
    const url = request.url()
    const pathname = new URL(url).pathname

    if (!request.isNavigationRequest() && isBundleRequest(url)) {
      try {
        let original = comboCache.get(url)
        if (original === undefined && comboCache.size === 1) original = [...comboCache.values()][0]
        if (original === undefined) {
          original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((r) => r.text())
          comboCache.set(url, original)
        }
        const replaced = replaceAgnesChunk(original, localBundle)
        if (replaced !== null) {
          mock.injectionState = 'injected'
          await request.respond({ status: 200, contentType: 'application/javascript; charset=utf-8', body: replaced })
          return
        }
        mock.injectionError = '未在组合包中找到 dsh-agnes-studio 片段'
      } catch (error) {
        mock.injectionError = error instanceof Error ? error.message : String(error)
      }
    } else if (pathname === '/agnes-studio/api/status') {
      // 防止首用 Key 引导浮层盖住面板（mock 一个「已配置」状态，不触外网）
      await request.respond({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          configured: true,
          source: 'credentials',
          vendors: {
            agnes: { configured: true, source: 'credentials' },
            minimax: { configured: true, source: 'credentials' },
            doubao: { configured: true, source: 'credentials' },
            qwen: { configured: true, source: 'credentials' },
            deepseek: { configured: true, source: 'credentials' },
          },
        }),
      })
      return
    } else if (pathname === '/agnes-studio/api/agent/save') {
      // 不把 data URL 真的写进宿主 dataRoot；客户端按「保存失败」静默回退厂商 URL。
      await request.respond({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ ok: false }),
      })
      return
    } else if (pathname === '/agnes-studio/api/proxy' && request.method() === 'POST') {
      let body = {}
      try { body = JSON.parse(request.postData() || '{}') } catch { body = {} }
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
      mock.proxyRequests.push({ endpoint, method: body.method || 'POST', at: Date.now() })

      if (endpoint === '/v1/images/generations') {
        mock.imageRequests += 1
        await sleep(mock.imageDelayMs)
        await request.respond({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ data: [{ url: IMAGE_DATA_URL }] }),
        })
        return
      }
      if (endpoint === '/v1/videos') {
        mock.videoSubmits += 1
        await request.respond({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ video_id: VIDEO_ID, task_id: VIDEO_ID }),
        })
        return
      }
      if (endpoint.startsWith('/agnesapi?')) {
        await sleep(120)
        const payload = mock.videoPollMode === 'completed'
          ? { status: 'completed', url: VIDEO_DATA_URL, progress: 100 }
          : { status: 'running', progress: 30 }
        await request.respond({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify(payload),
        })
        return
      }
      // 其它代理端点：给一个可读错误，避免把真实外部请求放出去。
      await request.respond({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: `E2E mock 未预期的代理端点：${endpoint}` }),
      })
      return
    }
  } catch { /* 请求已被页面取消 / 页面关闭：忽略 */ }
  try { await request.continue() } catch { /* page closed */ }
}

/** 新建页面：先装 init script + 请求拦截，再导航。 */
async function createPage(browser, mock, permission) {
  const page = await browser.newPage()
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.evaluateOnNewDocument(pageInitScript(permission))
  await page.setRequestInterception(true)
  page.on('request', (request) => { void handleRequest(request, mock) })
  return { page, pageErrors }
}

// ── 面板 / 队列 DOM 辅助 ─────────────────────────────────────────────────────
const waitPanelOpen = async (page, timeout = 15000) => {
  await page.waitForFunction(() => {
    const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    if (root === null) return false
    const rect = root.getBoundingClientRect()
    const cs = getComputedStyle(root)
    return rect.width > 100 && rect.height > 100 && cs.display !== 'none' && cs.visibility !== 'hidden'
  }, { timeout })
}
const waitPanelClosed = async (page, timeout = 8000) => {
  await page.waitForFunction(() => {
    const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    if (root === null) return true
    const rect = root.getBoundingClientRect()
    return rect.width === 0 || rect.height === 0 || getComputedStyle(root).display === 'none'
  }, { timeout })
}
const panelVisible = (page) => page.evaluate(() => {
  const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  if (root === null) return false
  const rect = root.getBoundingClientRect()
  const cs = getComputedStyle(root)
  return rect.width > 100 && rect.height > 100 && cs.display !== 'none' && cs.visibility !== 'hidden'
})
const openPanel = async (page) => {
  await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
  await page.click('[data-dsh-agnes-studio-entry]')
  await waitPanelOpen(page)
}
const closePanel = async (page) => {
  await page.click('.agnes-titlebar-btn')
  await waitPanelClosed(page)
}
const getJobs = (page) => page.evaluate(() => {
  try { return JSON.parse(localStorage.getItem('agnes-studio-jobs') || '[]') } catch { return [] }
})
const getNotified = (page) => page.evaluate(() => Array.isArray(window.__notified) ? window.__notified : [])
const selectTab = async (page, tab) => {
  const clicked = await page.evaluate((id) => {
    const el = document.querySelector(`.agnes-rail-item[data-tab="${id}"]`) ?? document.querySelector(`[data-tab="${id}"]`)
    if (el === null) return false
    el.click()
    return true
  }, tab)
  if (!clicked) throw new Error(`找不到页签按钮：${tab}`)
  await page.waitForFunction((id) => {
    const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    return root !== null && root.getAttribute('data-ag-tab') === id
  }, { timeout: 6000 }, tab)
}
const typePrompt = async (page, text) => {
  const handle = await page.waitForSelector('.agnes-textarea', { visible: true, timeout: 8000 })
  await handle.click()
  await handle.type(text, { delay: 5 })
  await sleep(150)
}
const clickGenerate = async (page) => {
  const info = await page.evaluate(() => {
    const btn = document.querySelector('.agnes-dock-go')
    if (btn === null) return { ok: false, reason: '找不到 .agnes-dock-go' }
    if (btn.disabled) return { ok: false, reason: '生成按钮被禁用：' + (btn.title || '') }
    btn.click()
    return { ok: true }
  })
  if (!info.ok) throw new Error(info.reason)
}

// 组合包预取（第一次慢，后面页面共用缓存）
const cacheWarmed = await warmCombo()
if (!cacheWarmed) console.log('  · 组合包预取未成功，首个页面加载时会按需获取（可能较慢）')

// ═════════════════════════════════════════════════════════════════════════════
const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required'],
  defaultViewport: { width: 1280, height: 800 },
})

try {
  const host = new URL(base).hostname
  await browser.setCookie({ name: cookie.name, value: cookie.value, domain: host, path: '/', httpOnly: true })

  // ──────────────────────────────────────────────────────────────────────────
  // 场景 A：长任务完成提醒（A10）
  // ──────────────────────────────────────────────────────────────────────────
  console.log('── 场景 A：长任务完成提醒（A10）───────────────────────────────────')
  {
    const mock = makeMock()
    mock.imageDelayMs = 3000
    const { page, pageErrors } = await createPage(browser, mock, 'granted')
    try {
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
      check('本地构建已注入（组合包替换）', mock.injectionState === 'injected', mock.injectionError || mock.injectionState)

      await page.click('[data-dsh-agnes-studio-entry]')
      await waitPanelOpen(page)
      check('打开面板后生图页可用（输入框 + 生成按钮）', await page.evaluate(() => {
        const ta = document.querySelector('.agnes-textarea')
        const btn = document.querySelector('.agnes-dock-go')
        const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
        return ta !== null && btn !== null && root !== null && root.getAttribute('data-ag-tab') === 'image'
      }))

      await typePrompt(page, 'E2E 提醒测试：雨夜霓虹街道上的橘猫侦探')
      await clickGenerate(page)
      await waitFor(async () => (await getJobs(page)).length === 1, { label: '第一次入队' })
      const afterFirst = await getJobs(page)
      check('点「生成」后队列立即出现任务（running/queued）',
        afterFirst.length === 1 && ['running', 'queued'].includes(afterFirst[0].status),
        `status=${afterFirst[0]?.status}`)

      // 运行中再点一次 → 应进入排队（不并发），用于验证「运行中 / 排队中不提醒」
      await clickGenerate(page)
      await waitFor(async () => (await getJobs(page)).length === 2, { label: '第二次入队' })
      const afterSecond = await getJobs(page)
      check('再点一次「生成」进入排队（串行执行，第 2 条 queued）',
        afterSecond.length === 2 && afterSecond.some((j) => j.status === 'running') && afterSecond.some((j) => j.status === 'queued'),
        afterSecond.map((j) => j.status).join(','))

      await closePanel(page)
      check('关闭面板后面板不可见，队列仍在后台执行',
        (await panelVisible(page)) === false
        && (await getJobs(page)).some((j) => j.status === 'running' || j.status === 'queued'))

      // 两个任务各 3s，此刻第一条还在 mock 延迟里：排队/运行都不该提醒
      await sleep(400)
      const earlyNotified = await getNotified(page)
      check('运行中 / 排队中不提前提醒', earlyNotified.length === 0, `已提醒 ${earlyNotified.length} 条`)

      await waitFor(async () => {
        const jobs = await getJobs(page)
        return jobs.length === 2 && jobs.every((j) => j.status === 'done')
      }, { timeout: 20000, label: '两个图片任务都完成' })
      await sleep(400)
      const notified = await getNotified(page)
      check('面板关闭时任务完成 → 触发 Notification（2 个任务各 1 条）',
        notified.length === 2, `收到 ${notified.length} 条：${JSON.stringify(notified).slice(0, 300)}`)
      check('通知标题是完成类、正文含任务类型（图片任务）',
        notified.length > 0
        && notified.every((n) => /完成|complete/i.test(n.title))
        && notified.every((n) => /图片任务|Image task/i.test(n.body)),
        JSON.stringify(notified).slice(0, 300))
      check('通知携带任务摘要（提示词前缀）',
        notified.length > 0 && notified.every((n) => /E2E 提醒测试/.test(n.body)),
        JSON.stringify(notified).slice(0, 300))
      const history = await page.evaluate(() => {
        try { return JSON.parse(localStorage.getItem('agnes-studio-history') || '[]') } catch { return [] }
      })
      check('任务结果已写入生成历史（data URL 图片）',
        Array.isArray(history) && history.some((h) => typeof h.url === 'string' && h.url.startsWith('data:image/svg+xml')),
        `history=${Array.isArray(history) ? history.length : 'n/a'}`)

      // ── 面板打开时完成不打扰 ──
      await page.evaluate(() => { window.__notified = [] })
      await openPanel(page)
      mock.imageDelayMs = 700
      await typePrompt(page, 'E2E 面板打开时完成')
      await clickGenerate(page)
      await waitFor(async () => {
        const jobs = await getJobs(page)
        return jobs.length === 3 && jobs[2].status === 'done'
      }, { timeout: 12000, label: '面板打开时的任务完成' })
      await sleep(400)
      const openNotified = await getNotified(page)
      check('面板打开时任务完成不打扰（不触发 Notification）',
        openNotified.length === 0 && (await panelVisible(page)) === true,
        `收到 ${openNotified.length} 条`)

      check('场景 A（granted）全程无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
    } catch (error) {
      check('场景 A（granted）执行未抛异常', false, error instanceof Error ? error.message : String(error))
    } finally {
      await page.close().catch(() => {})
    }
  }

  // ── 场景 A 回退路径：Notification 权限 denied → 标题角标 ──
  {
    const mock = makeMock()
    mock.imageDelayMs = 900
    const { page, pageErrors } = await createPage(browser, mock, 'denied')
    try {
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
      await page.click('[data-dsh-agnes-studio-entry]')
      await waitPanelOpen(page)
      const titleBase = await page.title()
      await typePrompt(page, 'E2E 标题角标回退测试')
      await clickGenerate(page)
      await waitFor(async () => (await getJobs(page)).length === 1 && (await getJobs(page))[0].status === 'running',
        { label: '标题角标回退任务开始运行' })
      await closePanel(page)
      await waitFor(async () => (await getJobs(page))[0]?.status === 'done',
        { timeout: 12000, label: '标题角标回退任务完成' })
      await waitFor(async () => (await page.title()).startsWith('✓'),
        { timeout: 4000, label: '标题出现 ✓ 前缀' })
      const deniedNotified = await getNotified(page)
      check('Notification 权限 denied 时不调用构造函数', deniedNotified.length === 0, `收到 ${deniedNotified.length} 条`)
      check('完成时回退到 document.title 角标（✓ 前缀）',
        (await page.title()).startsWith('✓'), `title=${await page.title()}`)

      await openPanel(page)
      await waitFor(async () => !(await page.title()).startsWith('✓'),
        { timeout: 4000, label: '打开面板后标题角标清除' })
      check('重新打开面板后标题角标清除',
        !(await page.title()).startsWith('✓') && (await page.title()) === titleBase,
        `title=${await page.title()} / base=${titleBase}`)
      check('场景 A（denied）全程无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
    } catch (error) {
      check('场景 A（denied）执行未抛异常', false, error instanceof Error ? error.message : String(error))
    } finally {
      await page.close().catch(() => {})
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 场景 B：视频任务刷新后「继续查询」（A9）
  // ──────────────────────────────────────────────────────────────────────────
  console.log('\n── 场景 B：视频任务刷新后续查（A9）───────────────────────────────')
  {
    const mock = makeMock()
    mock.videoPollMode = 'running'
    const { page, pageErrors } = await createPage(browser, mock, 'granted')
    try {
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
      await page.click('[data-dsh-agnes-studio-entry]')
      await waitPanelOpen(page)
      await selectTab(page, 'video')
      check('切到生视频页（data-ag-tab="video"）', await page.evaluate(() =>
        document.querySelector('.agnes-root[data-dsh-agnes-studio]')?.getAttribute('data-ag-tab') === 'video'))

      await typePrompt(page, 'E2E 视频续查测试：雨后的未来城市街道，银色跑车缓慢驶过')
      await clickGenerate(page)
      await waitFor(async () => {
        const job = (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)
        return job !== undefined && job.kind === 'video' && job.status === 'running'
      }, { timeout: 8000, label: '视频任务提交并保存 remoteId' })
      const submitted = (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)
      check('提交成功即保存 remoteId / providerModel 并落盘',
        submitted?.remoteId === VIDEO_ID && submitted?.providerModel === 'agnes-video-2.5-flash',
        JSON.stringify({ remoteId: submitted?.remoteId, providerModel: submitted?.providerModel }))
      check('只提交了一次 /v1/videos', mock.videoSubmits === 1, `submits=${mock.videoSubmits}`)

      // 等第一轮 /agnesapi? 轮询回来（running），确认任务仍在平台侧生成
      await waitFor(() => mock.proxyRequests.some((r) => r.endpoint.startsWith('/agnesapi?')),
        { timeout: 8000, label: '第一次 /agnesapi? 轮询' })
      check('生成中按 remoteId 轮询 /agnesapi?（返回 running）',
        mock.videoPollMode === 'running' && (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)?.status === 'running')

      // ── 刷新页面 ──
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 120000 })
      check('刷新后本地构建仍注入', mock.injectionState === 'injected', mock.injectionError || mock.injectionState)
      await page.click('[data-dsh-agnes-studio-entry]')
      await waitPanelOpen(page)

      const requestsAfterReload = mock.proxyRequests.length
      await sleep(700)
      check('刷新后不自动续查 / 不自动轮询（面板打开 0.7s 内无新 proxy 请求）',
        mock.proxyRequests.length === requestsAfterReload,
        `新增 ${mock.proxyRequests.length - requestsAfterReload} 条`)

      await page.waitForSelector('.agnes-queue-chip', { timeout: 8000 })
      const chipText = await page.$eval('.agnes-queue-chip', (el) => el.textContent || '')
      check('队列徽标显示待处理（1 待处理）', /待处理/.test(chipText), chipText)

      await page.click('.agnes-queue-chip')
      await page.waitForSelector('.agnes-queue-pop', { timeout: 5000 })
      const rowInfo = await page.evaluate(() => {
        const pop = document.querySelector('.agnes-queue-pop')
        if (pop === null) return null
        const rows = [...pop.querySelectorAll('.agnes-queue-row')]
        return rows.map((row) => ({
          cls: row.className,
          text: row.textContent || '',
          buttons: [...row.querySelectorAll('button')].map((b) => (b.textContent || '').trim()),
        }))
      })
      const videoRow = rowInfo?.find((r) => /s-interrupted/.test(r.cls))
      check('刷新后任务显示为「已中断」',
        videoRow !== undefined && /已中断/.test(videoRow.text),
        JSON.stringify(rowInfo))
      check('队列抽屉出现「继续查询」按钮',
        videoRow !== undefined && videoRow.buttons.some((b) => /继续查询|Resume polling/.test(b)),
        JSON.stringify(videoRow?.buttons))
      check('刷新后不被误判为完成（localStorage 仍保留 remoteId）',
        (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)?.status !== 'done')

      const clickResume = async () => {
        const clicked = await page.evaluate(() => {
          const btn = [...document.querySelectorAll('.agnes-queue-pop .agnes-queue-row button')]
            .find((b) => /继续查询|Resume polling/.test((b.textContent || '')))
          if (btn === undefined) return false
          btn.click()
          return true
        })
        if (!clicked) throw new Error('找不到「继续查询」按钮')
      }

      const resumeStartIndex = mock.proxyRequests.length
      const pollsBefore = mock.proxyRequests.filter((r) => r.endpoint.startsWith('/agnesapi?')).length
      // 第一次续查：平台仍 running → 任务保持 running，可再次续查
      await clickResume()
      await waitFor(() => mock.proxyRequests.slice(resumeStartIndex).some((r) => r.endpoint.startsWith('/agnesapi?')),
        { timeout: 6000, label: '继续查询发出 /agnesapi? 轮询' })
      // 注意：刷新后 localStorage 里仍是 running（loadJobs 只在内存里改成 interrupted），
      // 所以不能只等 status==='running'；要等这次续查的 progress=30 真正回写，
      // 否则可能在第一轮轮询还没返回时就切到 completed，把两轮续查合并成一轮。
      await waitFor(async () => {
        const job = (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)
        return job?.status === 'running' && job?.progress === 30
      }, { timeout: 6000, label: '续查 running 后任务保持 running 且进度为 30' })
      await sleep(150)
      const runningJob = (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)
      check('续查返回 running → 任务保持运行中且进度为 30，可再次续查',
        runningJob?.status === 'running' && runningJob?.progress === 30,
        JSON.stringify({ status: runningJob?.status, progress: runningJob?.progress }))
      check('续查 running 期间没有新的 /v1/videos 提交',
        mock.videoSubmits === 1, `submits=${mock.videoSubmits}`)

      // 第二次续查：平台完成 → done + resultUrl
      mock.videoPollMode = 'completed'
      await clickResume()
      await waitFor(async () => (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)?.status === 'done',
        { timeout: 8000, label: '续查 completed 后任务完成' })
      const doneJob = (await getJobs(page)).find((j) => j.remoteId === VIDEO_ID)
      check('续查返回 completed → 任务 done，resultUrl 为成片地址',
        doneJob?.status === 'done' && doneJob?.resultUrl === VIDEO_DATA_URL && doneJob?.progress === 100,
        JSON.stringify({ status: doneJob?.status, resultUrl: doneJob?.resultUrl?.slice(0, 40), progress: doneJob?.progress }))
      const newEndpoints = mock.proxyRequests.slice(resumeStartIndex).map((r) => r.endpoint)
      check('两次续查期间只出现 /agnesapi? 轮询（没有 /v1/videos）',
        newEndpoints.length > 0
        && newEndpoints.every((ep) => ep.startsWith('/agnesapi?'))
        && mock.videoSubmits === 1,
        `endpoints=${JSON.stringify(newEndpoints)} submits=${mock.videoSubmits}`)
      check('续查期间至少有 2 次 /agnesapi? 轮询（running + completed）',
        mock.proxyRequests.filter((r) => r.endpoint.startsWith('/agnesapi?')).length - pollsBefore >= 2,
        `polls=${mock.proxyRequests.filter((r) => r.endpoint.startsWith('/agnesapi?')).length - pollsBefore}`)

      // 完成后队列徽标消失（没有运行/排队/待处理任务）
      await waitFor(async () => (await page.$('.agnes-queue-chip')) === null,
        { timeout: 4000, label: '完成后队列徽标消失' })
      check('完成后队列徽标消失（UI 反映任务已结束）', (await page.$('.agnes-queue-chip')) === null)

      check('场景 B 全程无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
    } catch (error) {
      check('场景 B 执行未抛异常', false, error instanceof Error ? error.message : String(error))
    } finally {
      await page.close().catch(() => {})
    }
  }
} catch (error) {
  check('E2E 执行未抛异常', false, error instanceof Error ? error.message : String(error))
} finally {
  await browser.close().catch(() => {})
}

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
