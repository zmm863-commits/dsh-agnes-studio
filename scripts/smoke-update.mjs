/**
 * Headless smoke test for 1.3.0 W1-A update flow:
 *   1. update check prefers the host pluginManager (listBundles → listVersions) and
 *      falls back to the npm dist-tag only when the service / bundle / registry
 *      update eligibility is missing;
 *   2. POST /agnes-studio/api/update-apply calls updateBundle for the newest stable
 *      version, refuses no-op updates without calling it, is single-flight, and
 *      turns every failure into readable JSON.
 *
 * Only the host's narrow service stubs are used; no network or pnpm process runs.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = pathToFileURL(join(root, 'lib', 'index.js')).href

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio update flow smoke test\n')

let mod
try {
  mod = await import(entry)
} catch (error) {
  console.error('  ❌ host bundle failed to import:', error.message)
  process.exit(1)
}
check('host bundle exports update helpers',
  typeof mod.checkForUpdate === 'function'
  && typeof mod.describeUpdate === 'function'
  && typeof mod.applyUpdate === 'function'
  && typeof mod.currentVersion === 'function',
  JSON.stringify(['checkForUpdate', 'describeUpdate', 'applyUpdate', 'currentVersion'].filter(k => typeof mod[k] !== 'function')))
if (typeof mod.checkForUpdate !== 'function' || typeof mod.describeUpdate !== 'function') process.exit(1)

const current = mod.currentVersion()
const [major] = current.split('.').map(n => Number.parseInt(n, 10) || 0)
const NEXT = `${major + 1}.0.0`
const NEWER = `${major + 1}.1.0`
const PRERELEASE = `${major + 1}.2.0-rc.1`

// ── npm dist-tag endpoint mock ─────────────────────────────────────────
const realFetch = globalThis.fetch
const fetchCalls = []
let npmLatest = null
let npmOffline = false
globalThis.fetch = async (url) => {
  fetchCalls.push(String(url))
  if (npmOffline) throw new Error('模拟离线')
  return {
    ok: true,
    status: 200,
    async text() { return JSON.stringify(npmLatest) },
    async json() { return JSON.parse(JSON.stringify(npmLatest)) },
  }
}

const checkCtx = (pluginManager) => ({
  get(name) { return name === 'pluginManager' ? pluginManager : undefined },
})

// ── 1. pluginManager path: listBundles → listVersions, stable max wins ──
{
  let bundleOptions = null
  let versionArgs = null
  const pm = {
    async listBundles(options) {
      bundleOptions = options
      return [{ name: 'other-bundle', update: 'registry' }, { name: 'dsh-agnes-studio', update: 'registry', version: current }]
    },
    async listVersions(name, options, signal) {
      versionArgs = { name, hasSignal: signal instanceof AbortSignal }
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [
          { version: PRERELEASE, prerelease: true, tags: ['next'], bundle: true },
          { version: NEWER, prerelease: false, tags: ['latest'], bundle: true },
          { version: NEXT, prerelease: false, tags: [], bundle: true },
        ],
        omitted: 0,
      }
    },
    async updateBundle() { throw new Error('updateBundle must not be called by the check') },
  }
  const beforeFetch = fetchCalls.length
  await mod.checkForUpdate(checkCtx(pm))
  const view = mod.describeUpdate()
  check('pluginManager path asks listBundles for this package',
    Array.isArray(bundleOptions?.names) && bundleOptions.names.includes('dsh-agnes-studio'),
    JSON.stringify(bundleOptions))
  check('pluginManager path calls listVersions with the package name + abort signal',
    versionArgs?.name === 'dsh-agnes-studio' && versionArgs?.hasSignal === true,
    JSON.stringify(versionArgs))
  check('pluginManager path never touches npm dist-tags', fetchCalls.length === beforeFetch)
  check('pluginManager path picks the newest strictly greater stable version',
    view.latest === NEWER, JSON.stringify({ latest: view.latest, current: view.current }))
  check('pluginManager path marks the update as one-clickable',
    view.hasUpdate === true && view.canUpdate === true && view.channel === 'registry',
    JSON.stringify({ hasUpdate: view.hasUpdate, canUpdate: view.canUpdate, channel: view.channel }))
  check('pluginManager path updates checkedAt', view.checkedAt > 0)
}

// ── 2. pluginManager path but only prerelease / non-newer versions → no update
{
  const pm = {
    async listBundles() { return [{ name: 'dsh-agnes-studio', update: 'registry' }] },
    async listVersions() {
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [
          { version: PRERELEASE, prerelease: true, tags: ['next'], bundle: true },
          { version: current, prerelease: false, tags: ['latest'], bundle: true },
        ],
        omitted: 0,
      }
    },
    async updateBundle() { throw new Error('must not be called') },
  }
  const beforeFetch = fetchCalls.length
  await mod.checkForUpdate(checkCtx(pm))
  const view = mod.describeUpdate()
  check('prerelease-only listing reports no update',
    view.hasUpdate === false && view.latest === null,
    JSON.stringify({ latest: view.latest, hasUpdate: view.hasUpdate }))
  check('prerelease-only listing keeps the registry channel',
    view.channel === 'registry' && view.canUpdate === true, JSON.stringify({ channel: view.channel, canUpdate: view.canUpdate }))
  check('prerelease-only listing does not fall back to npm', fetchCalls.length === beforeFetch)
}

// ── 3. bundle exists but is not registry-updatable → npm fallback ──────
{
  npmLatest = `${major + 1}.5.0`
  const pm = {
    async listBundles() { return [{ name: 'dsh-agnes-studio', update: 'git' }] },
    async listVersions() { throw new Error('listVersions must not be called for git bundles') },
    async updateBundle() { throw new Error('must not be called') },
  }
  const beforeFetch = fetchCalls.length
  await mod.checkForUpdate(checkCtx(pm))
  const view = mod.describeUpdate()
  check('git bundle falls back to npm dist-tags',
    fetchCalls.length === beforeFetch + 1 && fetchCalls[fetchCalls.length - 1].includes('dist-tags'), JSON.stringify(fetchCalls.slice(beforeFetch)))
  check('npm fallback reports the npm version and channel',
    view.latest === npmLatest && view.hasUpdate === true && view.channel === 'npm' && view.canUpdate === false,
    JSON.stringify({ latest: view.latest, channel: view.channel, canUpdate: view.canUpdate, hasUpdate: view.hasUpdate }))
}

// ── 4. bundle missing → npm fallback ───────────────────────────────────
{
  npmLatest = `${major + 1}.6.0`
  const pm = {
    async listBundles() { return [{ name: 'some-other-plugin', update: 'registry' }] },
    async listVersions() { throw new Error('must not be called when bundle is absent') },
    async updateBundle() { throw new Error('must not be called') },
  }
  const beforeFetch = fetchCalls.length
  await mod.checkForUpdate(checkCtx(pm))
  const view = mod.describeUpdate()
  check('missing bundle falls back to npm dist-tags',
    fetchCalls.length === beforeFetch + 1 && view.latest === npmLatest && view.channel === 'npm',
    JSON.stringify({ fetches: fetchCalls.length - beforeFetch, latest: view.latest, channel: view.channel }))
}

// ── 5. pluginManager service unavailable → npm fallback ────────────────
{
  npmLatest = `${major + 1}.7.0`
  const beforeFetch = fetchCalls.length
  await mod.checkForUpdate(checkCtx(undefined))
  const view = mod.describeUpdate()
  check('missing pluginManager service falls back to npm dist-tags',
    fetchCalls.length === beforeFetch + 1 && view.latest === npmLatest && view.channel === 'npm' && view.canUpdate === false,
    JSON.stringify({ fetches: fetchCalls.length - beforeFetch, latest: view.latest }))
  // 兼容旧签名：不传 ctx 仍然走 npm 老路径
  npmLatest = `${major + 1}.8.0`
  const beforeFetch2 = fetchCalls.length
  await mod.checkForUpdate()
  check('checkForUpdate() without ctx keeps the legacy npm path',
    fetchCalls.length === beforeFetch2 + 1 && mod.describeUpdate().latest === npmLatest)
}

// ── version comparison primitives stay intact ──────────────────────────
check('isNewerVersion stays numeric and stable-only',
  mod.isNewerVersion('1.10.0', '1.9.0') === true
  && mod.isNewerVersion('1.2.0', '1.2.0') === false
  && mod.isNewerVersion('1.2.0-rc.1', '1.2.0') === false)

// ── update-apply route (single apply, swap the optional service per case) ──
const services = { pluginManager: undefined }
const routes = []
const ctx = {
  webServer: {
    getOrigin: () => 'http://127.0.0.1:0',
    register(route) { routes.push(route); return () => {} },
  },
  systemPrompt: { section() { return () => {} } },
  credentials: { resolve: async () => ({ value: 'test-key', source: 'file' }) },
  llm: {
    listProviders: () => [],
    listModels: async () => [],
    resolveModelInfo: async () => ({ inputModalities: ['text'] }),
  },
  effect(fn) {
    const dispose = fn()
    return () => { if (typeof dispose === 'function') dispose() }
  },
  get(name) { return name === 'pluginManager' ? services.pluginManager : undefined },
}
let applyError = null
try { mod.apply(ctx) } catch (error) { applyError = error }
check('apply() runs against the stub context', applyError === null, applyError?.message)
const route = routes.find(r => r.path === '/agnes-studio/api')
check('registers the /agnes-studio/api prefix route', route?.kind === 'prefix' && typeof route?.handler === 'function')
if (route === undefined) {
  console.log(`\nFAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}

const call = async (method, url, payload) => {
  const res = {
    status: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(code, extra) { this.status = code; Object.assign(this.headers, extra ?? {}) },
    end(body) { this.body = body },
  }
  const req = {
    method,
    url,
    headers: {},
    on(event, cb) {
      if (event === 'data' && payload !== undefined) cb(Buffer.from(JSON.stringify(payload), 'utf8'))
      if (event === 'end') cb()
      return this
    },
  }
  try {
    await route.handler(req, res)
  } catch (error) {
    return { status: -1, body: { raw: String(error) }, raw: String(error) }
  }
  let parsed = {}
  try { parsed = JSON.parse(res.body ?? '{}') } catch { parsed = { raw: String(res.body) } }
  return { status: res.status, body: parsed, raw: String(res.body ?? '') }
}

// ── 6. update-apply success ────────────────────────────────────────────
{
  const listCalls = []
  const updateCalls = []
  services.pluginManager = {
    async listBundles() { return [{ name: 'dsh-agnes-studio', update: 'registry' }] },
    async listVersions(name) {
      listCalls.push(name)
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [
          { version: PRERELEASE, prerelease: true, tags: ['next'], bundle: true },
          { version: NEWER, prerelease: false, tags: ['latest'], bundle: true },
        ],
        omitted: 0,
      }
    },
    async updateBundle(name, version, options) {
      updateCalls.push({ name, version, options })
      return {
        from: current,
        to: version,
        step: 'install',
        result: { changed: true, application: 'restart-required', stage: 'install', target: name, restartReason: 'no-hmr' },
      }
    },
  }
  const res = await call('POST', '/agnes-studio/api/update-apply', {})
  check('update-apply succeeds with 200 + ok:true',
    res.status === 200 && res.body.ok === true, JSON.stringify({ status: res.status, body: res.body }))
  check('update-apply updates to the newest stable version (skips prerelease)',
    res.body.to === NEWER && res.body.from === current && listCalls[0] === 'dsh-agnes-studio',
    JSON.stringify({ to: res.body.to, from: res.body.from, listCalls }))
  check('update-apply calls pluginManager.updateBundle exactly once',
    updateCalls.length === 1 && updateCalls[0].name === 'dsh-agnes-studio' && updateCalls[0].version === NEWER,
    JSON.stringify(updateCalls))
  check('update-apply reports restart-required and the restart hint',
    res.body.restartRequired === true && String(res.body.message).includes('需完全重启 DSH'),
    JSON.stringify({ restartRequired: res.body.restartRequired, message: res.body.message }))
  check('successful update clears the stale update badge state',
    mod.describeUpdate().hasUpdate === false, JSON.stringify(mod.describeUpdate()))
}

// ── 7. update-apply: no newer version → 409, updateBundle never called ──
{
  let updateCalls = 0
  services.pluginManager = {
    async listVersions() {
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [{ version: PRERELEASE, prerelease: true, tags: ['next'], bundle: true }],
        omitted: 0,
      }
    },
    async updateBundle() { updateCalls += 1; return { from: current, to: NEWER, step: 'install', result: { application: 'applied' } } },
  }
  const res = await call('POST', '/agnes-studio/api/update-apply', {})
  check('no newer version answers 409 with a readable error',
    res.status === 409 && res.body.ok === false && typeof res.body.error === 'string' && res.body.error.length > 0,
    JSON.stringify({ status: res.status, body: res.body }))
  check('no newer version never calls updateBundle', updateCalls === 0, `calls=${updateCalls}`)
}

// ── 7b. minimal manager without listVersions: validated body hint only ─
{
  const calls = []
  services.pluginManager = {
    async updateBundle(name, version) {
      calls.push({ name, version })
      return {
        from: current,
        to: version,
        step: 'install',
        result: { changed: true, application: 'applied', stage: 'install', target: name },
      }
    },
  }
  const stale = await call('POST', '/agnes-studio/api/update-apply', { version: current })
  check('stale version hint is refused without calling updateBundle',
    stale.status === 409 && stale.body.ok === false && calls.length === 0,
    JSON.stringify({ status: stale.status, body: stale.body, calls }))
  const res = await call('POST', '/agnes-studio/api/update-apply', { version: NEWER })
  check('minimal manager without listVersions uses a strictly newer stable hint',
    res.status === 200 && res.body.ok === true && res.body.to === NEWER
    && calls.length === 1 && calls[0].name === 'dsh-agnes-studio' && calls[0].version === NEWER,
    JSON.stringify({ status: res.status, body: res.body, calls }))
}

// ── 8. update-apply: service unavailable → 501 readable error ──────────
{
  services.pluginManager = undefined
  const res = await call('POST', '/agnes-studio/api/update-apply', {})
  check('missing pluginManager service answers 501 without throwing',
    res.status === 501 && res.body.ok === false && typeof res.body.error === 'string' && res.body.error.includes('插件管理器'),
    JSON.stringify({ status: res.status, body: res.body }))
  const listVersionsRefused = await (async () => {
    services.pluginManager = {
      async listVersions() {
        return { status: 'refused', problem: 'not-updatable', reason: '该包不是 registry 依赖', attempts: [] }
      },
      async updateBundle() { throw new Error('must not be called') },
    }
    return call('POST', '/agnes-studio/api/update-apply', {})
  })()
  check('refused version list answers 409 with the reason',
    listVersionsRefused.status === 409 && listVersionsRefused.body.ok === false
    && String(listVersionsRefused.body.error).includes('registry'),
    JSON.stringify({ status: listVersionsRefused.status, body: listVersionsRefused.body }))
}

// ── 9. update-apply: concurrent requests are single-flight (409) ───────
{
  let updateCalls = 0
  let releaseUpdate
  const gate = new Promise((resolve) => { releaseUpdate = resolve })
  services.pluginManager = {
    async listVersions() {
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [{ version: NEWER, prerelease: false, tags: ['latest'], bundle: true }],
        omitted: 0,
      }
    },
    async updateBundle() {
      updateCalls += 1
      return gate
    },
  }
  const first = call('POST', '/agnes-studio/api/update-apply', {})
  await new Promise(resolve => setTimeout(resolve, 20))
  const second = await call('POST', '/agnes-studio/api/update-apply', {})
  check('concurrent update-apply is rejected with 409 正在更新中',
    second.status === 409 && second.body.ok === false && String(second.body.error).includes('正在更新中'),
    JSON.stringify({ status: second.status, body: second.body }))
  check('concurrent update-apply calls updateBundle only once', updateCalls === 1, `calls=${updateCalls}`)
  // 让第一单以「失败」收场，同时验证失败结果转成可读错误
  releaseUpdate({
    from: current,
    to: NEWER,
    step: 'install',
    result: {
      changed: false,
      application: 'failed',
      stage: 'install',
      target: 'dsh-agnes-studio',
      error: { code: 'operation-error', diagnostic: '模拟 pnpm 安装失败' },
    },
  })
  const firstRes = await first
  check('failed update answers 500 with the diagnostic',
    firstRes.status === 500 && firstRes.body.ok === false && String(firstRes.body.error).includes('模拟 pnpm 安装失败'),
    JSON.stringify({ status: firstRes.status, body: firstRes.body }))
}

// ── 10. update-apply: updateBundle throws → readable error, flag resets ──
{
  services.pluginManager = {
    async listVersions() {
      return {
        status: 'listed',
        installed: current,
        registry: null,
        attempts: [],
        versions: [{ version: NEWER, prerelease: false, tags: ['latest'], bundle: true }],
        omitted: 0,
      }
    },
    async updateBundle() { throw new Error('模拟锁等待超时') },
  }
  const res = await call('POST', '/agnes-studio/api/update-apply', {})
  check('throwing updateBundle answers 500 with a readable error',
    res.status === 500 && res.body.ok === false && String(res.body.error).includes('模拟锁等待超时'),
    JSON.stringify({ status: res.status, body: res.body }))
  // 单飞标记必须复位：紧接着再来一次不会被 409 卡住（这里同样走失败分支）
  const again = await call('POST', '/agnes-studio/api/update-apply', {})
  check('single-flight flag resets after a failure',
    again.status === 500 && String(again.body.error).includes('模拟锁等待超时'),
    JSON.stringify({ status: again.status }))
}

// ── 11. route method guard ──────────────────────────────────────────────
{
  const res = await call('GET', '/agnes-studio/api/update-apply')
  check('GET /update-apply is rejected with 405',
    res.status === 405 && res.body.ok === false, JSON.stringify({ status: res.status, body: res.body }))
}

globalThis.fetch = realFetch

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
