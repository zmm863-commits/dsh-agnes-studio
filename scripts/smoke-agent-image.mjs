/**
 * Headless smoke test for agnes_generate_image's chat image card (1.3.0 W1-A).
 *
 * Verifies the defensive integration with the host's official image envelope:
 *   - image-capable route + attachments service -> render returns a text block plus
 *     one `{ type: 'image', attachment }` block backed by attachments.saveImage()
 *   - no attachments service / image-incapable route / saveImage throws / missing llm
 *     -> tool still succeeds with a text-only render (pure-text fallback, never fails)
 *
 * The host services are the same narrow stubs smoke-host.mjs uses; no real network
 * or DSH host is needed. The generated image itself is a 1x1 PNG returned via
 * b64_json, so the host.call stub stays deterministic.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 这个冒烟会真的让工具把 1x1 测试图落盘到 dataRoot。
// 不隔离的话每跑一次 npm test 就往用户的产物库塞 7 张 1x1 垃圾图（2026-12-17 踩到）。
// 做法（1.4.0 A1 起）：把 DSH_AGNES_STUDIO_DATA 指到本次测试自己的临时目录
// （dataRoot() 调用时读环境变量，显式设置时还会跳过旧 /tmp 迁移），跑完整体删掉。
const isolatedTmp = mkdtempSync(join(tmpdir(), 'dsh-agent-image-smoke-'))
process.env.DSH_AGNES_STUDIO_DATA = isolatedTmp

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = pathToFileURL(join(root, 'lib', 'index.js')).href

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio agent image smoke test\n')

let mod
try {
  mod = await import(entry)
} catch (error) {
  console.error('  ❌ host bundle failed to import:', error.message)
  process.exit(1)
}
check('host bundle exports registerAgentTools', typeof mod.registerAgentTools === 'function')
if (typeof mod.registerAgentTools !== 'function') process.exit(1)

// 1x1 PNG（b64_json 落盘 → 附件字节嗅探能认出 PNG 签名）
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function buildHarness(opts) {
  const state = { saved: [], routeCalls: [], call: null }
  const services = {}
  if (opts.attachments === 'ok' || opts.attachments === 'throws') {
    services.attachments = {
      saveImage: async (input) => {
        state.saved.push(input)
        if (opts.attachments === 'throws') throw new Error('IMAGE_TOO_LARGE: 模拟附件超限')
        return {
          attachmentId: 'att_smoke_1',
          mediaType: input.mediaType,
          bytes: input.data.length,
          width: 1,
          height: 1,
          name: input.name,
        }
      },
    }
  }
  if (opts.llm === 'capable' || opts.llm === 'incapable' || opts.llm === 'throws') {
    services.llm = {
      resolveModelInfo: async (provider, model, signal) => {
        state.routeCalls.push({ provider, model, aborted: signal?.aborted === true })
        if (opts.llm === 'throws') throw new Error('模拟 resolveModelInfo 失败')
        return { inputModalities: opts.llm === 'capable' ? ['text', 'image'] : ['text'] }
      },
    }
  }
  const ctx = {
    get(name) { return services[name] },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
    },
  }
  const registered = new Map()
  const tools = {
    register(definition) {
      registered.set(definition.name, definition)
      return () => { registered.delete(definition.name) }
    },
  }
  const host = {
    resolveKey: async () => 'test-key',
    async call(options) {
      state.call = options
      return { data: [{ b64_json: PNG_BASE64 }] }
    },
  }
  mod.registerAgentTools(ctx, tools, host)
  return { state, definition: registered.get('agnes_generate_image'), registered }
}

const AGENT_IN_HEADER = {
  session: { requestHeader: () => ({ config: { provider: 'mock-provider', model: 'mock-vision' } }) },
  options: { provider: 'mock-provider', model: 'mock-vision' },
}

async function runImage(definition, agent = AGENT_IN_HEADER) {
  const args = { prompt: '一只在窗台上的橘猫', model: 'agnes-image-2.5-flash' }
  const exec = { signal: new AbortController().signal, agent, callId: 'call_smoke_1' }
  const result = await definition.execute(args, exec)
  const blocks = definition.output.render(args, result)
  return { result, blocks }
}

// ── 1. image-capable + attachments → text + image block ────────────────
{
  const h = buildHarness({ attachments: 'ok', llm: 'capable' })
  check('agnes_generate_image is registered', h.definition !== undefined && h.registered.size === 4,
    `got ${h.registered.size} tools`)
  if (h.definition === undefined) {
    console.log(`\nFAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }
  check('output schema can carry an image attachment reference',
    typeof h.definition.output.schema?.properties?.image === 'object')
  const { result, blocks } = await runImage(h.definition)
  check('tool still succeeds and reports a persisted path',
    result.ok === true && result.kind === 'image' && typeof result.path === 'string' && result.path !== ''
    && typeof result.absolutePath === 'string' && existsSync(result.absolutePath),
    JSON.stringify({ ok: result.ok, kind: result.kind, path: result.path }))
  check('host.call used the image endpoint', h.state.call?.endpoint === '/v1/images/generations')
  check('route was resolved from the session request header',
    h.state.routeCalls.length === 1
    && h.state.routeCalls[0].provider === 'mock-provider'
    && h.state.routeCalls[0].model === 'mock-vision',
    JSON.stringify(h.state.routeCalls))
  check('attachments.saveImage was called with PNG bytes',
    h.state.saved.length === 1
    && h.state.saved[0].mediaType === 'image/png'
    && h.state.saved[0].data.length > 0
    && h.state.saved[0].name.endsWith('.png'),
    JSON.stringify({ mediaType: h.state.saved[0]?.mediaType, name: h.state.saved[0]?.name }))
  check('render emits a text block first', blocks[0]?.type === 'text' && typeof blocks[0].text === 'string')
  check('text summary still carries the workspace path',
    String(blocks[0]?.text ?? '').includes(result.path))
  const images = blocks.filter(b => b.type === 'image')
  check('render emits exactly one image block', images.length === 1, `got ${images.length}`)
  const attachment = images[0]?.attachment
  check('image block carries the durable attachment reference',
    attachment?.attachmentId === 'att_smoke_1'
    && attachment?.mediaType === 'image/png'
    && Number.isFinite(attachment?.bytes) && Number.isFinite(attachment?.width) && Number.isFinite(attachment?.height),
    JSON.stringify(attachment))
  check('result schema value carries the image reference', result.image?.attachmentId === 'att_smoke_1')
}

// ── 2. no attachments service → text only ──────────────────────────────
{
  const h = buildHarness({ attachments: 'none', llm: 'capable' })
  const { result, blocks } = await runImage(h.definition)
  check('missing attachments: tool still succeeds', result.ok === true && existsSync(result.absolutePath))
  check('missing attachments: render has text blocks only', blocks.length > 0 && blocks.every(b => b.type === 'text'),
    JSON.stringify(blocks.map(b => b.type)))
  check('missing attachments: result omits the image reference', result.image === undefined)
}

// ── 3. route does not declare image input → text only, no save ─────────
{
  const h = buildHarness({ attachments: 'ok', llm: 'incapable' })
  const { result, blocks } = await runImage(h.definition)
  check('incapable route: tool still succeeds', result.ok === true && existsSync(result.absolutePath))
  check('incapable route: render has text blocks only', blocks.every(b => b.type === 'text'),
    JSON.stringify(blocks.map(b => b.type)))
  check('incapable route: attachment was never saved', h.state.saved.length === 0)
  check('incapable route: result omits the image reference', result.image === undefined)
}

// ── 4. attachments.saveImage throws → still succeed with text only ─────
{
  const h = buildHarness({ attachments: 'throws', llm: 'capable' })
  const { result, blocks } = await runImage(h.definition)
  check('saveImage failure: tool still succeeds', result.ok === true && existsSync(result.absolutePath))
  check('saveImage failure: save was attempted', h.state.saved.length === 1)
  check('saveImage failure: render has text blocks only', blocks.every(b => b.type === 'text'),
    JSON.stringify(blocks.map(b => b.type)))
  check('saveImage failure: result omits the image reference', result.image === undefined)
}

// ── 5. missing llm service / resolveModelInfo throws → text only ───────
{
  const h = buildHarness({ attachments: 'ok', llm: 'none' })
  const { result, blocks } = await runImage(h.definition)
  check('missing llm: tool still succeeds', result.ok === true)
  check('missing llm: render has text blocks only', blocks.every(b => b.type === 'text'))
  check('missing llm: attachment was never saved', h.state.saved.length === 0)

  const hThrow = buildHarness({ attachments: 'ok', llm: 'throws' })
  const out = await runImage(hThrow.definition)
  check('resolveModelInfo throws: tool still succeeds', out.result.ok === true)
  check('resolveModelInfo throws: render has text blocks only', out.blocks.every(b => b.type === 'text'))
  check('resolveModelInfo throws: attachment was never saved', hThrow.state.saved.length === 0)
}

// ── 6. route falls back to agent.options when requestHeader has no config
{
  const h = buildHarness({ attachments: 'ok', llm: 'capable' })
  const agent = {
    session: { requestHeader: () => undefined },
    options: { provider: 'option-provider', model: 'option-model' },
  }
  const { blocks } = await runImage(h.definition, agent)
  check('route falls back to agent.options',
    h.state.routeCalls.length === 1
    && h.state.routeCalls[0].provider === 'option-provider'
    && h.state.routeCalls[0].model === 'option-model',
    JSON.stringify(h.state.routeCalls))
  check('options-derived route still renders the image block',
    blocks.some(b => b.type === 'image'))
}

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')

// 清理隔离出来的临时 dataRoot（测试图不留在用户数据目录里）。
process.on('exit', () => { try { rmSync(isolatedTmp, { recursive: true, force: true }) } catch { /* ignore */ } })
