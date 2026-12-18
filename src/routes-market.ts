/**
 * 1.4.0 · 市场新面孔：模型能力表 / 剪映草稿导出 / 成片质检 / 复刻项目 路由。
 *
 * 由 index.ts 的 V14 统一入口按顺序调用；返回 null 表示「这个路径不归我管」。
 *  - GET  /agnes-studio/api/capabilities/models  → {ok:true, models: MODEL_CAPABILITIES}
 *  - POST /agnes-studio/api/jianying/export      → {drama_id, kind?:'draft'|'clip-pack'}
 *  - POST /agnes-studio/api/recon/check          → {drama_id}
 *  - POST /agnes-studio/api/remake/create        → 见 remake-engine.createRemakeProject
 *
 * 所有 drama_id 由各引擎做 isSafeId + containedPath 校验；这里只做请求形状的校验与 JSON 解析。
 */
import type { V14RouteHandler } from './v14-host.js'
import { MODEL_CAPABILITIES } from './model-capabilities.js'
import { exportClipPack, exportJianyingDraft, JIANYING_NOTE } from './jianying-engine.js'
import { reconDrama } from './recon-engine.js'
import { createRemakeProject } from './remake-engine.js'

const P_CAPABILITIES = '/agnes-studio/api/capabilities/models'
const P_JIANYING_EXPORT = '/agnes-studio/api/jianying/export'
const P_RECON_CHECK = '/agnes-studio/api/recon/check'
const P_REMAKE_CREATE = '/agnes-studio/api/remake/create'

function methodNotAllowed(): { status: number; data: any } {
  return { status: 405, data: { ok: false, error: 'method not allowed' } }
}

/** 只解析一次请求体；非法 JSON 返回可读 400 而不是让 500 冒出去。 */
async function readBodyJson(c: { readJson: () => Promise<any> }): Promise<{ ok: true; body: any } | { ok: false; error: string }> {
  try {
    const body = await c.readJson()
    return { ok: true, body: body === null || typeof body !== 'object' || Array.isArray(body) ? {} : body }
  } catch (e) {
    return { ok: false, error: `请求体不是合法 JSON：${e instanceof Error ? e.message : String(e)}` }
  }
}

export const handleMarketRoute: V14RouteHandler = async c => {
  // ── 模型能力表（只读）───────────────────────────────────────────────────
  if (c.path === P_CAPABILITIES) {
    if (c.method !== 'GET') return methodNotAllowed()
    return { status: 200, data: { ok: true, models: MODEL_CAPABILITIES } }
  }

  // ── 成片导出：剪映草稿（beta）/ 剪辑素材包 ─────────────────────────────
  if (c.path === P_JIANYING_EXPORT) {
    if (c.method !== 'POST') return methodNotAllowed()
    const parsed = await readBodyJson(c)
    if (!parsed.ok) return { status: 400, data: { ok: false, error: parsed.error } }
    const body = parsed.body as Record<string, unknown>
    const kindRaw = body.kind
    if (kindRaw !== undefined && kindRaw !== null && kindRaw !== 'draft' && kindRaw !== 'clip-pack') {
      return { status: 400, data: { ok: false, error: `未知导出类型「${String(kindRaw)}」（可用：draft / clip-pack）` } }
    }
    const kind = kindRaw === 'clip-pack' ? 'clip-pack' : 'draft'
    const outcome = kind === 'clip-pack'
      ? await exportClipPack(body.drama_id)
      : await exportJianyingDraft(body.drama_id)
    if (!outcome.ok) return { status: outcome.status, data: { ok: false, error: outcome.error, note: JIANYING_NOTE } }
    return { status: 200, data: { ...outcome, note: JIANYING_NOTE } }
  }

  // ── 成片质检 3.0（只给建议，不改任务状态）──────────────────────────────
  if (c.path === P_RECON_CHECK) {
    if (c.method !== 'POST') return methodNotAllowed()
    const parsed = await readBodyJson(c)
    if (!parsed.ok) return { status: 400, data: { ok: false, error: parsed.error } }
    const body = parsed.body as Record<string, unknown>
    const outcome = await reconDrama(body.drama_id, c.host)
    if (!outcome.ok) {
      return {
        status: outcome.status,
        data: { ok: false, error: outcome.error, ...(outcome.report !== undefined ? { report: outcome.report } : {}) },
      }
    }
    return { status: 200, data: outcome }
  }

  // ── 视频解析 → 镜头清单 → 一键建复刻项目（不自动付费生成）──────────────
  if (c.path === P_REMAKE_CREATE) {
    if (c.method !== 'POST') return methodNotAllowed()
    const parsed = await readBodyJson(c)
    if (!parsed.ok) return { status: 400, data: { ok: false, error: parsed.error } }
    const outcome = createRemakeProject(parsed.body)
    if (!outcome.ok) return { status: outcome.status, data: { ok: false, error: outcome.error } }
    return { status: 200, data: outcome }
  }

  return null
}
