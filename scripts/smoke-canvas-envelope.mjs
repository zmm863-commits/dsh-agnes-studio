/**
 * Smoke checks for the canvas export/import envelope (1.3.0 W1-D, item A).
 *
 * Two layers:
 *  1. Behavior: import the REAL `src/client/canvas.ts` (Node 24 strips TS types)
 *     and exercise serializeCanvas / parseCanvasEnvelope — valid envelope,
 *     legacy bare CanvasDoc, wrong type, future version, malformed JSON,
 *     malformed doc structure.
 *  2. Build artifact: assert the built `lib/client.js` actually ships the
 *     envelope markers, the export/import toolbar labels and the hidden file
 *     input (tsdown could tree-shake / build.mjs could drop them).
 *
 * Standalone: `node scripts/smoke-canvas-envelope.mjs`
 * Also imported by scripts/smoke-file-actions.mjs so one command covers both.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const bundlePath = join(root, 'lib', 'client.js')

/**
 * Run all canvas envelope checks.
 * @param {(label: string, ok: boolean, detail?: string) => void} check - assertion sink.
 * @param {string} [bundleSource] - preloaded lib/client.js text.
 */
export async function runCanvasEnvelopeChecks(check, bundleSource) {
  const source = bundleSource ?? readFileSync(bundlePath, 'utf8')
  // Import the real source module rather than a copied implementation. If the
  // module touched __AGNES_VERSION__ at evaluation time without a typeof guard,
  // this import itself would throw ReferenceError — so a successful import is
  // also the regression check for "client bundle must load outside the build".
  const canvas = await import(pathToFileURL(join(root, 'src', 'client', 'canvas.ts')).href)
  const { serializeCanvas, parseCanvasEnvelope, createStarterDoc, CANVAS_FILE_TYPE, CANVAS_ENVELOPE_VERSION } = canvas

  check('canvas.ts imports without build-time __AGNES_VERSION__', typeof serializeCanvas === 'function')
  check('canvas exports typed envelope constants',
    CANVAS_FILE_TYPE === 'dsh-agnes-studio/canvas' && CANVAS_ENVELOPE_VERSION === 1,
    `${CANVAS_FILE_TYPE} / ${CANVAS_ENVELOPE_VERSION}`)

  const doc = createStarterDoc()
  const envelope = serializeCanvas(doc)
  check('serializeCanvas emits type + version + source + doc',
    envelope.type === CANVAS_FILE_TYPE
      && envelope.version === 1
      && envelope.source?.app === 'dsh-agnes-studio'
      && typeof envelope.source?.version === 'string'
      && envelope.source.version.length > 0
      && typeof envelope.source?.exportedAt === 'string'
      && !Number.isNaN(Date.parse(envelope.source.exportedAt))
      && Array.isArray(envelope.doc?.nodes),
    JSON.stringify({ type: envelope.type, version: envelope.version, source: envelope.source }))
  check('serializeCanvas keeps the doc (does not mutate it)',
    envelope.doc === doc && doc.version === 1 && Array.isArray(doc.nodes))

  const round = parseCanvasEnvelope(JSON.stringify(envelope))
  check('valid envelope parses back into the same graph',
    round.ok === true
      && round.doc.version === 1
      && round.doc.nodes.length === doc.nodes.length
      && round.doc.nodes[0].id === doc.nodes[0].id
      && round.doc.edges.length === doc.edges.length
      && round.doc.viewport.scale === doc.viewport.scale)
  check('valid envelope is not flagged as legacy', round.ok === true && round.legacy !== true)

  // Backwards compatibility: pre-1.3 exports/localStorage snapshots are a bare
  // CanvasDoc ({ version: 1, nodes: [...] }) with no envelope.
  const legacy = parseCanvasEnvelope(JSON.stringify(doc))
  check('bare legacy CanvasDoc still imports',
    legacy.ok === true && legacy.legacy === true && legacy.doc.nodes.length === doc.nodes.length)

  // Failure classes must be distinguishable and readable.
  const wrongType = parseCanvasEnvelope(JSON.stringify({ ...envelope, type: 'some-other/tool' }))
  check('wrong envelope type is rejected with a readable hint',
    wrongType.ok === false && wrongType.code === 'wrong-type'
      && wrongType.error === '这不是泡泡猫画布的导出文件',
    JSON.stringify(wrongType))

  const future = parseCanvasEnvelope(JSON.stringify({ ...envelope, version: 2 }))
  check('future envelope version gives the "upgrade plugin" hint',
    future.ok === false && future.code === 'future-version'
      && future.error.includes('v2')
      && future.error.includes('只支持 v1')
      && future.error.includes('请升级插件'),
    JSON.stringify(future))

  const badJson = parseCanvasEnvelope('{ definitely not json')
  check('malformed JSON is rejected', badJson.ok === false && badJson.code === 'invalid-json')

  const badDoc = parseCanvasEnvelope(JSON.stringify({ ...envelope, doc: { version: 1, nodes: 'oops' } }))
  check('envelope with invalid doc structure is rejected',
    badDoc.ok === false && badDoc.code === 'invalid-doc')

  const badNode = parseCanvasEnvelope(JSON.stringify({
    type: CANVAS_FILE_TYPE, version: 1, source: envelope.source,
    doc: { version: 1, nodes: [{ id: 'n1', kind: 'not-a-kind', x: 0, y: 0 }], edges: [], viewport: { x: 0, y: 0, scale: 1 }, updatedAt: 1 },
  }))
  check('envelope with an unknown node kind is rejected (no half-broken canvas)',
    badNode.ok === false && badNode.code === 'invalid-doc')

  const legacyBad = parseCanvasEnvelope(JSON.stringify({
    version: 1, nodes: [{ kind: 'image', x: 'not-a-number' }],
  }))
  check('bare doc with structurally broken nodes is rejected',
    legacyBad.ok === false && legacyBad.code === 'invalid-doc')

  const notObject = parseCanvasEnvelope('[1,2,3]')
  check('non-object JSON is rejected', notObject.ok === false && notObject.code === 'invalid-doc')

  // Bundle-level assertions: the shipped client must actually contain the new
  // envelope logic and the toolbar / hidden-input wiring.
  check('client bundle ships canvas envelope type + readable errors',
    source.includes('dsh-agnes-studio/canvas')
      && source.includes('这不是泡泡猫画布的导出文件')
      && source.includes('画布文件版本较新')
      && source.includes('请升级插件'))
  check('client bundle ships canvas export/import toolbar and hidden file input',
    source.includes('serializeCanvas')
      && source.includes('parseCanvasEnvelope')
      && source.includes('"导出"')
      && source.includes('"导入"')
      && source.includes('agc-import-input'))
}

// ── standalone runner ───────────────────────────────────────────────────
const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href

if (isMain) {
  const failures = []
  const check = (label, ok, detail) => {
    if (ok) console.log(`  ✅ ${label}`)
    else {
      console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
      failures.push(label)
    }
  }
  console.log('dsh-agnes-studio canvas envelope smoke test\n')
  await runCanvasEnvelopeChecks(check)
  console.log('')
  if (failures.length > 0) {
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }
  console.log('All checks passed.')
}
