#!/usr/bin/env node
/**
 * 1.4.0 · A2 真实浏览器 E2E（headless Chromium / Puppeteer）。
 *
 * 验证全链路：入口连续点击 → 面板可见 → 切到其他 main 面板（骰子大作战）→
 * 回入口 → 停靠 → 关闭（回对话）→ 再点侧栏图标重开（不卡 display:none）→
 * 刷新页面仍在停靠态且正常显示；全程不得有 pageerror。
 *
 * 默认把本仓库刚构建的 `lib/client.js` 注入到 DSH 的插件组合包里（只替换我们
 * 自己的 factory 片段，不改磁盘上的 profile、不重启 DSH）——这样才能测到当前
 * 工作区的代码。传 `--live` 则直接测已安装版本。
 *
 * 自动跳过（exit 0 并打印 SKIP: 原因）：没有 puppeteer-core / 没有可用 Chromium /
 * 没有登录凭据 / DSH 没在监听。可用环境变量覆盖：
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

const useLocal = !process.argv.includes('--live')
const localBundlePath = join(root, 'lib', 'client.js')
const localBundle = useLocal && existsSync(localBundlePath) ? readFileSync(localBundlePath, 'utf8') : ''
if (useLocal && localBundle === '') {
  console.log('  ! lib/client.js 不存在，将测试已安装版本（先运行 npx tsdown && node build.mjs 可注入本地构建）')
}
console.log(`dsh-agnes-studio 1.4.0 面板壳 E2E（${base}${localBundle !== '' ? '，注入本地 lib/client.js' : '，已安装版本'}）\n`)

const browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  defaultViewport: { width: 1280, height: 800 },
})
const page = await browser.newPage()
const pageErrors = []
page.on('pageerror', (error) => pageErrors.push(String(error)))

let injectionState = localBundle === '' ? 'off' : 'pending'
let injectionError = ''
try {
  const host = new URL(base).hostname
  await browser.setCookie({ name: cookie.name, value: cookie.value, domain: host, path: '/', httpOnly: true })

  if (localBundle !== '') {
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      void (async () => {
        try {
          const url = request.url()
          if (request.isNavigationRequest() === false && url.includes('/plugins/')
            && url.includes('??') && url.includes('dsh-agnes-studio/client.js')) {
            const original = await fetch(url, { headers: { cookie: `${cookie.name}=${cookie.value}` } }).then((r) => r.text())
            const replaced = replaceAgnesChunk(original, localBundle)
            if (replaced !== null) {
              injectionState = 'injected'
              await request.respond({ status: 200, contentType: 'application/javascript; charset=utf-8', body: replaced })
              return
            }
            injectionError = '未在组合包中找到 dsh-agnes-studio 片段'
          }
        } catch (error) {
          injectionError = error instanceof Error ? error.message : String(error)
        }
        try { await request.continue() } catch { /* page closed */ }
      })()
    })
  }

  await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
  const waitPanelOpen = async (timeout = 10000) => {
    await page.waitForFunction(() => {
      const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
      if (root === null) return false
      const rect = root.getBoundingClientRect()
      const cs = getComputedStyle(root)
      return rect.width > 100 && rect.height > 100 && cs.display !== 'none' && cs.visibility !== 'hidden'
    }, { timeout })
  }
  const waitPanelClosed = async (timeout = 8000) => {
    await page.waitForFunction(() => {
      const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
      if (root === null) return true
      const rect = root.getBoundingClientRect()
      return rect.width === 0 || rect.height === 0 || getComputedStyle(root).display === 'none'
    }, { timeout })
  }
  const panelVisible = () => page.evaluate(() => {
    const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    if (root === null) return false
    const rect = root.getBoundingClientRect()
    const cs = getComputedStyle(root)
    return rect.width > 100 && rect.height > 100 && cs.display !== 'none' && cs.visibility !== 'hidden'
  })

  // ── 0. 入口就位 ───────────────────────────────────────────────────────
  await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 60000 })
  if (localBundle !== '') {
    check(`本地构建已注入（${injectionState === 'injected' ? '替换组合包片段' : injectionState}${injectionError ? '：' + injectionError : ''}）`,
      injectionState === 'injected', injectionError || injectionState)
  }

  // ── 1. 连续点击入口不会打不开（3 次 = 奇数次，最终应打开）────────────────
  for (let i = 0; i < 3; i += 1) {
    await page.click('[data-dsh-agnes-studio-entry]')
    await new Promise((resolve) => setTimeout(resolve, 140))
  }
  check('连续点击入口 3 次后面板仍能打开', await panelVisible().catch(() => false) === true)
  await waitPanelOpen().catch(() => {})

  // ── 2. 切到其他 main 面板（骰子大作战）→ 回入口 ───────────────────────
  const hasDice = await page.$('.dsh-dicegame-entry') !== null
  if (hasDice) {
    await page.click('.dsh-dicegame-entry')
    await new Promise((resolve) => setTimeout(resolve, 900))
    const closedAfterDice = !(await panelVisible())
    if (!closedAfterDice) {
      // 骰子大作战若是纯浮层兄弟插件，会派发 dsh-panel-activate；没关说明它没接管，
      // 这里手动用入口关掉，避免把下一步的「打开」误测成双击切换。
      await page.click('[data-dsh-agnes-studio-entry]')
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    check('切到其他 main 面板（骰子大作战）后影视工具收起', closedAfterDice === true)
    await page.waitForSelector('[data-dsh-agnes-studio-entry]', { timeout: 5000 }).catch(() => {})
    const entryNow = await page.$('[data-dsh-agnes-studio-entry]')
    if (entryNow !== null) {
      await page.click('[data-dsh-agnes-studio-entry]')
      await waitPanelOpen().catch(() => {})
      check('从其他 main 面板返回点入口，影视工具正常显示（不卡旧选中态）', await panelVisible() === true)
    } else {
      const clickedIcon = await page.evaluate(() => {
        const icon = document.querySelector('[data-dsh-agnes-panel-icon]')
        const btn = icon?.closest('button') ?? icon?.parentElement
        if (btn === undefined || btn === null) return false
        btn.click()
        return true
      })
      if (clickedIcon) await waitPanelOpen().catch(() => {})
      check('从其他 main 面板返回点侧栏图标，影视工具正常显示', clickedIcon && await panelVisible() === true)
    }
  } else {
    console.log('  · 未发现骰子大作战入口，跳过「其他 main 面板」子步骤')
  }

  // ── 3. 停靠 ───────────────────────────────────────────────────────────
  await page.waitForSelector('.agnes-mount-toggle', { timeout: 5000 })
  await page.click('.agnes-mount-toggle')
  await page.waitForFunction(() => {
    const cont = document.querySelector('[data-dsh-agnes-studio-container]')
    const anchor = document.querySelector('[data-agnes-dock-anchor]')
    return cont !== null && cont.getAttribute('data-ag-dock') === 'main'
      && getComputedStyle(cont).display !== 'none' && anchor !== null
  }, { timeout: 8000 })
  await new Promise((resolve) => setTimeout(resolve, 700))
  check('切到停靠态：停靠页锚点与面板容器都可见（display 不是 none）', await page.evaluate(() => {
    const cont = document.querySelector('[data-dsh-agnes-studio-container]')
    const anchor = document.querySelector('[data-agnes-dock-anchor]')
    return cont !== null && cont.getAttribute('data-ag-dock') === 'main'
      && getComputedStyle(cont).display !== 'none' && anchor !== null
  }) === true)

  // ── 4. 关闭停靠页（回对话）────────────────────────────────────────────
  await page.click('.agnes-titlebar-btn')
  await page.waitForFunction(() => document.querySelector('.agnes-root[data-dsh-agnes-studio]') === null, { timeout: 6000 })
  check('关闭停靠页后面板收起（回对话）', await panelVisible() === false)

  // ── 5. 再点入口（停靠态的官方侧栏图标）重新打开，不卡 display:none ────────
  const reopened = await page.evaluate(() => {
    const icon = document.querySelector('[data-dsh-agnes-panel-icon]')
    const btn = icon?.closest('button') ?? icon?.parentElement
    if (btn !== undefined && btn !== null) {
      btn.click()
      return 'dock-icon'
    }
    const entry = document.querySelector('[data-dsh-agnes-studio-entry]')
    if (entry !== null) {
      entry.click()
      return 'imperative-entry'
    }
    return null
  })
  await waitPanelOpen().catch(() => {})
  check('停靠页关闭后再点入口能重新打开（不卡 display:none）',
    reopened !== null && await panelVisible() === true)
  await page.waitForFunction(() => {
    const cont = document.querySelector('[data-dsh-agnes-studio-container]')
    return cont !== null && getComputedStyle(cont).display !== 'none' && cont.getAttribute('data-ag-dock') === 'main'
  }, { timeout: 6000 }).catch(() => {})
  check('重开的停靠面板容器 display 可见且仍是停靠壳', await page.evaluate(() => {
    const cont = document.querySelector('[data-dsh-agnes-studio-container]')
    return cont !== null && getComputedStyle(cont).display !== 'none' && cont.getAttribute('data-ag-dock') === 'main'
  }) === true)

  // ── 6. 刷新页面落在停靠态能正常显示 ────────────────────────────────────
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-dsh-agnes-panel-icon]', { timeout: 60000 }).catch(() => {})
  await waitPanelOpen(15000).catch(() => {})
  check('刷新页面落在停靠态：停靠页与面板正常显示', await page.evaluate(() => {
    const root = document.querySelector('.agnes-root[data-dsh-agnes-studio]')
    const cont = document.querySelector('[data-dsh-agnes-studio-container]')
    const anchor = document.querySelector('[data-agnes-dock-anchor]')
    if (root === null || cont === null || anchor === null) return false
    const rect = root.getBoundingClientRect()
    return rect.width > 100 && rect.height > 100
      && getComputedStyle(cont).display !== 'none' && cont.getAttribute('data-ag-dock') === 'main'
  }) === true)

  // ── 7. 全程无 pageerror ────────────────────────────────────────────────
  check('全链路无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  if (pageErrors.length > 0) console.log('    pageerrors:', pageErrors)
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
