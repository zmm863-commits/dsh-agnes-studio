#!/usr/bin/env node
/**
 * 1.9.0 · Linux 一键安装流程真实浏览器 E2E（注入本地 lib/client.js，不修改 profile、不重启 DSH）。
 * 覆盖：
 *   A. Linux 状态：三平台（NVIDIA / Intel / CPU）、本机检测 CPU、CPU 为默认选中、推荐 SD1.5 + LCM、
 *      GitHub / Gitee 可点击链接、无 7z 手动行、按钮文案为「Python + ComfyUI + 推荐模型」
 *   B. 一键准备（CPU + SD1.5 + LCM）：阶段（download-python → install-runtime → done）、进度条、
 *      完成提示、安装目录 / 运行状态、已安装徽标
 *   C. 生图页自动选中 comfyui:local-sd15-lcm、本地标签、默认 512×512
 *   D. 截图 37-localgen-linux.png；全程无 pageerror
 * 宿主接口均 mock，不触网、不产生费用、不需要真 GPU / ComfyUI。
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
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${ok || !detail ? '' : ' — ' + String(detail).slice(0, 420)}`)
  if (!ok) failures.push(label)
}
const clone = (v) => JSON.parse(JSON.stringify(v))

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

// ── mock 状态（Linux / CPU / SD1.5 + LCM）──────────────────────────────────────
const mock = { portable: null, runtime: null, comfy: { baseUrl: '', checkpoint: '' }, job: null, sd15Installed: false }
const calls = { prepare: [], stop: 0, start: 0, models: 0 }
const MB = 1024 * 1024
const INSTALL_ROOT = '/dsh/agnes-studio/localgen/install'
const CFG = '/dsh/agnes-studio/localgen/config.json'
function presets() {
  return [
    {
      id: 'flux2-klein-4b', modelId: 'comfyui:local-flux2-klein-4b', title: 'FLUX.2 Klein 4B', modelLabel: 'FLUX.2 Klein 4B（4 步）',
      workflow: 'flux2-klein-4b', recommendedFor: ['nvidia'], steps: 4, cfg: 1, baseSize: '1024x1024',
      vramHint: '约 13GB 显存（官方建议 RTX 3090 / 4070 及以上）；核显不推荐', downloadSizeMB: 15385,
      license: 'Apache-2.0（可商用）', licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
      notes: 'Black Forest Labs 2026-10 发布，官方称是 FLUX 系列最快：4 步、1024×1024、支持文生图与多参考编辑（本插件当前接文生图）。下载约 15.4GB，解压后占磁盘约 16GB；生成时约 13GB 显存。',
      links: [
        { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B' },
        { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B' },
        { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/diffusion_models/flux-2-klein-4b.safetensors' },
      ],
      files: [{ folder: 'diffusion_models', name: 'flux-2-klein-4b.safetensors', sizeMB: 7392 }, { folder: 'text_encoders', name: 'qwen_3_4b.safetensors', sizeMB: 7672.3 }, { folder: 'vae', name: 'flux2-vae.safetensors', sizeMB: 320.6 }],
      installed: false,
    },
    {
      id: 'sd15-lcm', modelId: 'comfyui:local-sd15-lcm', title: 'SD1.5 + LCM LoRA', modelLabel: 'SD1.5 + LCM（4 步）',
      workflow: 'sd15-lcm', recommendedFor: ['intel', 'cpu'], steps: 4, cfg: 1.5, baseSize: '512x512',
      vramHint: '约 2.2GB；核显共享内存 / 8GB 内存起即可，速度比新模型慢但稳定能出图', downloadSizeMB: 2163,
      license: 'CreativeML OpenRAIL-M（SD1.5）+ MIT（LCM LoRA）', licenseUrl: 'https://huggingface.co/spaces/CompVis/stable-diffusion-license',
      notes: '核显 / 低显存保底方案：SD1.5 fp16 + LCM LoRA，4 步、512×512；下载约 2.2GB，解压后磁盘约 2.3GB。不是最新模型（2022 基座 + 2023 加速 LoRA），但它是目前核显上最稳、最能出图的组合。',
      links: [
        { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5' },
        { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/stable-diffusion-1.5' },
        { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5/resolve/master/v1-5-pruned-emaonly-fp16.safetensors' },
      ],
      files: [{ folder: 'checkpoints', name: 'v1-5-pruned-emaonly-fp16.safetensors', sizeMB: 2033.9 }, { folder: 'loras', name: 'lcm-lora-sdv1-5.safetensors', sizeMB: 128.4 }],
      installed: mock.sd15Installed,
    },
  ]
}
function platforms() {
  return [
    { id: 'nvidia', label: 'NVIDIA 显卡', packageLabel: 'Linux 一键安装 · CUDA 13 版 PyTorch', downloadSizeMB: 5200, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI', requirements: 'Linux x64（x86_64）+ NVIDIA 显卡与驱动（RTX 20 系及以上，CUDA 13）；自动下载独立 Python 3.12、ComfyUI 源码、PyTorch（CUDA 13 版）与依赖', rootHint: 'ComfyUI', launcher: 'python3', releasePage: 'https://gitee.com/mirrors/ComfyUI', kind: 'linux' },
    { id: 'intel', label: 'Intel 核显', packageLabel: 'Linux 一键安装 · XPU 版 PyTorch', downloadSizeMB: 3800, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI', requirements: 'Linux x64（x86_64）+ Intel Arc 系显卡 / Core Ultra 的 Arc 核显（需较新 Intel GPU 驱动，使用 PyTorch 原生 torch.xpu）；自动下载独立 Python 3.12、ComfyUI 源码、PyTorch（XPU 版）与依赖', rootHint: 'ComfyUI', launcher: 'python3', releasePage: 'https://gitee.com/mirrors/ComfyUI', kind: 'linux' },
    { id: 'cpu', label: 'CPU（无显卡）', packageLabel: 'Linux 一键安装 · CPU 版 PyTorch', downloadSizeMB: 3200, downloadUrl: 'https://github.com/Comfy-Org/ComfyUI', requirements: 'Linux x64（x86_64），无需显卡；自动下载独立 Python 3.12、ComfyUI 源码、PyTorch（CPU 版）与依赖。CPU 出图较慢（SD1.5 512 约几十秒到几分钟一张，视 CPU 核心数）', rootHint: 'ComfyUI', launcher: 'python3', releasePage: 'https://gitee.com/mirrors/ComfyUI', kind: 'linux' },
  ]
}
function stateResponse() {
  return {
    ok: true, windows: false, linux: true, supportedOS: true, detectedPlatform: 'cpu', hardwareDetail: '未检测到 NVIDIA / Intel 显卡，使用 CPU',
    platform: 'cpu', installDir: INSTALL_ROOT, defaultInstallDir: INSTALL_ROOT, port: 8188,
    portable: mock.portable, runtime: mock.runtime, comfy: mock.comfy,
    recommended: { nvidia: 'flux2-klein-4b', intel: 'sd15-lcm', cpu: 'sd15-lcm' },
    platforms: platforms(), presets: presets(), job: mock.job ? clone(mock.job) : null,
    logPath: '/dsh/agnes-studio/localgen/comfyui.log', configPath: CFG,
    linuxInstall: { python: { release: '20261215', version: '3.12.16', sizeMB: 57 }, sources: [{ label: 'Gitee 镜像', url: 'https://gitee.com/mirrors/ComfyUI/repository/archive/master.tar.gz' }], torchIndexes: [{ label: 'SJTU 镜像（CPU）', url: 'https://mirror.sjtu.edu.cn/pytorch-wheels/cpu' }] },
  }
}
function startPrepareJob() {
  const id = 'lg-' + Date.now().toString(36)
  mock.job = { id, kind: 'bootstrap', status: 'running', phase: 'download-python', message: '正在下载独立 Python 3.12（约 57MB，国内镜像）…', platform: 'cpu', presetId: 'sd15-lcm', file: 'Python 3.12', bytes: 20 * MB, totalBytes: 57 * MB, percent: 35 }
  setTimeout(() => {
    if (mock.job?.id !== id) return
    mock.job = { ...mock.job, phase: 'install-runtime', message: '正在安装 PyTorch（CPU 版，首次需下载约 0.5–3GB；SJTU 镜像（CPU））…（已用 12s）', file: 'PyTorch', bytes: undefined, totalBytes: undefined, percent: 62 }
  }, 600)
  setTimeout(() => {
    if (mock.job?.id !== id) return
    mock.portable = { root: INSTALL_ROOT, platform: 'cpu', hasPython: true, kind: 'linux' }
    mock.runtime = { pid: 5210, port: 8188, running: true, reachable: true }
    mock.comfy = { baseUrl: 'http://127.0.0.1:8188', checkpoint: 'v1-5-pruned-emaonly-fp16.safetensors' }
    mock.sd15Installed = true
    mock.job = { ...mock.job, status: 'done', phase: 'done', message: '准备完成：SD1.5 + LCM 已就绪，可以到生图页选「本地 · SD1.5 + LCM（4 步）」出图', percent: 100, bytes: undefined, totalBytes: undefined, file: undefined }
  }, 1500)
  return clone(mock.job)
}

// ── 浏览器 ───────────────────────────────────────────────────────────────────
const browser = await puppeteer.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'], protocolTimeout: 300000 })
const page = await browser.newPage()
await page.setViewport({ width: 1280, height: 735, deviceScaleFactor: 1 })
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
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
      if (url.includes('/agnes-studio/api/localgen/state') && method === 'GET') return send(200, stateResponse())
      if (url.includes('/agnes-studio/api/localgen/prepare') && method === 'POST') {
        const body = JSON.parse(request.postData() || '{}')
        calls.prepare.push(body)
        return send(200, { ok: true, job: startPrepareJob() })
      }
      if (url.includes('/agnes-studio/api/localgen/stop') && method === 'POST') {
        calls.stop += 1; mock.runtime = null
        return send(200, { ok: true, detail: '已停止本地 ComfyUI' })
      }
      if (url.includes('/agnes-studio/api/localgen/start') && method === 'POST') {
        calls.start += 1
        mock.runtime = { pid: 5211, port: 8188, running: true, reachable: true }
        return send(200, { ok: true, detail: 'ComfyUI 已启动（端口 8188）', port: 8188, ready: true })
      }
      if (url.includes('/agnes-studio/api/localgen/logs') && method === 'GET') {
        return send(200, { ok: true, text: 'mock log' })
      }
      if (url.includes('/agnes-studio/api/models') && method === 'GET') {
        calls.models += 1
        const imageModels = { 'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash (推荐)' }
        if (mock.sd15Installed) imageModels['comfyui:local-sd15-lcm'] = '本地 · SD1.5 + LCM（4 步）'
        return send(200, {
          textModels: { 'deepseek-chat': 'DeepSeek Chat' }, imageModels, videoModels: {}, configuredVendors: [], unavailableModels: [],
          imageSizes: ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
          comfyui: { configured: mock.comfy.baseUrl !== '', reachable: mock.runtime?.reachable === true, checkpoints: mock.sd15Installed ? ['v1-5-pruned-emaonly-fp16.safetensors'] : [] },
        })
      }
      if (url.includes('/agnes-studio/api/comfy/config')) {
        if (method === 'GET') return send(200, { ok: true, baseUrl: mock.comfy.baseUrl, checkpoint: mock.comfy.checkpoint, hasToken: false })
        const body = JSON.parse(request.postData() || '{}')
        if (typeof body.baseUrl === 'string' && body.baseUrl !== '') mock.comfy.baseUrl = body.baseUrl
        if (typeof body.checkpoint === 'string') mock.comfy.checkpoint = body.checkpoint
        return send(200, { ok: true, baseUrl: mock.comfy.baseUrl, checkpoint: mock.comfy.checkpoint, hasToken: false })
      }
      if (url.includes('/agnes-studio/api/comfy/status') && method === 'POST') {
        if (mock.runtime?.reachable === true) return send(200, { ok: true, detail: '连接正常（ComfyUI 0.50.0-linux-mock）', version: '0.50.0-linux-mock', devices: [] })
        return send(200, { ok: false, detail: '连接失败：还没有配置 ComfyUI 地址' })
      }
      if (url.includes('/agnes-studio/api/comfy/checkpoints') && method === 'POST') {
        if (mock.runtime?.reachable === true) return send(200, { ok: true, checkpoints: mock.sd15Installed ? ['v1-5-pruned-emaonly-fp16.safetensors'] : [] })
        return send(502, { ok: false, error: '连接失败' })
      }
      if (url.includes('/agnes-studio/api/characters') && method === 'GET') return send(200, { ok: true, characters: [] })
      if (url.includes('/agnes-studio/api/storage/')) return send(200, { ok: true, total: { bytes: 1200, files: 1 }, bySource: [] })
      if (url.includes('/agnes-studio/api/agent/save') && method === 'POST') return send(200, { ok: false })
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
async function click(p, selector) {
  return await p.evaluate((sel) => { const el = document.querySelector(sel); if (el === null) return false; el.click(); return true }, selector)
}

console.log('dsh-agnes-studio 1.9.0 E2E（Linux 一键安装 · CPU + SD1.5 + LCM）\n')
await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 180000 })
await page.waitForSelector('[data-agnes-quick-open]', { timeout: 240000 })
await page.evaluate(() => { document.querySelector('[data-agnes-quick-open]')?.click() })
await waitFor(page, () => {
  const el = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
  return el !== null && el.getBoundingClientRect().width > 100 && getComputedStyle(el).display !== 'none'
}, 8000, 'panel opened')
await sleep(800)
await openTab(page, 'settings')
await page.waitForSelector('[data-agnes-settings-tabs]', { timeout: 15000 })
// 1.9.1：设置页分类为 4 栏；默认显示「模型与密钥」，其余分栏隐藏
const catUi = await page.evaluate(() => {
  const tabs = [...document.querySelectorAll('[data-agnes-settings-tab]')].map(b => ({ id: b.getAttribute('data-agnes-settings-tab'), text: (b.textContent || '').trim(), active: b.classList.contains('active') }))
  const vis = (id) => { const el = document.querySelector(`[data-agnes-settings-panel="${id}"]`); return el !== null && getComputedStyle(el).display !== 'none' }
  return { tabs, models: vis('models'), local: vis('local'), advanced: vis('advanced'), about: vis('about') }
})
check('设置页分类：模型与密钥 / 本地生图 / 高级 / 关于；默认只显示模型与密钥',
  catUi.tabs.length === 4 && catUi.tabs[0].text.includes('模型与密钥') && catUi.tabs[1].text.includes('本地生图') && catUi.tabs[2].text.includes('高级') && catUi.tabs[3].text.includes('关于')
  && catUi.tabs[0].active && catUi.models && !catUi.local && !catUi.advanced && !catUi.about, JSON.stringify(catUi))
// 关于：版本历史可见，本地生图隐藏
await page.evaluate(() => { document.querySelector('[data-agnes-settings-tab="about"]')?.click() })
await sleep(300)
const aboutVis = await page.evaluate(() => ({
  hist: (document.querySelector('[data-ag-release-history]')?.getBoundingClientRect().height || 0) > 0,
  local: (document.querySelector('[data-agnes-localgen-section]')?.getBoundingClientRect().height || 0) > 0,
}))
check('设置页「关于」显示版本历史、隐藏本地生图', aboutVis.hist && !aboutVis.local, JSON.stringify(aboutVis))
// 高级：任务提醒 / 打开耗时 / KEY 池 / 视频模型能力可见，本地生图与版本历史隐藏
await page.evaluate(() => { document.querySelector('[data-agnes-settings-tab="advanced"]')?.click() })
await sleep(300)
const advVis = await page.evaluate(() => ({
  notify: (document.querySelector('[data-ag-task-notify]')?.getBoundingClientRect().height || 0) > 0,
  metrics: (document.querySelector('[data-agnes-settings-advanced-top]')?.getBoundingClientRect().height || 0) > 0,
  local: (document.querySelector('[data-agnes-localgen-section]')?.getBoundingClientRect().height || 0) > 0,
  hist: (document.querySelector('[data-ag-release-history]')?.getBoundingClientRect().height || 0) > 0,
}))
check('设置页「高级」显示任务提醒 / 面板打开耗时，隐藏本地生图与版本历史', advVis.notify && advVis.metrics && !advVis.local && !advVis.hist, JSON.stringify(advVis))
// 本地生图：一键准备与 ComfyUI 手动区可见，模型与密钥隐藏
await page.evaluate(() => { document.querySelector('[data-agnes-settings-tab="local"]')?.click() })
await page.waitForSelector('[data-agnes-localgen-section]', { timeout: 15000 })
const localVis = await page.evaluate(() => ({
  local: (document.querySelector('[data-agnes-localgen-section]')?.getBoundingClientRect().height || 0) > 0,
  comfy: (document.querySelector('[data-agnes-comfy-section]')?.getBoundingClientRect().height || 0) > 0,
  models: (document.querySelector('[data-agnes-settings-panel="models"]')?.getBoundingClientRect().height || 0) > 0,
}))
check('设置页「本地生图」显示 ComfyUI 一键准备，隐藏模型与密钥', localVis.local && localVis.comfy && !localVis.models, JSON.stringify(localVis))
const expUi191 = await page.evaluate(() => {
  const seg = document.querySelector('[data-agnes-localgen-section]')
  const comfy = document.querySelector('[data-agnes-comfy-section]')
  return {
    titleBadge: (seg?.querySelector('.agnes-section-title [data-agnes-experimental]')?.textContent || '').trim(),
    comfyBadge: (comfy?.querySelector('.agnes-section-title [data-agnes-experimental]')?.textContent || '').trim(),
    note: seg?.querySelector('[data-agnes-experimental-note]')?.textContent || '',
  }
})
check('ComfyUI 标注实验性：两处标题徽标 + 实验性说明（未来会继续探索更多本地化实验）', expUi191.titleBadge.includes('实验性') && expUi191.comfyBadge.includes('实验性') && expUi191.note.includes('实验性功能') && expUi191.note.includes('本地化实验'), JSON.stringify(expUi191))

// ── A. Linux / CPU 界面 ──────────────────────────────────────────────────────
const ui0 = await page.evaluate(() => {
  const seg = document.querySelector('[data-agnes-localgen-section]')
  const platforms = [...(seg?.querySelectorAll('[data-agnes-platform]') || [])].map((b) => ({ id: b.getAttribute('data-agnes-platform'), text: (b.textContent || '').trim(), cls: b.className }))
  const det = seg?.querySelector('[data-agnes-detected]')
  const gh = seg?.querySelector('[data-agnes-comfy-download="cpu"]')
  const gitee = seg ? [...seg.querySelectorAll('a')].find((a) => a.getAttribute('href') === 'https://gitee.com/mirrors/ComfyUI') : null
  const cards = [...(seg?.querySelectorAll('[data-agnes-model-preset]') || [])].map((c) => ({ id: c.getAttribute('data-agnes-model-preset'), text: (c.textContent || '').slice(0, 220) }))
  return {
    platforms,
    detected: det ? { id: det.getAttribute('data-agnes-detected'), text: det.textContent || '' } : null,
    gh: gh ? { href: gh.getAttribute('href'), target: gh.getAttribute('target'), text: (gh.textContent || '').trim() } : null,
    gitee: gitee ? gitee.getAttribute('href') : '',
    cards,
    prepare: (seg?.querySelector('[data-agnes-prepare]')?.textContent || ''),
    notWindows: seg?.querySelector('[data-agnes-not-windows]') !== null,
    archiveRow: seg?.querySelector('[data-agnes-archive-file]') !== null,
    note: (seg?.textContent || '').slice(0, 1400),
    firstCard: seg?.querySelector('[data-agnes-model-preset]')?.getAttribute('data-agnes-model-preset') || '',
  }
})
check('Linux 三平台按钮：NVIDIA / Intel / CPU（无显卡）', ui0.platforms.length === 3 && ui0.platforms[0].text.includes('NVIDIA') && ui0.platforms[1].text.includes('Intel') && ui0.platforms[2].text.includes('CPU'), JSON.stringify(ui0.platforms))
check('本机检测到 CPU：显示检测行并默认选中 CPU', ui0.detected?.id === 'cpu' && ui0.detected?.text.includes('本机检测') && ui0.detected?.text.includes('CPU') && ui0.platforms[2].cls.includes('agnes-btn-primary'), JSON.stringify(ui0.detected))
check('Linux 链接可点击：ComfyUI 项目（GitHub）+ 国内镜像（Gitee）', ui0.gh?.href === 'https://github.com/Comfy-Org/ComfyUI' && ui0.gh?.target === '_blank' && ui0.gh?.text.includes('ComfyUI 项目（GitHub）') && ui0.gitee === 'https://gitee.com/mirrors/ComfyUI', JSON.stringify(ui0.gh))
check('Linux 不显示 7z 手动行与非 Windows 提示；按钮文案含 Python', ui0.archiveRow === false && ui0.notWindows === false && ui0.prepare.includes('Python + ComfyUI'), JSON.stringify({ archive: ui0.archiveRow, notWindows: ui0.notWindows, prepare: ui0.prepare }))
check('推荐模型：SD1.5 + LCM 排首位（推荐），FLUX.2 标注 N 卡推荐', ui0.firstCard === 'sd15-lcm' && ui0.cards[0].text.includes('推荐') && ui0.cards[0].text.includes('SD1.5 + LCM') && ui0.cards[1].text.includes('N 卡推荐'), JSON.stringify(ui0.cards.map((c) => c.id + '|' + c.text.slice(0, 100))))
check('说明区出现 Linux 安装说明（独立 Python / 国内源 / 不污染系统 Python）', ui0.note.includes('独立 Python 3.12') && (ui0.note.includes('国内源') || ui0.note.includes('国内镜像')), ui0.note.slice(0, 220))

// ── B. 一键准备（CPU）─────────────────────────────────────────────────────────
await click(page, '[data-agnes-prepare]')
const saw0 = await waitFor(page, () => document.querySelector('[data-agnes-job-phase]')?.getAttribute('data-agnes-job-phase') === 'download-python' && document.querySelector('[data-agnes-job-bar]') !== null, 4000, 'download-python phase')
check('点击一键准备：出现 download-python 阶段与进度条', saw0)
const msg0 = await page.evaluate(() => document.querySelector('[data-agnes-job-phase]')?.textContent || '')
check('进行中显示正在下载独立 Python 3.12', msg0.includes('正在下载独立 Python 3.12'), msg0.slice(0, 160))
check('一键准备请求带 platform=cpu 与推荐预设 sd15-lcm', calls.prepare.length === 1 && calls.prepare[0].platform === 'cpu' && calls.prepare[0].presetId === 'sd15-lcm', JSON.stringify(calls.prepare))
const sawRuntime = await waitFor(page, () => document.querySelector('[data-agnes-job-phase]')?.getAttribute('data-agnes-job-phase') === 'install-runtime', 4000, 'install-runtime phase')
const msg1 = await page.evaluate(() => document.querySelector('[data-agnes-job-phase]')?.textContent || '')
check('进入 install-runtime 阶段并显示 PyTorch 安装说明（CPU / SJTU 镜像）', sawRuntime && msg1.includes('PyTorch') && msg1.includes('CPU') && msg1.includes('SJTU'), msg1.slice(0, 180))
const done = await waitFor(page, () => document.querySelector('[data-agnes-installed="sd15-lcm"]') !== null && document.querySelector('[data-agnes-runtime="ready"]') !== null, 12000, 'linux prepare done')
check('一键准备完成：SD1.5 + LCM 已安装、ComfyUI 就绪', done)
// 完成后 ComfySection 会异步探活（/comfy/status + /comfy/checkpoints），等状态刷新再读
await waitFor(page, () => (document.querySelector('[data-agnes-comfy-status]')?.textContent || '').includes('连接正常'), 4000, 'comfy status refreshed')
const after = await page.evaluate(() => {
  const seg = document.querySelector('[data-agnes-localgen-section]')
  return {
    note: seg?.querySelector('[data-agnes-localgen-note]')?.textContent || '',
    portable: seg?.querySelector('[data-agnes-portable-root]')?.getAttribute('data-agnes-portable-root') || '',
    comfyBase: document.querySelector('[data-agnes-comfy-baseurl]')?.value || '',
    status: document.querySelector('[data-agnes-comfy-status]')?.textContent || '',
    stopBtn: seg?.querySelector('[data-agnes-stop]') !== null,
  }
})
check('完成后显示安装目录 / 地址 / 连接状态 / 停止按钮', after.portable === INSTALL_ROOT && after.comfyBase === 'http://127.0.0.1:8188' && after.status.includes('连接正常') && after.stopBtn, JSON.stringify(after).slice(0, 300))
check('完成提示包含 SD1.5 + LCM 与本地模型入口', after.note.includes('SD1.5 + LCM') && after.note.includes('已就绪'), after.note.slice(0, 160))

// ── C. 生图页自动选中 ─────────────────────────────────────────────────────────
await openTab(page, 'image')
await page.waitForSelector('.agnes-model-select', { timeout: 10000 })
const img = await page.evaluate(() => ({
  value: document.querySelector('.agnes-model-select')?.value || '',
  options: [...document.querySelectorAll('.agnes-model-select option')].map((o) => ({ v: o.value, t: (o.textContent || '').trim() })),
  info: document.querySelector('.agnes-model-info')?.textContent || '',
  hint: document.querySelector('[data-agnes-local-experimental-hint]')?.textContent || '',
  activeSize: document.querySelector('.agnes-size-btn.active')?.textContent || '',
  sizes: [...document.querySelectorAll('.agnes-size-btn')].map((b) => b.textContent),
}))
check('生图页自动选中本地 SD1.5 + LCM 模型', img.value === 'comfyui:local-sd15-lcm' && img.options.some((o) => o.v === 'comfyui:local-sd15-lcm' && o.t.includes('本地 · SD1.5 + LCM')), JSON.stringify({ value: img.value, options: img.options }))
check('显示「本地 · 实验性」标签（不是付费 / 免费）', img.info.includes('本地') && img.info.includes('实验性') && !img.info.includes('付费') && !img.info.includes('免费'), img.info)
check('生图页提示：本地生图为实验性功能 + 未来探索本地化实验 + SD1.5 只认英文', img.hint.includes('实验性功能') && img.hint.includes('本地化实验') && img.hint.includes('只认英文'), img.hint.slice(0, 220))
check('默认尺寸 512×512（CPU / 核显省时间）', img.activeSize.replace('×', 'x') === '512x512' && img.sizes.some((s) => s.replace('×', 'x') === '512x512'), JSON.stringify({ active: img.activeSize, sizes: img.sizes }))

// ── D. 截图 37 ────────────────────────────────────────────────────────────────
await openSettingsLocal(page)
await page.waitForSelector('[data-agnes-localgen-section]', { timeout: 10000 })
await page.evaluate(() => { document.querySelector('[data-agnes-localgen-section]')?.scrollIntoView({ block: 'start' }) })
await sleep(400)
await page.screenshot({ path: OUT + '37-localgen-linux.png' })
console.log('  shot 37-localgen-linux.png')

check('全程无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
console.log('')
await browser.close()
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`)
  process.exit(1)
}
console.log('✅ 1.9.0 Linux E2E 全部通过')
