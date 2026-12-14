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
 */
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

/** 定时器句柄，便于在插件 dispose 时停掉（Node 的 timer 有 unref，不留悬挂）。 */
let firstTimer: ReturnType<typeof setTimeout> | null = null
let intervalTimer: ReturnType<typeof setInterval> | null = null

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
 */
export async function checkForUpdate(): Promise<void> {
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
    try {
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
    } finally {
      clearTimeout(timeout)
    }
  } catch {
    // 失败完全静默：不重试、不打日志。网络问题是常态（离线、代理、镜像），
    // 插件的其它功能一次都不该被它影响。
  }
}

/**
 * 启动 24h 定时检查。**绝不 await、绝不在启动同步路径上做网络 I/O。**
 * @param onChecked - 每次检查结束后回调（拿到新结果时给客户端一个刷新机会）；可省略。
 */
export function startUpdateCheck(onChecked?: () => void): void {
  if (firstTimer !== null || intervalTimer !== null) return
  const run = async (): Promise<void> => {
    const before = latestVersion
    await checkForUpdate()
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
  }
}
