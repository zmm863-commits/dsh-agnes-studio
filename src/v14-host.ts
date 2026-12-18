/**
 * 1.4.0 周期共享契约：宿主路由处理器接口。
 *
 * 每个新功能域（存储 / 音频 / 市场）各自实现一个 `V14RouteHandler`，
 * 由 index.ts 在统一的入口处按顺序调用；返回 null 表示「这个路径不归我管」。
 * 这样多个功能包可以并行开发而不必同时修改 index.ts 的巨型 handler。
 */
export interface V14Host {
  /** 解析某厂商的 API Key（未配置时抛可读错误）。 */
  resolveKey(vendor: string): Promise<string>
  /** 调厂商上游接口，返回解析后的 JSON。 */
  call(vendor: string, endpoint: string, opts?: {
    method?: 'GET' | 'POST'
    body?: unknown
    timeoutMs?: number
  }): Promise<any>
  /** 解析非厂商凭据（如 MIMO_API_KEY）。 */
  resolveCredential(name: string, envName: string): Promise<string>
  /** 视觉模型调用（图片/文本消息 → 文本）。 */
  callVision(
    messages: Array<{ role: 'system' | 'user'; content: unknown }>,
    opts?: { maxTokens?: number },
  ): Promise<string>
  /** 语音识别（WAV 字节 → 文本）；宿主没有该服务时抛可读错误。 */
  callSpeech(wav: Uint8Array): Promise<string>
}

export interface V14RouteContext {
  method: string
  /** pathname（不含 query）。 */
  path: string
  /** 完整 URL（含 query），可直接读 searchParams。 */
  url: URL
  /** 仅当确实需要 body 时才调用；只应调用一次。 */
  readJson: () => Promise<any>
  host: V14Host
}

export interface V14RouteResult {
  status: number
  data: any
}

export type V14RouteHandler = (c: V14RouteContext) => Promise<V14RouteResult | null>
