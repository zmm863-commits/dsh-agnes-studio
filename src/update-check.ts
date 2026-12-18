/**
 * 更新检查（宿主半）—— 每 24h 问一次 npm，把「有没有新版」交给客户端显示徽标。
 *
 * 【为什么放宿主】浏览器里直接打 registry.npmjs.org 会带上 Origin，npm 对
 * 跨域 GET 通常放行，但把网络请求塞进前端会让「检查更新」随页面刷新反复发生，
 * 也没法保证频率；宿主进程只查一次 / 24h，前端只读本机接口，零外网流量。
 *
 * 【三条硬约束（都写在这里，别在改动时丢掉）】
 *  1. **绝不拖慢启动**：首次检查延后 90s，且全程不 await —— 启动路径上没有
 *     任何网络 I/O，setInterval 只是挂一个定时器。
 *  2. **失败完全静默**：5s 超时、DNS 挂了、npm 挂了都一样 —— catch 之后直接
 *     return，不重试、不打日志、不通知用户。检查更新是锦上添花，不能因为它
 *     让插件变慢或在控制台刷屏。
 *  3. **只认严格更大的稳定版**：`1.2.0-rc.1` 这种带预发布尾巴的一律不提示
 *     （否则用户会被推着装测试版），用逐段数值比较而不是字符串比较。
 *
 * 【1.3.0：优先走宿主 pluginManager】DSH 官方提供了 `pluginManager`：
 * `listBundles()` 告诉我们这个包是不是 registry 可直接更新的依赖，`listVersions()`
 * 读同一套 registry 配置下的较新版本，`updateBundle()` 能直接完成一键更新。
 * 所以检查顺序是：pluginManager（bundle.update === 'registry'）→ 老 npm dist-tag
 * 兜底（服务不可用 / bundle 不存在 / 非 registry 更新方式）。三条硬约束一条不丢；
 * 这里的插件服务全部按「可选」取，离线冒烟与精简 profile 依然只是走 npm 老路。
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** npm 包名（与 package.json 的 name 保持一致）。 */
const PACKAGE_NAME = 'dsh-agnes-studio'

/** dist-tags.latest 端点：返回的就是纯字符串 "1.1.8"。 */
const DIST_TAG_URL = `https://registry.npmjs.org/-/package/${PACKAGE_NAME}/dist-tags/latest`

/** 检查间隔：24 小时。 */
const INTERVAL_MS = 24 * 60 * 60 * 1000

/** 单次请求超时：5 秒，到点就 abort。 */
const TIMEOUT_MS = 5_000

/** 首次检查的延迟：离开启动关键路径。 */
const FIRST_DELAY_MS = 90_000

/** 最近一次成功拿到的 npm 版本；null 表示还没查到（或查失败）。 */
let latestVersion: string | null = null

/** 最近一次成功检查的时间戳（0 = 从没成功过）。 */
let checkedAt = 0

/** 最近一次成功检查走的通道：'registry' = pluginManager，'npm' = dist-tag 兜底。 */
let updateChannel: 'registry' | 'npm' = 'npm'

/** 当前安装是否支持宿主一键更新（pluginManager 判定为 registry 依赖时为 true）。 */
let canUpdate = false

/**
 * 一键更新的单飞标记。
 *
 * 【为什么是模块级而不是按请求】同一进程只有一个 profile：两个并发的
 * `updateBundle` 调用只会互相抢 profile 锁、甚至把包卸到一半。第二个请求在
 * 第一个 await 之前就被挡住（409 正在更新中），第一个结束后 finally 复位。
 */
let updateInFlight = false

/** 定时器句柄，便于在插件 dispose 时停掉（Node 的 timer 有 unref，不留悬挂）。 */
let firstTimer: ReturnType<typeof setTimeout> | null = null
let intervalTimer: ReturnType<typeof setInterval> | null = null

// ── 插件服务的可选访问（与 index.ts / agent-tools.ts 同款口径）──────────

/**
 * 宽泛地读一个服务：先 `ctx.get()`（Cordis 的推荐取法），再兜底属性访问。
 * 未 inject 的服务在 Cordis 里可能不是 undefined 而是抛错，所以全程 try/catch。
 */
function serviceOf(ctx: Context | undefined, name: string): unknown {
  if (ctx === undefined || ctx === null) return undefined
  const reader = ctx as unknown as { get?: (key: string) => unknown }
  if (typeof reader.get === 'function') {
    try {
      const value = reader.get(name)
      if (value !== undefined) return value
    } catch { /* 未声明服务时可能抛 */ }
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/**
 * `ctx.pluginManager` 的最小结构面（字段见 @deepseek-ai/dsh-plugin-manager 的
 * d.ts；不 import 它 —— 它不是本插件依赖，import 会把官方包拖进类型/打包链）。
 */
interface PluginManagerLike {
  listBundles?: (options?: { readonly names?: readonly string[] }) => Promise<unknown>
  listVersions?: (name: string, options?: unknown, signal?: AbortSignal) => Promise<unknown>
  updateBundle?: (name: string, version: string, options?: unknown) => Promise<unknown>
}

/**
 * 解析 `x.y.z`；带 `-rc.1` 这类预发布尾巴、或格式不对的直接返回 null。
 *
 * 返回 null 有两重作用：既挡住格式异常，也顺手实现了「预发布不提示」——
 * 因为正则要求三段纯数字。
 */
function parseVersion(raw: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(raw ?? '').trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * `latest` 是否**严格大于** `current`（逐段数值比较）。
 *
 * 为什么不用字符串比较：`1.10.0` < `1.9.0` 按字符串是「更小」，会漏报；
 * 为什么必须严格大于：相等时提示更新是纯粹的噪音。
 *
 * @param latest - npm 上的最新稳定版。
 * @param current - 本插件当前版本。
 * @returns 有可用更新时为 true。
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  if (a === null || b === null) return false
  if (a[0] !== b[0]) return a[0] > b[0]
  if (a[1] !== b[1]) return a[1] > b[1]
  return a[2] > b[2]
}

/** 本插件版本：读包根的 package.json（npm 发布时一定带，比在客户端注入更省事）。 */
let cachedVersion: string | null = null

export function currentVersion(): string {
  if (cachedVersion !== null) return cachedVersion
  try {
    const path = fileURLToPath(new URL('../package.json', import.meta.url))
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown }
    cachedVersion = typeof parsed.version === 'string' && parseVersion(parsed.version) !== null
      ? parsed.version
      : '0.0.0'
  } catch {
    // 读不到（被裁剪过的安装、权限问题）就当 0.0.0：只会让「有更新」更容易
    // 成立，绝不至于崩掉插件。
    cachedVersion = '0.0.0'
  }
  return cachedVersion
}

/**
 * 执行一次检查（失败静默）。
 *
 * 供启动后的首次调用与 24h 定时调用共用；也导出给测试直接驱动。
 *
 * @param ctx - 宿主上下文（可选）。给了就优先走 `ctx.pluginManager`；
 *              拿不到服务 / bundle 不存在 / 更新方式不是 registry 时回落到
 *              npm dist-tag 老路径。不传 ctx 与 1.2.x 行为完全一致。
 */
export async function checkForUpdate(ctx?: Context): Promise<void> {
  try {
    const current = currentVersion()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
      // ── 优先：宿主 pluginManager（官方能力：listBundles + listVersions）──
      const pm = serviceOf(ctx, 'pluginManager') as PluginManagerLike | undefined
      if (pm !== undefined && typeof pm.listBundles === 'function' && typeof pm.listVersions === 'function') {
        let bundle: Record<string, unknown> | undefined
        try {
          const listed = await pm.listBundles({ names: [PACKAGE_NAME] })
          if (Array.isArray(listed)) {
            bundle = asRecord(listed.find((item) => asRecord(item)?.name === PACKAGE_NAME))
          }
        } catch {
          // 服务在但读不出清单（profile 损坏等）：当作不可用，继续走 npm 兜底
          bundle = undefined
        }
        if (bundle !== undefined && bundle.update === 'registry') {
          let list: Record<string, unknown> | undefined
          try {
            list = asRecord(await pm.listVersions(PACKAGE_NAME, undefined, controller.signal))
          } catch {
            list = undefined
          }
          // registry 通道一旦选中就由它给出答案：listVersions 本身失败时保持静默
          // （不拿 npm 兜底），否则同一次检查会混着两条通道的 canUpdate 状态。
          if (list === undefined || list.status !== 'listed') return
          // 只认严格更大的稳定版（parseVersion 会挡掉预发布与非法格式）
          latestVersion = pickNewestStableVersion(list.versions, current)
          checkedAt = Date.now()
          updateChannel = 'registry'
          canUpdate = true
          return
        }
      }

      // ── 兜底：npm dist-tag（1.2.x 原路径，保持原样）──────────────────
      const resp = await fetch(DIST_TAG_URL, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
      if (!resp.ok) return // 非 2xx：静默
      const text = await resp.text()
      // 端点按 registry 版本可能回裸字符串或对象，两种都吃。
      let version = ''
      try {
        const parsed: unknown = JSON.parse(text)
        version = typeof parsed === 'string'
          ? parsed
          : String((parsed as { latest?: unknown } | null)?.latest ?? '')
      } catch {
        version = text.trim().replace(/^"|"$/g, '')
      }
      // 只接受稳定版；`1.2.0-rc.1` 在这里就被 parseVersion 挡掉了。
      if (parseVersion(version) === null) return
      latestVersion = version
      checkedAt = Date.now()
      updateChannel = 'npm'
      canUpdate = false
    } finally {
      clearTimeout(timeout)
    }
  } catch {
    // 失败完全静默：不重试、不打日志。网络问题是常态（离线、代理、镜像），
    // 插件的其它功能一次都不该被它影响。
  }
}

/**
 * 从 `listVersions()` 的 versions 数组里挑出「严格更大的最新稳定版」。
 *
 * 多条过滤全部沿用 1.2.x 的既有口径并做防御式收窄：
 *  - `parseVersion` 失败 → 略过（预发布 `x.y.z-rc.1` 与非法格式都在这里挡住）；
 *  - `prerelease === true` → 略过（官方记录里显式标注时再保险一次）；
 *  - `bundle === false` → 略过（官方说这种版本无法替换 bundle，提示它只会让
 *    用户点了更新却必然失败；字段缺失时按桩/旧数据放行）；
 *  - 不大于当前版本 → 略过。
 */
function pickNewestStableVersion(rawVersions: unknown, current: string): string | null {
  if (!Array.isArray(rawVersions)) return null
  let best: string | null = null
  for (const item of rawVersions) {
    const entry = asRecord(item)
    if (entry === undefined) continue
    const version = typeof entry.version === 'string' ? entry.version.trim() : ''
    if (parseVersion(version) === null) continue
    if (entry.prerelease === true) continue
    if (entry.bundle === false) continue
    if (!isNewerVersion(version, current)) continue
    if (best === null || isNewerVersion(version, best)) best = version
  }
  return best
}

/**
 * 启动 24h 定时检查。**绝不 await、绝不在启动同步路径上做网络 I/O。**
 * @param ctxOrOnChecked - 宿主上下文（优先 pluginManager 检查）；兼容旧签名，
 *                         直接传回调函数时按 onChecked 处理。
 * @param maybeOnChecked - 每次检查结束后回调（拿到新结果时给客户端一个刷新机会）；可省略。
 */
export function startUpdateCheck(
  ctxOrOnChecked?: Context | (() => void),
  maybeOnChecked?: () => void,
): void {
  if (firstTimer !== null || intervalTimer !== null) return
  let ctx: Context | undefined
  let onChecked: (() => void) | undefined = maybeOnChecked
  if (typeof ctxOrOnChecked === 'function') onChecked = ctxOrOnChecked
  else ctx = ctxOrOnChecked
  const run = async (): Promise<void> => {
    const before = latestVersion
    await checkForUpdate(ctx)
    if (latestVersion !== before && onChecked !== undefined) {
      try { onChecked() } catch { /* 回调失败不影响检查本身 */ }
    }
  }
  firstTimer = setTimeout(() => {
    firstTimer = null
    void run()
    intervalTimer = setInterval(() => { void run() }, INTERVAL_MS)
    // Node 里 interval 也要 unref：插件停掉后不能把进程钉住。
    ;(intervalTimer as unknown as { unref?: () => void }).unref?.()
  }, FIRST_DELAY_MS)
  ;(firstTimer as unknown as { unref?: () => void }).unref?.()
}

/** 插件 dispose 时停表（Cordis effect 的清理函数直接用它）。 */
export function stopUpdateCheck(): void {
  if (firstTimer !== null) {
    clearTimeout(firstTimer)
    firstTimer = null
  }
  if (intervalTimer !== null) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
}

/**
 * 读 CHANGELOG.md 的前几行，给「展开看更新内容」用。
 *
 * 发布包的 `files` 白名单里**没有** CHANGELOG.md（体积与历史条目都不值得进包），
 * 所以装在用户机器上多半读不到 —— 这时返回空串，客户端显示一行兜底说明。
 * 返回空字符串是合法结果，不是错误。
 *
 * @param maxLines - 最多取多少非空行。
 */
export function changelogHead(maxLines = 12): string {
  try {
    const path = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url))
    if (!existsSync(path)) return ''
    const lines = readFileSync(path, 'utf8').split(/\r?\n/)
    const picked: string[] = []
    for (const line of lines) {
      const trimmed = line.trimEnd()
      if (trimmed.trim() === '') {
        if (picked.length > 0) break // 正文段落之间的空行即截止
        continue
      }
      picked.push(trimmed)
      if (picked.length >= maxLines) break
    }
    return picked.join('\n')
  } catch {
    return ''
  }
}

/** 复制到剪贴板的更新命令（客户端直接显示这一行，用户一键复制）。 */
export function updateCommand(): string {
  return `dsh plugin add ${PACKAGE_NAME}@${latestVersion ?? 'latest'}`
}

/** 一次 HTTP 错误的可读原因（异常/字符串都转成中文可见文本）。 */
function reasonText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  return raw.trim() === '' ? '未知错误' : raw.trim()
}

/** 从失败步骤的 ChangeResult 里抠出人能看懂的原因。 */
function describeChangeFailure(change: Record<string, unknown> | undefined, target: string): string {
  const error = asRecord(change?.error)
  const code = typeof error?.code === 'string' ? error.code : ''
  const diagnostic = typeof error?.diagnostic === 'string' ? error.diagnostic.trim() : ''
  const pkg = asRecord(change?.packageResult)
  const output = typeof pkg?.output === 'string' ? pkg.output.trim() : ''
  const detail = diagnostic !== '' ? diagnostic : (output !== '' ? output.slice(-400) : code)
  return detail === ''
    ? `更新到 ${target} 失败（未返回具体原因），请复制更新命令手动更新。`
    : `更新到 ${target} 失败：${detail}`
}

/** `POST /agnes-studio/api/update-apply` 的结果：路由侧直接按 status/body 写响应。 */
export interface UpdateApplyResult {
  status: number
  body: Record<string, unknown>
}

/**
 * 一键更新：`pluginManager.updateBundle('dsh-agnes-studio', version, ...)`。
 *
 * 【为什么版本由宿主重新查】不信任客户端传上来的版本号：`listVersions()` 重新
 * 确认「确实存在严格更新的稳定版」才调用 `updateBundle`，没有就明确回报、绝不
 * 空调一次包管理器。`updateBundle` 自己还会在安装前再校验版本存在 / 带 bundle /
 * 兼容当前 DSH，这里查到的只是校前检查。
 *
 * 状态码约定（路由原样透传，且本函数**永不抛错**）：
 *  - 501：宿主没有 pluginManager 服务（或服务缺能力）—— 无法一键更新；
 *  - 409：正在更新中（单飞）/ 没有可用新版本 / 版本列表读不到；
 *  - 500：updateBundle 抛错，或结果明确失败 / 被取消；
 *  - 200：`{ ok:true, from, to, application, restartRequired, message }`。
 */
export async function applyUpdate(ctx?: Context, requestedVersion?: string): Promise<UpdateApplyResult> {
  if (updateInFlight) {
    return { status: 409, body: { ok: false, error: '正在更新中，请稍候…' } }
  }
  const pm = serviceOf(ctx, 'pluginManager') as PluginManagerLike | undefined
  if (
    pm === undefined
    || typeof pm.updateBundle !== 'function'
  ) {
    return {
      status: 501,
      body: { ok: false, error: '当前 DSH 未提供插件管理器服务，无法一键更新；请复制更新命令手动更新。' },
    }
  }
  // 在第一个 await 之前立起单飞标记：并发的第二个请求立刻被 409 挡住。
  updateInFlight = true
  try {
    const current = currentVersion()
    let target: string | null = null
    if (typeof pm.listVersions === 'function') {
      // 官方 pluginManager 一定有 listVersions：重新查一遍，才是权威目标版本
      let list: Record<string, unknown> | undefined
      try {
        list = asRecord(await pm.listVersions(PACKAGE_NAME))
      } catch (error) {
        return {
          status: 409,
          body: { ok: false, error: `无法查询可用版本：${reasonText(error)}，暂时不能一键更新。` },
        }
      }
      if (list === undefined || list.status !== 'listed') {
        const problem = typeof list?.problem === 'string' ? list.problem : ''
        const reason = typeof list?.reason === 'string' && list.reason.trim() !== ''
          ? list.reason.trim()
          : (problem !== '' ? problem : '版本列表不可用')
        return { status: 409, body: { ok: false, error: `无法查询可用版本：${reason}` } }
      }
      target = pickNewestStableVersion(list.versions, current)
    } else {
      // 仅兼容缺少 listVersions 的精简/桩服务：客户端 hint 或上次检查结果必须
      // 是严格更大的稳定版才用（同样不信任任意版本号，updateBundle 还会再校验）。
      const hint = typeof requestedVersion === 'string' ? requestedVersion.trim() : ''
      for (const candidate of [hint, latestVersion]) {
        if (candidate === null || candidate === '') continue
        if (parseVersion(candidate) === null || !isNewerVersion(candidate, current)) continue
        target = candidate
        break
      }
    }
    if (target === null) {
      // 无新版本：**不调用** updateBundle（这里是「不白跑一次 pnpm」的关键）
      return { status: 409, body: { ok: false, error: '当前没有可用的新版本（只提示严格更大的稳定版）。' } }
    }

    let rawOutcome: unknown
    try {
      rawOutcome = await pm.updateBundle(PACKAGE_NAME, target)
    } catch (error) {
      return { status: 500, body: { ok: false, error: `更新失败：${reasonText(error)}` } }
    }
    const outcome = asRecord(rawOutcome)
    const change = asRecord(outcome?.result)
    const application = typeof change?.application === 'string' ? change.application : ''
    const failed = application === 'failed' || application === 'cancelled' || application === 'overridden'
      || (change !== undefined && change.error !== undefined && application !== 'applied' && application !== 'restart-required')
    if (failed) {
      const message = describeChangeFailure(change, target)
      return {
        status: 500,
        body: {
          ok: false,
          error: message,
          from: typeof outcome?.from === 'string' ? outcome.from : current,
          to: target,
          application: application === '' ? 'failed' : application,
        },
      }
    }
    const from = typeof outcome?.from === 'string' ? outcome.from : current
    const to = typeof outcome?.to === 'string' ? outcome.to : target
    const effectiveApplication = application === '' ? 'applied' : application
    const restartRequired = effectiveApplication === 'restart-required'
    // 清掉旧的检查结果：本进程的 currentVersion() 仍缓存着旧版本号，不清的话
    // 刷新页面会立刻又提示「有更新」，用户会以为更新没成功（进程重启后自然读新版本）。
    latestVersion = null
    checkedAt = Date.now()
    updateChannel = 'registry'
    canUpdate = true
    return {
      status: 200,
      body: {
        ok: true,
        from,
        to,
        application: effectiveApplication,
        restartRequired,
        // 1.4.0 · A5：application 为 restart-required 时，DSH 需要完全重启才加载新包 ——
        // 文案必须如实说明，不能再说「刷新页面后生效」。
        message: restartRequired ? '已更新，需完全重启 DSH 后生效' : '已更新，刷新页面后生效',
      },
    }
  } finally {
    updateInFlight = false
  }
}

/** `/agnes-studio/api/update-check` 的响应形状。 */
export interface UpdateCheckView {
  current: string
  latest: string | null
  hasUpdate: boolean
  /** 检查时间（0 = 还没成功查过）。 */
  checkedAt: number
  changelogHead: string
  command: string
  /** CHANGELOG 没进发布包时给客户端的兜底文案。 */
  changelogNote: string
  /** 是否支持宿主一键更新（pluginManager registry 通道为 true；npm 兜底为 false）。 */
  canUpdate: boolean
  /** 本次更新信息来自哪条检查通道。 */
  channel: 'registry' | 'npm'
}

export function describeUpdate(): UpdateCheckView {
  const current = currentVersion()
  const latest = latestVersion
  return {
    current,
    latest,
    hasUpdate: latest !== null && isNewerVersion(latest, current),
    checkedAt,
    changelogHead: changelogHead(),
    command: updateCommand(),
    changelogNote: '完整更新记录见 npm 页面或仓库 CHANGELOG.md。',
    canUpdate,
    channel: updateChannel,
  }
}
