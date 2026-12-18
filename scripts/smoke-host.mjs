/**
 * Headless smoke test for the dsh-agnes-studio host bundle.
 *
 * Verifies the host half registers what the profile expects:
 *   - the /agnes-studio/api proxy route (client calls it for every Agnes API)
 *   - the agent-facing system-prompt section
 * and that registration is disposable (plugin stop must not leak either).
 *
 * It ALSO checks the merged plugin entry (lib/host-entry.js) — the file the
 * profile actually loads — without running it: the vendored Oh Story half
 * spawns python to materialise its provider adapter config, so its apply() is
 * exercised on a live instance, not here.
 */
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = pathToFileURL(join(root, 'lib', 'index.js')).href
const mergedEntry = pathToFileURL(join(root, 'lib', 'host-entry.js')).href

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio host smoke test\n')

let mod
try {
  mod = await import(entry)
} catch (error) {
  console.error('  ❌ host bundle failed to import:', error.message)
  process.exit(1)
}
check('host bundle imports', true)
check('exports name', mod.name === 'agnes-studio', `got "${mod.name}"`)
check('exports inject', Array.isArray(mod.inject), 'inject must be an array')
check('injects webServer', (mod.inject ?? []).includes('webServer'))
check('injects systemPrompt', (mod.inject ?? []).includes('systemPrompt'))
check('injects credentials', (mod.inject ?? []).includes('credentials'))
check('exports apply', typeof mod.apply === 'function')
if (typeof mod.apply !== 'function') process.exit(1)

// ── 创作台 root 白名单（Windows 上没有 HOME，判据要按平台取） ──────────
{
  const ev = mod.evaluateStoryRoot
  check('exports evaluateStoryRoot', typeof ev === 'function')
  if (typeof ev !== 'function') {
    console.log('')
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }

  // POSIX：家目录内放行，系统目录与根目录拦住
  const posixEnv = { HOME: '/root', DSH_HOME: '/dsh' }
  check('posix: 家目录下的工作区放行', ev('/root/办公/小说', { platform: 'linux', env: posixEnv }).ok === true)
  check('posix: DSH_HOME 下放行', ev('/dsh/profiles/web', { platform: 'linux', env: posixEnv }).ok === true)
  check('posix: /etc 拦住', ev('/etc', { platform: 'linux', env: posixEnv }).ok === false)
  check('posix: 家目录外拦住', ev('/tmp/x', { platform: 'linux', env: posixEnv }).ok === false)
  check('posix: 文件系统根拦住', ev('/', { platform: 'linux', env: posixEnv }).ok === false)
  check('posix: 空串拦住', ev('  ', { platform: 'linux', env: posixEnv }).ok === false)

  // Windows：HOME 不存在，只能靠 USERPROFILE + 工作区注册表
  const winEnv = {
    USERPROFILE: 'C:\\Users\\Administrator',
    DSH_HOME: 'D:\\dsh',
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    ProgramData: 'C:\\ProgramData',
  }
  const winPolicy = {
    platform: 'win32', env: winEnv,
    workspaces: ['D:\\dsh-workspace'],
  }
  check('win: 用户目录放行', ev('C:\\Users\\Administrator\\Documents', winPolicy).ok === true)
  check('win: 已登记工作区放行', ev('D:\\dsh-workspace', winPolicy).ok === true)
  check('win: 工作区子目录放行', ev('D:\\dsh-workspace\\小说', winPolicy).ok === true)
  check('win: 大小写不敏感', ev('d:\\DSH-Workspace\\小说', winPolicy).ok === true)
  check('win: 正斜杠也认', ev('D:/dsh-workspace/小说', winPolicy).ok === true)
  check('win: 未登记盘符目录拦住', ev('D:\\other-dir', winPolicy).ok === false)
  check('win: 盘符根拦住', ev('D:\\', winPolicy).ok === false)
  check('win: C:\\Windows 拦住', ev('C:\\Windows', winPolicy).ok === false)
  check('win: Program Files 拦住', ev('C:\\Program Files\\App', winPolicy).ok === false)
  const winNoBases = { platform: 'win32', env: {} }
  check('win: 无任何家目录时不放行任意路径', ev('D:\\dsh-workspace', winNoBases).ok === false)

  // 拒绝原因要能指导用户（不是固定一句废话）
  const reason = ev('D:\\other-dir', winPolicy).reason
  check('win: 403 原因列出允许的根', typeof reason === 'string' && reason.includes('dsh-workspace'))

  // safeJoin：Windows 大小写不同不得判成越界（仅校验函数存在与 POSIX 行为）
  let escaped = false
  try { mod.safeJoin('/root/base', '../etc/passwd') } catch { escaped = true }
  check('safeJoin: 仍拦住 .. 越界', escaped === true)
}

// ── merged plugin entry (what the profile's bundle row loads) ──────────
// vendor/oh-story 在运行期依赖 DSH 宿主提供的 @deepseek-ai/dsh-* 运行时包。
// 真实 profile 里它们由 DSH 安装提升可见；独立仓库/CI 的 node_modules 可能没有。
// 这种情况下只跳过合并入口断言（其余宿主断言照跑），而不是把整个冒烟判红。
// 兼容矩阵 CI 的 dsh-compat job 会把对应 DSH 版本的全部运行时包链接进来，
// 那里会真正执行下面的合并入口断言。
let merged = null
try {
  merged = await import(mergedEntry)
} catch (error) {
  const message = String(error?.message ?? error)
  if (/Cannot find package ['"]@deepseek-ai\//.test(message)) {
    console.log(`  ⏭ merged entry import skipped — 当前环境未安装 DSH 运行时包（${message.slice(0, 140)}）`)
  } else {
    check('merged entry imports (agnes + vendored oh-story)', false, message)
    console.log('')
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }
}
if (merged !== null) {
  check('merged entry imports (agnes + vendored oh-story)', true)
  check('merged entry keeps the fiber name', merged.name === 'agnes-studio', `got "${merged.name}"`)
  check('merged entry exports apply', typeof merged.apply === 'function')

  const mergedInject = merged.inject ?? []
  for (const service of ['webServer', 'systemPrompt', 'credentials']) {
    check(`merged inject keeps ${service}`, mergedInject.includes(service))
  }
  for (const service of ['skills', 'subagents', 'tools', 'typert']) {
    check(`merged inject adds oh-story's ${service}`, mergedInject.includes(service))
  }
  check('merged inject has no duplicates', new Set(mergedInject).size === mergedInject.length,
    mergedInject.join(','))
  check('merged entry re-exports buildUpstreamUrl', typeof merged.buildUpstreamUrl === 'function')
}

// ── upstream URL joining (the /v1/v1 404 regression) ──────────────────
if (typeof mod.buildUpstreamUrl === 'function') {
  const cases = [
    ['https://api.agnes-ai.cn/v1', '/v1/images/generations', 'https://api.agnes-ai.cn/v1/images/generations'],
    ['https://api.agnes-ai.cn/v1', '/images/generations', 'https://api.agnes-ai.cn/v1/images/generations'],
    ['https://api.agnes-ai.cn/v1', '/v1/videos', 'https://api.agnes-ai.cn/v1/videos'],
    ['https://api.minimaxi.com/v1', '/v2/video_generation', 'https://api.minimaxi.com/v2/video_generation'],
    ['https://api.agnes-ai.cn/v1', '/agnesapi?video_id=x', 'https://api.agnes-ai.cn/v1/agnesapi?video_id=x'],
    ['https://ark.cn-beijing.volces.com/api/v3', '/v1/chat/completions', 'https://ark.cn-beijing.volces.com/api/v1/chat/completions'],
    ['https://api.agnes-ai.cn/v1/', 'images/generations', 'https://api.agnes-ai.cn/v1/images/generations'],
  ]
  let allOk = true
  for (const [base, ep, want] of cases) {
    const got = mod.buildUpstreamUrl(base, ep)
    if (got !== want) {
      allOk = false
      check(`buildUpstreamUrl("${ep}")`, false, `got ${got}, want ${want}`)
    }
  }
  check('buildUpstreamUrl never duplicates the version segment', allOk)
} else {
  check('exports buildUpstreamUrl', false, 'missing export')
}

// ── run apply() against a recorded context ─────────────────────────────
const routes = []
const sections = []
const disposers = []
const ctx = {
  webServer: {
    register(route) {
      routes.push(route)
      const d = () => { routes.splice(routes.indexOf(route), 1) }
      disposers.push(d)
      return d
    },
  },
  systemPrompt: {
    section(section) {
      sections.push(section)
      const d = () => { sections.splice(sections.indexOf(section), 1) }
      disposers.push(d)
      return d
    },
  },
  // 真实凭据服务的 resolve() 返回 { value, source }，不是裸字符串。
  // 桩必须与真实形状一致，否则「凭据分支永远读不到」这类 bug 测不出来（issue #3）。
  credentials: {
    requested: [],
    async resolve(ref) {
      this.requested.push(ref)
      return { value: 'test-key', source: 'file' }
    },
  },
  // 展示名与路由 id 故意不同：listModels 只认前者就会立刻暴露。
  llm: {
    asked: [],
    listProviders() { return [{ id: 'route-deepseek', name: 'DeepSeek Account' }] },
    async listModels(provider) {
      this.asked.push(provider)
      if (provider !== 'route-deepseek') throw new Error('unknown provider route: ' + provider)
      return [{ id: 'deepseek-v4.1-flash' }]
    },
  },
  effect(fn) {
    const dispose = fn()
    return () => { if (typeof dispose === 'function') dispose() }
  },
}

let applyError = null
try {
  mod.apply(ctx)
} catch (error) {
  applyError = error
}
check('apply() runs without throwing', applyError === null, applyError?.message)

const route = routes.find(r => r.path === '/agnes-studio/api')
check('registers the /agnes-studio/api proxy route', route !== undefined)
check('proxy route is a prefix route', route?.kind === 'prefix', `got "${route?.kind}"`)
check('proxy route has a handler', typeof route?.handler === 'function')
check('registers the agent prompt section', sections.length > 0)
check('prompt section is namespaced', sections[0]?.name === 'plugin:dsh-agnes-studio',
  `got "${sections[0]?.name}"`)

// ── the proxy handler must reject non-POST without touching the network ─
if (typeof route?.handler === 'function') {
  const res = {
    status: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(code, extra) { this.status = code; Object.assign(this.headers, extra ?? {}) },
    end(body) { this.body = body },
  }
  const req = { method: 'GET', url: '/agnes-studio/api/proxy', on() {}, headers: {} }
  try {
    await route.handler(req, res)
    check('GET on the proxy is rejected with 405', res.status === 405, `got ${res.status}`)
  } catch (error) {
    check('GET on the proxy is rejected with 405', false, error.message)
  }

  // ── key status route: JSON only, never the key itself ────────────────
  const statusRes = () => ({
    status: null,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(code, extra) { this.status = code; Object.assign(this.headers, extra ?? {}) },
    end(body) { this.body = body },
  })
  const statusReq = { method: 'GET', url: '/agnes-studio/api/status', on() {}, headers: {} }

  const res1 = statusRes()
  try {
    await route.handler(statusReq, res1)
    const payload = JSON.parse(res1.body ?? '{}')
    check('GET /status answers 200', res1.status === 200, `got ${res1.status}`)
    check('status reports the configured key', payload.configured === true, JSON.stringify(payload))
    check('status never echoes the key', !String(res1.body ?? '').includes('test-key'))
    // issue #3：凭据 ref 名必须合法（不允许连字符），且与设置页写入的名字一致。
    check('credential ref is env-style (no kebab-case)',
      ctx.credentials.requested.length > 0
      && ctx.credentials.requested.every((ref) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)),
      JSON.stringify(ctx.credentials.requested))
    check('status carries the registration URL',
      String(payload.platformUrl ?? '').startsWith('https://platform.agnes-ai.cn'), String(payload.platformUrl))
  } catch (error) {
    check('GET /status answers 200', false, error.message)
  }

  // A host without any key (no credentials entry, no env) reports false.
  const savedEnv = process.env.AGNES_API_KEY
  delete process.env.AGNES_API_KEY
  const routes2 = []
  const ctx2 = {
    ...ctx,
    credentials: { resolve: async () => { throw new Error('no key') } },
    webServer: { register(r) { routes2.push(r); return () => {} } },
  }
  mod.apply(ctx2)
  const res2 = statusRes()
  try {
    await routes2[0].handler(statusReq, res2)
    const payload = JSON.parse(res2.body ?? '{}')
    check('status reports a missing key', payload.configured === false, JSON.stringify(payload))
  } catch (error) {
    check('status reports a missing key', false, error.message)
  } finally {
    if (savedEnv !== undefined) process.env.AGNES_API_KEY = savedEnv
  }

  // ── new sub-routes must dispatch (not fall through to 404) ───────────
  const call = async (method, url, payload) => {
    const r = statusRes()
    // readBody() registers 'data' then 'end'; feed them synchronously.
    const req = {
      method,
      url,
      headers: {},
      on(event, cb) {
        // readBody() collects Buffers then Buffer.concat()s them.
        if (event === 'data' && payload !== undefined) cb(Buffer.from(JSON.stringify(payload), 'utf8'))
        if (event === 'end') cb()
        return this
      },
    }
    try {
      await route.handler(req, r)
    } catch (e) {
      return { status: -1, body: String(e) }
    }
    return r
  }

  const ff = await call('GET', '/agnes-studio/api/ffmpeg')
  check('GET /api/ffmpeg dispatches', ff.status === 200, String(ff.status))
  check('ffmpeg payload carries an availability flag',
    typeof JSON.parse(ff.body ?? '{}').available === 'boolean', String(ff.body).slice(0, 120))

  const mediaMissing = await call('GET', '/agnes-studio/api/media/nope/missing.mp4')
  check('unknown media is 404', mediaMissing.status === 404, String(mediaMissing.status))

  const mergeMissing = await call('POST', '/agnes-studio/api/drama/nope/merge', {})
  check('merge on unknown drama is 404', mergeMissing.status === 404, String(mergeMissing.status))

  const anchorMissing = await call('GET', '/agnes-studio/api/anchor/nope/status')
  check('anchor status on unknown job is 404', anchorMissing.status === 404, String(anchorMissing.status))

  const anchorBad = await call('POST', '/agnes-studio/api/anchor/start', {})
  check('anchor start without text is 400', anchorBad.status === 400, String(anchorBad.status))

  // ── novel cover helpers ──────────────────────────────────────────────
  const styles = await call('GET', '/agnes-studio/api/cover/styles')
  check('GET /cover/styles dispatches', styles.status === 200, String(styles.status))
  check('cover styles are non-empty',
    (JSON.parse(styles.body ?? '{}').styles ?? []).length >= 4, String(styles.body).slice(0, 120))

  const coverBuild = await call('POST', '/agnes-studio/api/cover/build', { title: '测试书', summary: '简介', style: 'guofeng' })
  check('cover build returns a prompt',
    coverBuild.status === 200 && String(JSON.parse(coverBuild.body ?? '{}').prompt).includes('测试书'),
    String(coverBuild.body).slice(0, 120))

  const coverNoTitle = await call('POST', '/agnes-studio/api/cover/build', {})
  check('cover build without a title is 400', coverNoTitle.status === 400, String(coverNoTitle.status))

  const coverDoc = await call('POST', '/agnes-studio/api/cover/parse', { filename: 'a.doc', content: 'AAAA' })
  check('legacy .doc is rejected with guidance',
    coverDoc.status === 400 && /docx|txt/i.test(JSON.parse(coverDoc.body ?? '{}').error ?? ''),
    String(coverDoc.body).slice(0, 120))
}

// ── the whole vendored Oh Story skill surface ──────────────────────────
// Each provider resolves its tree from the vendored file's OWN directory
// (vendor/oh-story/<pack>/skills), so enumerating them proves the four trees
// survived the merge and every SKILL.md still parses with its frontmatter name
// matching its directory. This is the actual "全量并入" contract.
let ohStory = null
try {
  ohStory = await import(pathToFileURL(join(root, 'vendor', 'oh-story', 'index.js')).href)
} catch (error) {
  const message = String(error?.message ?? error)
  if (/Cannot find package ['"]@deepseek-ai\//.test(message)) {
    console.log('  ⏭ vendored oh-story checks skipped — 当前环境未安装 DSH 运行时包')
  } else {
    throw error
  }
}
if (ohStory !== null) {
const { createOhStorySkillProvider, createDramaSkillProvider, createNovelToGameSkillProvider, createVideoRecapSkillProvider } = ohStory

const expectedSkills = {
  'short-drama': 11,
  story: 13,
  'novel-to-game': 7,
  'video-recap': 6,
}
const providers = [
  ['short-drama', createDramaSkillProvider()],
  ['story', createOhStorySkillProvider()],
  ['novel-to-game', createNovelToGameSkillProvider()],
  ['video-recap', createVideoRecapSkillProvider()],
]
let totalSkills = 0
for (const [label, provider] of providers) {
  let listed = []
  try {
    listed = await provider.list()
  } catch (error) {
    check(`skill pack ${label} lists`, false, error.message)
    continue
  }
  totalSkills += listed.length
  check(`skill pack ${label} lists ${expectedSkills[label]} skills`,
    listed.length === expectedSkills[label], `got ${listed.length}: ${listed.map(s => s.name).join(', ')}`)
  check(`skill pack ${label} skills carry a description`,
    listed.every(s => typeof s.description === 'string' && s.description.length > 0))
  check(`skill pack ${label} skills are model-invocable`,
    listed.every(s => s.invocation?.modelInvocable === true))
}

// Spot-check one skill of each business line end-to-end: list() → get() must
// return the body with its DSH bridge preamble (no project-file leakage).
// NOTE: `get()` matches on the provider name the entry itself carries — never
// rewrite that field, or the lookup misses and yields an empty body.
for (const [label, provider, name] of [
  ['short-drama', providers[0][1], 'short-drama-produce'],
  ['story', providers[1][1], 'story-long-write'],
  ['novel-to-game', providers[2][1], 'novel-to-game'],
  ['video-recap', providers[3][1], 'video-recap'],
]) {
  const listed = await provider.list()
  const entry = listed.find(s => s.name === name)
  if (entry === undefined) {
    check(`skill ${name} is listed`, false)
    continue
  }
  const loaded = await provider.get(entry)
  check(`skill ${name} loads its body`,
    typeof loaded?.content === 'string' && loaded.content.length > 200,
    `${label}: ${loaded?.content?.length ?? 0} bytes`)
}
check('total merged skill count is 37', totalSkills === 37, `got ${totalSkills}`)

// ── oh_story_role 的子代理契约（issue #4）───────────────────────────────
// 0.2.2 起 subagents.start 被移除，只剩 startActivation；同时 SubagentStartRequest
// 不再接受 persona / toolFilter。这里直接打到 vendored 工具的 execute 上，
// 断言两条契约各自成立：新宿主走 startActivation，老宿主仍能走 start。
{
  const roleModule = ohStory
  const calls = []
  const roleTool = await roleModule.createOhStoryRoleTool({
    async startActivation(spec) {
      calls.push(spec)
      return {
        childId: spec.childId,
        name: 'agent-1',
        messageId: 'm-1',
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] }),
        async dispose() {},
      }
    },
    getProvider() { return { name: 'spawn' } },
  })
  const fakeAgent = { id: 'p', session: { id: 'p' }, ctx: { get: () => undefined, tools: { get: () => ({}) } } }
  // 用一次真实调用确认新契约被选中
  const out = await roleTool.execute(
    { role: 'story-explorer', prompt: 'ping' },
    { agent: fakeAgent, signal: new AbortController().signal },
  )
  check('oh_story_role runs on the startActivation contract', typeof out?.runId === 'string' && out.runId.length > 0, JSON.stringify(out))
  check('oh_story_role sends a reserved childId + provider spawn',
    calls.length === 1 && typeof calls[0].childId === 'string' && calls[0].provider === 'spawn',
    JSON.stringify(calls[0] ?? null))
  check('oh_story_role keeps the role label for native hooks',
    calls.length === 1 && String(calls[0].label).includes('story-explorer'), String(calls[0]?.label))
}

}  // end if (ohStory !== null)

// ── model-config：DSH 厂商模型必须按**路由 id** 查询，不能拿展示名 ─────
{
  const res = {
    status: null, headers: {}, body: null,
    setHeader(k, v) { this.headers[k] = v },
    writeHead(code, extra) { this.status = code; Object.assign(this.headers, extra ?? {}) },
    end(body) { this.body = body },
  }
  await route.handler({ method: 'GET', url: '/agnes-studio/api/model-config', on() {}, headers: {} }, res)
  const payload = JSON.parse(res.body ?? '{}')
  const row = payload.dsh?.providers?.[0]
  check('model-config queries DSH providers by route id', ctx.llm.asked[0] === 'route-deepseek', JSON.stringify(ctx.llm.asked))
  check('model-config surfaces the provider models', Array.isArray(row?.models) && row.models.includes('deepseek-v4.1-flash'), JSON.stringify(row))
  check('model-config keeps the human name for display', row?.name === 'DeepSeek Account', JSON.stringify(row))
}

// ── v1.1.7 短剧制片台（逐镜验收 + 多版本 + 合成门禁）──────────────────────
// 这些断言跑在「产物文本」层面：短剧路由的行为测试在 drama 侧另有 66 项覆盖，
// 这里守的是「打包后这些东西还在」—— 被 tree-shake、被回退、被误删都能立刻发现。
const hostSource = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
check('drama shot review route is shipped', hostSource.includes('/review'))
check('drama preflight route is shipped', hostSource.includes('preflight'))
check('merge gate accepts include_unreviewed', hostSource.includes('include_unreviewed'))
check('shot videos are versioned (basename-safe __v naming)', hostSource.includes('__v'))
check('review status persisted on video results', hostSource.includes('review_status'))

// ── 1.1.8 · 短剧制片台（A 包）──────────────────────────────────────
// 断点续跑：中断的镜头必须留下 remote_job_id，否则重启后只能重新提交（双扣费）
check('interrupted shot keeps its remote job id for resume',
  hostSource.includes('remote_job_id') && hostSource.includes('interrupted'))
// resume 不许从 Step 1 重跑覆盖已有产物
check('resume continues from artifacts, never from step 1',
  hostSource.includes('resumePoint') && !/resume[\s\S]{0,200}runPipeline\(task, [^,]+, \x27story\x27\)/.test(hostSource))
// 429/5xx 退避（提交侧只对 429 重试，5xx 重发会造出第二条账单）
check('rate-limit backoff is shipped', hostSource.includes('backoff') || hostSource.includes('退避'))
// 首尾帧接力
check('shot frame extraction and keyframe handoff shipped',
  hostSource.includes('extractFrame') && hostSource.includes('first_frame'))
// 连续性锁：未命中必须拦，不静默生成
check('continuity lock gate blocks on miss', hostSource.includes('lock_misses') || hostSource.includes('锁未命中'))
// 项目绑定 + 画幅（真实项目 9:16 此前从没被读过）
check('project binding route and aspect ratio shipped',
  hostSource.includes('dp === "projects"') && hostSource.includes('dp === "bind"') && hostSource.includes('body.aspect_ratio'))
// 资产图落盘
check('asset images are persisted', hostSource.includes('/assets/') || hostSource.includes('assets/'))
// 声纹配音（缺 Key 必须报出变量名，不能静默空音轨）
check('voice synthesis requires MIMO key explicitly',
  hostSource.includes('MIMO_API_KEY') && (hostSource.includes('voice') || hostSource.includes('配音')))

// ── 1.1.8 · 宿主能力（B 包）────────────────────────────────────────
// agent 工具：注册面存在且带异步轮询
check('agent tools are registered', hostSource.includes('agnes_generate_image') && hostSource.includes('agnes_poll_job'))
check('agent media list tool shipped', hostSource.includes('agnes_list_media'))
// 更新检查：只在宿主查、失败静默、不阻塞启动
check('update check is scheduled off the hot path',
  hostSource.includes('unref') && hostSource.includes('dist-tags'))
// 1.3.0：更新检查优先走宿主 pluginManager，npm dist-tag 只作兜底；徽标支持一键更新
check('update check prefers pluginManager with npm fallback',
  hostSource.includes('pluginManager') && hostSource.includes('listVersions') && hostSource.includes('updateBundle'))
check('one-click update route ships', hostSource.includes('/agnes-studio/api/update-apply'))
// 配置卡片双写：卡片 → 旧存储，且空值绝不删旧数据
check('config card mirrors into legacy storage without clearing it',
  hostSource.includes('mirrorCardIntoLegacy'))

// ── 1.1.9 · A 组宿主侧 ──────────────────────────────────────────────
// T1 落盘路由：生成成功后的补充归档，失败只在 body 里表达（HTTP 恒 200）
check('agent save route ships and never throws',
  hostSource.includes('/agent/save') && hostSource.includes('ok: false'))
// T2 付费视频接官方审批：模型不能零确认扣费
check('video submission asks for official approval',
  hostSource.includes('ctx, "approval"') && hostSource.includes('approval.request'))
// T3 字幕交付包：内部已生成 ASS，补导出 VTT
check('subtitle delivery ships ASS and VTT',
  hostSource.includes('WEBVTT') && hostSource.includes('final.ass'))
// T4 画面修复链：滤镜存在才用，缺了跳过而不是让合成失败
check('video fix chain ships deflicker and vidstab',
  hostSource.includes('deflicker') && hostSource.includes('vidstab'))

console.log('')

// ── 1.2.0 · B 组宿主侧 ──────────────────────────────────────────────
// T1 产物索引：复用 mediaRoots+collect 的同一套扫描，客户端不许自己拼 url
check('media index route ships with derived urls',
  hostSource.includes('/media/index') && hostSource.includes('mediaUrlOf'))
// T2 出厂预检 2.0：规格维度（黑场/冻结/响度），且检测与归一化共用同一目标尺寸
check('spec check ships black/loss and loudness probes',
  hostSource.includes('specReport') && hostSource.includes('blackdetect') && hostSource.includes('loudnorm'))
// 归一化是二次转码，必须显式确认（防误触把成片转坏）
check('normalization requires explicit confirmation',
  hostSource.includes('normalize') && hostSource.includes('confirm'))
// T3 投稿包：封面 + 文案；标题用 drawtext 后期叠（AI 不画字）
check('delivery ships covers and publish copy',
  hostSource.includes('delivery') && hostSource.includes('drawTextOnImage'))

if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
