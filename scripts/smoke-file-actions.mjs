/**
 * Smoke checks for the shared file-actions layer (1.3.0 W1-D, item B) plus the
 * canvas envelope checks from item A.
 *
 * The REAL `src/client/file-actions.ts` is imported (Node 24 strips TS types)
 * and exercised against:
 *  - a fake DSH `ctx.get('fileActions')` / `ctx.fileActions` service:
 *    download must call `save(source, 'download')` with an absolute URL and the
 *    given name/mediaType; image copy must call `copyImage(source)`;
 *    cancellation must not fall back; service errors must fall back.
 *  - no service / throwing `ctx.get`: must fall back to the legacy anchor
 *    download and `navigator.clipboard.writeText(originalUrl)` behavior.
 *
 * Source-level assertions then lock the call sites to the helper (no bare
 * anchor downloads / bare clipboard writes left in the converted files) and
 * check the built bundle actually ships the helper.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCanvasEnvelopeChecks } from './smoke-canvas-envelope.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const bundleSource = readFileSync(join(root, 'lib', 'client.js'), 'utf8')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}

// ── minimal DOM / clipboard stubs for the fallback paths ────────────────
const anchors = []
const documentStub = {
  createElement(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      href: '',
      download: '',
      target: '',
      rel: '',
      clicked: false,
      click() { this.clicked = true },
    }
    if (tag === 'a') anchors.push(el)
    return el
  },
  body: {
    appendChild(el) { el.parent = this; return el },
    removeChild(el) { el.parent = null; return el },
  },
}

const written = []
let failClipboard = false
const navigatorStub = {
  clipboard: {
    writeText: async (text) => {
      if (failClipboard) throw new Error('clipboard denied')
      written.push(text)
    },
  },
}

const defineGlobal = (name, value) => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}
defineGlobal('document', documentStub)
defineGlobal('navigator', navigatorStub)
defineGlobal('location', { href: 'http://127.0.0.1:3080/agnes-studio/' })

// Silence the helper's intentional warning on service failures during tests.
const realWarn = console.warn
console.warn = () => {}

const fa = await import(pathToFileURL(join(root, 'src', 'client', 'file-actions.ts')).href)
const {
  setFileActionsContext, getHostFileActions, downloadViaFileActions,
  copyImageViaFileActions, copyTextToClipboard,
} = fa

const ctxWithGet = (service) => ({ get: (name) => (name === 'fileActions' ? service : undefined) })
const makeService = () => {
  const saves = []
  const copies = []
  const service = {
    saves,
    copies,
    saveResult: { status: 'requested' },
    saveError: null,
    copyError: null,
    async save(source, mode) {
      saves.push({ source, mode })
      if (this.saveError) throw this.saveError
      return this.saveResult
    },
    async copyImage(source) {
      copies.push(source)
      if (this.copyError) throw this.copyError
    },
  }
  return service
}

console.log('dsh-agnes-studio canvas envelope smoke test (part A)\n')
await runCanvasEnvelopeChecks(check, bundleSource)

console.log('\ndsh-agnes-studio file-actions smoke test (part B)\n')

check('file-actions.ts exports the helper API',
  typeof setFileActionsContext === 'function'
    && typeof getHostFileActions === 'function'
    && typeof downloadViaFileActions === 'function'
    && typeof copyImageViaFileActions === 'function'
    && typeof copyTextToClipboard === 'function')

// 1) No registered context → legacy anchor fallback, relative URL resolved.
setFileActionsContext(undefined)
anchors.length = 0
let ok = await downloadViaFileActions('/agnes-studio/api/media/x.png', 'x.png')
check('no context → falls back to anchor download',
  ok === true && anchors.length === 1 && anchors[0].clicked === true && anchors[0].download === 'x.png')
check('fallback anchor resolves relative URLs against location.href',
  anchors.length === 1 && anchors[0].href === 'http://127.0.0.1:3080/agnes-studio/api/media/x.png',
  anchors[0]?.href)

// 2) Real service via ctx.get('fileActions') → official save, no anchor.
const service = makeService()
setFileActionsContext(ctxWithGet(service))
anchors.length = 0
ok = await downloadViaFileActions('http://127.0.0.1:3080/agnes-studio/api/media/clip.mp4', 'clip.mp4', 'video/mp4')
check('ctx.get("fileActions") → official save(source, "download")',
  ok === true && service.saves.length === 1 && service.saves[0].mode === 'download'
    && service.saves[0].source.url === 'http://127.0.0.1:3080/agnes-studio/api/media/clip.mp4'
    && service.saves[0].source.name === 'clip.mp4'
    && service.saves[0].source.mediaType === 'video/mp4'
    && anchors.length === 0,
  JSON.stringify(service.saves[0]))

// 3) Service cancellation is a real outcome, not a reason to fall back.
service.saveResult = { status: 'cancelled' }
anchors.length = 0
ok = await downloadViaFileActions('/agnes-studio/api/media/x.png', 'x.png')
check('official save cancelled → returns false without anchor fallback',
  ok === false && anchors.length === 0 && service.saves.length === 2)

// 4) Service throws → graceful fallback to anchor.
service.saveResult = { status: 'requested' }
service.saveError = new Error('network blocked')
anchors.length = 0
ok = await downloadViaFileActions('/agnes-studio/api/media/x.png', 'x.png')
check('official save rejects → falls back to anchor download',
  ok === true && anchors.length === 1 && anchors[0].clicked === true)
service.saveError = null

// 5) ctx without get() exposing `fileActions` directly still works.
const propService = makeService()
setFileActionsContext({ fileActions: propService })
anchors.length = 0
ok = await downloadViaFileActions('/agnes-studio/api/media/x.png', 'x.png')
check('ctx.fileActions property route works',
  ok === true && propService.saves.length === 1 && anchors.length === 0)

// 6) ctx.get throws → treated as unavailable, fallback.
setFileActionsContext({ get() { throw new Error('service lookup failed') } })
anchors.length = 0
ok = await downloadViaFileActions('/agnes-studio/api/media/x.png', 'x.png')
check('throwing ctx.get → degrades to anchor fallback',
  ok === true && anchors.length === 1 && getHostFileActions() === undefined)

// 7) Image copy via official service: absolute source, no text write.
const copyService = makeService()
setFileActionsContext(ctxWithGet(copyService))
written.length = 0
ok = await copyImageViaFileActions('/agnes-studio/api/media/result.png', 'result.png')
check('official copyImage called with absolute URL + name, no clipboard text write',
  ok === true && copyService.copies.length === 1
    && copyService.copies[0].url === 'http://127.0.0.1:3080/agnes-studio/api/media/result.png'
    && copyService.copies[0].name === 'result.png'
    && written.length === 0,
  JSON.stringify(copyService.copies[0]))

// 8) No service → legacy clipboard text write of the ORIGINAL url string.
setFileActionsContext(undefined)
written.length = 0
ok = await copyImageViaFileActions('/agnes-studio/api/media/result.png')
check('no service → copy falls back to navigator.clipboard.writeText(original url)',
  ok === true && written.length === 1 && written[0] === '/agnes-studio/api/media/result.png',
  JSON.stringify(written))

// 9) copyImage rejects (e.g. CORS / no ClipboardItem) → text fallback.
const badCopy = makeService()
badCopy.copyError = new Error('fetch blocked')
setFileActionsContext(ctxWithGet(badCopy))
written.length = 0
ok = await copyImageViaFileActions('https://vendor.example/result.png')
check('official copyImage rejects → falls back to clipboard text copy',
  ok === true && written.length === 1 && written[0] === 'https://vendor.example/result.png')

// 10) Text clipboard helper reports failure instead of lying.
written.length = 0
ok = await copyTextToClipboard('已复制文本')
check('copyTextToClipboard writes text and reports success',
  ok === true && written[0] === '已复制文本')
failClipboard = true
ok = await copyTextToClipboard('不会成功')
check('copyTextToClipboard reports failure when clipboard rejects', ok === false)
failClipboard = false

console.warn = realWarn

// ── source-level call-site assertions ───────────────────────────────────
const readSrc = (file) => readFileSync(join(root, 'src', 'client', file), 'utf8')
const converted = [
  'canvas-panel.tsx', 'image-video-workspace.tsx', 'media-library-panel.tsx',
  'cover-panel.tsx', 'anchor-panel.tsx', 'toolbox-panel.tsx', 'vpt-panel.tsx',
  'panel.tsx', 'drama-renderers.tsx',
]
for (const file of converted) {
  const text = readSrc(file)
  check(`${file}: no bare navigator.clipboard writes left`, !/navigator\.clipboard/.test(text))
  check(`${file}: no bare anchor download left`,
    !/\bdownload\s*:/.test(text) && !/createElement\(['"]a['"]/.test(text))
}
for (const file of converted.filter(f => !['canvas-panel.tsx'].includes(f))) {
  check(`${file}: imports the file-actions helper`, /from '\.\/file-actions'/.test(readSrc(file)))
}

const fileActionsSrc = readSrc('file-actions.ts')
check('file-actions.ts keeps the anchor fallback literal',
  fileActionsSrc.includes('a.download = name') && fileActionsSrc.includes('anchor download'))
check('file-actions.ts resolves fileActions at runtime (no inject change needed)',
  fileActionsSrc.includes("ctx.get('fileActions')") && fileActionsSrc.includes('ctx.fileActions'))

const indexSrc = readSrc('index.ts')
check('client/index.ts registers the file-actions context',
  indexSrc.includes("import { setFileActionsContext } from './file-actions'")
    && /export function apply\([^)]*\)[^{]*\{[\s\S]{0,120}?setFileActionsContext\(ctx\)/.test(indexSrc))
check('client/index.ts still does NOT inject fileActions (optional service must not hang apply)',
  /export const inject = \['slots', 'layout'\]/.test(indexSrc) && !/inject[^;]*fileActions/.test(indexSrc.slice(0, 4000)))

// ── built bundle assertions ─────────────────────────────────────────────
check('bundle ships the file-actions helper and fallback',
  bundleSource.includes('downloadViaFileActions')
    && bundleSource.includes('copyImageViaFileActions')
    && bundleSource.includes('setFileActionsContext')
    && bundleSource.includes('a.download = name'))
check('bundle no longer writes the old result URL through bare clipboard text',
  !bundleSource.includes('writeText(result.url)'))
check('bundle wires the image copy button to the helper',
  bundleSource.includes('copyImageViaFileActions'))

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
