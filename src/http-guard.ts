/**
 * 本地 HTTP 接口的边界校验（安全加固，v1.1.0）。
 *
 * 背景：插件通过 ctx.webServer.register 把自己的路由挂在 DSH 的 web 服务上，
 * 这些接口默认只监听 127.0.0.1，但**本机浏览器里的任意网页**都能借 CORS 打进来。
 * 2026-11 的安全报告（issue #6）指出的几类问题都源于「请求方可以自定义目标」：
 *   · 代理接口接受自定义 baseUrl → 把已配置的 API Key 发到任意地址
 *   · 文件接口的 filename 未净化 → 路径穿越
 *   · 媒体接口的 id 未校验 → 目录穿越读任意文件
 *   · 素材下载接受任意 URL → SSRF
 *
 * 这里集中放几个纯函数，调用点只需要一行。
 */
import { resolve, sep } from 'node:path'

/** 允许的 id 形状：UUID 或紧凑短标识（不允许 `.`、`/`、`..`）。 */
export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
}

/** 只保留最后一段文件名；带路径分隔符或 `..` 的返回 null。 */
export function safeBasename(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null
  if (value.includes('/') || value.includes('\\')) return null
  if (value === '.' || value === '..') return null
  // 控制字符与空字节一律拒绝
  if (/[\u0000-\u001f]/.test(value)) return null
  return value
}

/**
 * 把 `child` 拼到 `root` 下并确认结果仍落在 `root` 内。
 * 越界返回 null，调用方据此回 400/404。
 */
export function containedPath(root: string, ...segments: string[]): string | null {
  const base = resolve(root)
  for (const segment of segments) {
    if (typeof segment !== 'string' || segment === '') return null
    if (segment === '.' || segment === '..') return null
    if (segment.includes('\u0000')) return null
  }
  const target = resolve(base, ...segments)
  if (target !== base && !target.startsWith(base + sep)) return null
  return target
}

/**
 * SSRF 防护：只允许 http/https，且主机不能是本机/内网/链路本地/云元数据地址。
 *
 * 只做字面量判断（不做 DNS 解析）——解析后再连接仍有 DNS rebinding 窗口，
 * 但挡住 `127.0.0.1`、`169.254.169.254`、`10.*` 这类直白写法已经消掉绝大部分风险，
 * 且不引入异步解析开销。
 */
export function checkOutboundUrl(raw: unknown): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw === '') return { ok: false, reason: '缺少 URL' }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: 'URL 格式不正确' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `只允许 http/https，收到 ${url.protocol}` }
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const blockedNames = new Set([
    'localhost', 'localhost.localdomain', 'metadata', 'metadata.google.internal',
    'instance-data', 'kubernetes.default.svc',
  ])
  if (blockedNames.has(host)) return { ok: false, reason: `不允许访问内网主机：${host}` }
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    return { ok: false, reason: `不允许访问内网主机：${host}` }
  }

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    const priv = a === 0 || a === 10 || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
      || a >= 224
    if (priv) return { ok: false, reason: `不允许访问内网地址：${host}` }
  }
  if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
    return { ok: false, reason: `不允许访问内网地址：${host}` }
  }
  return { ok: true, url }
}

/**
 * 只给「与本服务同源」的页面发 CORS 头。
 *
 * 之前的实现是 `Access-Control-Allow-Origin: *`——本机浏览器里任何一个网页都能
 * 直接读这些接口的响应，等于把本地代理对外公开。现在：Origin 与请求自身的
 * Host/协议一致才回显，否则不下发 ACAO（跨源页面拿不到响应）。
 *
 * @returns 是否放行了该来源
 */
export function applySameOriginCors(
  headers: { origin?: string; host?: string; 'x-forwarded-proto'?: string },
  res: { setHeader(name: string, value: string): void },
): boolean {
  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  const origin = headers.origin
  if (!origin) return true // 同源导航请求不带 Origin
  const host = headers.host
  if (!host) return false
  const proto = headers['x-forwarded-proto'] || 'http'
  const expected = `${proto}://${host}`
  if (origin === expected) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
    return true
  }
  return false
}
