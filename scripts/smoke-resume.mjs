#!/usr/bin/env node
/**
 * Smoke test for 1.4.0 A9: resume a remote video task after a page refresh.
 *
 * What it proves (no DSH host, no network, fake localStorage + fetch):
 *   1. `loadJobs` marks persisted running/queued jobs interrupted and NEVER polls
 *      by itself; a running video job with `remoteId` keeps it (and its
 *      `providerModel`) and says it can be queried manually.
 *   2. `queue.resumeRemote` only calls the host proxy GET `/agnesapi?...` with the
 *      stored `remoteId` and `model_name` — it never POSTs `/v1/videos`, so a
 *      refresh + resume cannot submit (and pay for) a second video.
 *   3. completed → done + resultUrl; failed → failed + readable error; still
 *      running → running + progress; missing remoteId / non-video → readable
 *      rejection.
 *   4. `ctl.attachRemote` writes `remoteId` + `providerModel` and persists
 *      immediately, so a refresh right after submission keeps the task
 *      resumable; `retry` clears them because retry re-submits.
 *   5. The built `lib/client.js` ships `resumeRemote`, `remoteId`/`resultUrl`
 *      and the two-argument `pollVideoStatus(videoId, model)`.
 *
 * Node 22.18+ strips TypeScript types natively (no build step needed for the
 * pure client modules). Run after `npm run bundle` like the other smokes.
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const JOBS_KEY = 'agnes-studio-jobs'

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}
const finish = () => {
  console.log('')
  if (failures.length > 0) {
    console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
    process.exit(1)
  }
  console.log('All checks passed.')
}

// ── Browser globals the queue reads ─────────────────────────────────────────
const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)) },
  removeItem: (k) => { store.delete(k) },
  clear: () => { store.clear() },
}

const videoParams = (model = 'agnes-video-2.5') => ({
  kind: 'video', prompt: '烟花', model, mode: 'text', seconds: '5', size: '720P', ratio: '16:9',
})
const imageParams = () => ({
  kind: 'image', prompt: '猫', model: 'agnes-image-2.5-flash', size: '1024x1024', ratio: '1:1', seeds: [1], batch: 1,
})
const base = (id, kind, status, extra = {}) => ({
  id, kind, label: id, params: kind === 'video' ? videoParams() : imageParams(),
  status, createdAt: Date.now() - 60_000, ...extra,
})

// Pre-refresh state: mix of running, queued, interrupted and failed jobs.
const seed = [
  base('j-video-run-remote', 'video', 'running', { remoteId: 'vid-run', providerModel: 'agnes-video-2.5' }),
  base('j-video-run-plain', 'video', 'running'),
  base('j-image-run', 'image', 'running'),
  base('j-video-queued', 'video', 'queued'),
  base('j-video-ok', 'video', 'interrupted', { remoteId: 'vid-ok', providerModel: 'agnes-video-2.5' }),
  base('j-video-fail', 'video', 'interrupted', { remoteId: 'vid-fail', providerModel: 'MiniMax-H3' }),
  base('j-video-pending', 'video', 'interrupted', { remoteId: 'vid-pending' }),
  base('j-video-noremote', 'video', 'interrupted'),
  base('j-image-remote', 'image', 'interrupted', { remoteId: 'vid-image' }),
  base('j-video-throw', 'video', 'interrupted', { remoteId: 'vid-throw', providerModel: 'agnes-video-2.5' }),
  base('j-video-slow', 'video', 'interrupted', { remoteId: 'vid-slow', providerModel: 'agnes-video-2.5' }),
  base('j-video-retry', 'video', 'failed', { remoteId: 'vid-retry', providerModel: 'agnes-video-2.5', error: '旧的失败' }),
  base('j-video-manual', 'video', 'interrupted'),
]
localStorage.setItem(JOBS_KEY, JSON.stringify(seed))

// ── Fake host proxy (fetch) ─────────────────────────────────────────────────
const calls = []
let handler = async () => ({ body: { status: 'running', progress: 0 } })
globalThis.fetch = async (url, init = {}) => {
  let payload
  try { payload = typeof init.body === 'string' ? JSON.parse(init.body) : undefined } catch { payload = undefined }
  const call = {
    url: String(url),
    httpMethod: init.method || 'GET',
    endpoint: String(payload?.endpoint ?? ''),
    proxyMethod: payload?.method,
    params: payload?.params,
  }
  calls.push(call)
  const out = await handler(call)
  if (out?.networkError) throw new Error(out.networkError)
  const status = out?.status ?? 200
  const text = JSON.stringify(out?.body ?? {})
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text),
    text: async () => text,
  }
}

const persisted = (id) => {
  try {
    const rows = JSON.parse(localStorage.getItem(JOBS_KEY) || '[]')
    return Array.isArray(rows) ? rows.find(j => j.id === id) : undefined
  } catch { return undefined }
}
const waitFor = async (fn, timeoutMs = 1500) => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await new Promise(r => setTimeout(r, 10))
  }
  return false
}

console.log('dsh-agnes-studio video-resume smoke test\n')

let mod
try {
  mod = await import(pathToFileURL(join(root, 'src', 'client', 'queue.ts')).href)
} catch (error) {
  // Node < 22.18 cannot strip types: fall back to the built bundle markers only.
  console.log(`  ⚠️  cannot import src/client/queue.ts in this Node (${error.message}); falling back to bundle assertions`)
  mod = null
}

if (mod !== null) {
  const { queue } = mod
  check('queue module exports resumeRemote', typeof queue.resumeRemote === 'function')
  check('queue module exports attachRemote', typeof queue.attachRemote === 'function')

  // ── 1. loadJobs: interrupted, remoteId preserved, no automatic polling ──
  const snapshot = queue.snapshot()
  check('refresh marks running/queued jobs interrupted',
    snapshot.find(j => j.id === 'j-video-run-plain')?.status === 'interrupted'
    && snapshot.find(j => j.id === 'j-image-run')?.status === 'interrupted'
    && snapshot.find(j => j.id === 'j-video-queued')?.status === 'interrupted')
  const runRemote = snapshot.find(j => j.id === 'j-video-run-remote')
  check('running video keeps remoteId + providerModel and stays interrupted',
    runRemote?.status === 'interrupted'
    && runRemote?.remoteId === 'vid-run'
    && runRemote?.providerModel === 'agnes-video-2.5',
    JSON.stringify(runRemote))
  check('resumable interruption message points to manual resume',
    String(runRemote?.error || '').includes('继续查询'), String(runRemote?.error))
  check('non-remote interruption keeps the old message',
    String(snapshot.find(j => j.id === 'j-video-run-plain')?.error || '').includes('未继续执行'))
  check('refresh never polls by itself', calls.length === 0, `fetch calls: ${calls.length}`)

  // ── 2. completed → done + resultUrl; only the status endpoint ────────────
  handler = async () => ({ body: { status: 'completed', url: 'https://cdn.example/ok.mp4', progress: 100 } })
  await queue.resumeRemote('j-video-ok')
  let job = queue.snapshot().find(j => j.id === 'j-video-ok')
  check('resume completed -> done with resultUrl', job?.status === 'done' && job?.resultUrl === 'https://cdn.example/ok.mp4', JSON.stringify(job))
  check('resume keeps remoteId after completion', job?.remoteId === 'vid-ok' && job?.providerModel === 'agnes-video-2.5')
  const callOk = calls[calls.length - 1]
  check('resume polls /agnesapi with video_id + provider model',
    callOk.endpoint.startsWith('/agnesapi?')
    && callOk.endpoint.includes('video_id=vid-ok')
    && callOk.endpoint.includes('model_name=agnes-video-2.5')
    && callOk.proxyMethod === 'GET'
    && callOk.httpMethod === 'POST'
    && callOk.url === '/agnes-studio/api/proxy',
    JSON.stringify(callOk))
  check('resume never POSTs /v1/videos (no resubmission)',
    !calls.some(c => c.endpoint.includes('/v1/videos')))
  check('done state persisted with resultUrl',
    persisted('j-video-ok')?.status === 'done' && persisted('j-video-ok')?.resultUrl === 'https://cdn.example/ok.mp4')

  // ── 3. failed → failed + readable error ─────────────────────────────────
  handler = async () => ({ body: { status: 'failed', error: 'content blocked', progress: 30 } })
  await queue.resumeRemote('j-video-fail')
  job = queue.snapshot().find(j => j.id === 'j-video-fail')
  check('resume failed -> failed with readable error',
    job?.status === 'failed' && job?.error === 'content blocked', JSON.stringify(job))
  check('failed resume used the stored provider model',
    calls[calls.length - 1].endpoint.includes('model_name=MiniMax-H3'), calls[calls.length - 1].endpoint)
  check('failed state persisted', persisted('j-video-fail')?.status === 'failed' && persisted('j-video-fail')?.error === 'content blocked')

  // ── 4. still running → running + progress; default model when absent ─────
  handler = async () => ({ body: { status: 'processing', progress: 42 } })
  await queue.resumeRemote('j-video-pending')
  job = queue.snapshot().find(j => j.id === 'j-video-pending')
  check('resume in-progress -> running with progress',
    job?.status === 'running' && job?.progress === 42 && job?.error === undefined, JSON.stringify(job))
  check('pollVideoStatus defaults to agnes-video-2.5-flash when model is absent',
    calls[calls.length - 1].endpoint.includes('model_name=agnes-video-2.5-flash'), calls[calls.length - 1].endpoint)

  // A second manual resume on the still-running job continues to completion.
  handler = async () => ({ body: { status: 'completed', url: 'https://cdn.example/pending.mp4', progress: 100 } })
  await queue.resumeRemote('j-video-pending')
  job = queue.snapshot().find(j => j.id === 'j-video-pending')
  check('second manual resume finishes a pending job',
    job?.status === 'done' && job?.resultUrl === 'https://cdn.example/pending.mp4', JSON.stringify(job))

  // ── 5. readable rejections (never touch the network) ────────────────────
  const before = calls.length
  let errNoRemote = ''
  try { await queue.resumeRemote('j-video-noremote') } catch (e) { errNoRemote = e instanceof Error ? e.message : String(e) }
  check('resume without remoteId rejects readably',
    errNoRemote.includes('远程任务 ID'), errNoRemote)
  let errImage = ''
  try { await queue.resumeRemote('j-image-remote') } catch (e) { errImage = e instanceof Error ? e.message : String(e) }
  check('resume rejects non-video jobs readably', errImage.includes('只有视频任务'), errImage)
  let errMissing = ''
  try { await queue.resumeRemote('does-not-exist') } catch (e) { errMissing = e instanceof Error ? e.message : String(e) }
  check('resume of an unknown job rejects readably', errMissing.includes('找不到'), errMissing)
  check('rejected resumes made no network calls', calls.length === before, `${before} -> ${calls.length}`)

  // ── 6. poller exception → failed + readable error (remoteId kept) ────────
  handler = async () => ({ networkError: 'network down' })
  await queue.resumeRemote('j-video-throw')
  job = queue.snapshot().find(j => j.id === 'j-video-throw')
  check('poller failure marks failed with readable error',
    job?.status === 'failed' && job?.error === 'network down' && job?.remoteId === 'vid-throw', JSON.stringify(job))

  // ── 7. double-click protection ──────────────────────────────────────────
  let releaseSlow
  const slowGate = new Promise(resolve => { releaseSlow = resolve })
  handler = async (call) => {
    if (call.endpoint.includes('vid-slow')) {
      await slowGate
      return { body: { status: 'completed', url: 'https://cdn.example/slow.mp4', progress: 100 } }
    }
    return { body: { status: 'failed', error: 'unexpected' } }
  }
  const first = queue.resumeRemote('j-video-slow')
  await new Promise(r => setTimeout(r, 10))
  let errDouble = ''
  try { await queue.resumeRemote('j-video-slow') } catch (e) { errDouble = e instanceof Error ? e.message : String(e) }
  check('concurrent resume is rejected readably', errDouble.includes('正在查询'), errDouble)
  releaseSlow()
  await first
  check('first resume completes after the concurrent click', queue.snapshot().find(j => j.id === 'j-video-slow')?.status === 'done')

  // ── 8. attachRemote persists immediately; retry clears it ───────────────
  let attachPersistedNow = false
  let sawJobId = false
  queue.setExecutor(async (j, ctl) => {
    sawJobId = ctl.jobId === j.id
    ctl.attachRemote('vid-attached', 'agnes-video-2.5')
    attachPersistedNow = persisted(j.id)?.remoteId === 'vid-attached'
      && persisted(j.id)?.providerModel === 'agnes-video-2.5'
    return 'done'
  })
  const rec = queue.enqueue('video', '续查冒烟', videoParams('agnes-video-2.5'))
  await waitFor(() => queue.snapshot().find(j => j.id === rec.id)?.status === 'done')
  const attached = queue.snapshot().find(j => j.id === rec.id)
  check('executor control exposes jobId and attachRemote', sawJobId)
  check('attachRemote persists remoteId + providerModel immediately', attachPersistedNow)
  check('finished job keeps remoteId for a later manual resume',
    attached?.status === 'done' && attached?.remoteId === 'vid-attached' && attached?.providerModel === 'agnes-video-2.5',
    JSON.stringify(attached))

  queue.setExecutor(null)
  queue.attachRemote('j-video-manual', 'vid-manual', 'agnes-video-2.5')
  check('queue.attachRemote persists on an interrupted job',
    persisted('j-video-manual')?.remoteId === 'vid-manual' && persisted('j-video-manual')?.providerModel === 'agnes-video-2.5')

  queue.retry('j-video-retry')
  const retried = queue.snapshot().find(j => j.id === 'j-video-retry')
  check('retry clears remoteId/providerModel (it re-submits)',
    retried?.status === 'queued' && retried?.remoteId === undefined && retried?.providerModel === undefined,
    JSON.stringify(retried))
  check('no request ever submitted a new video during the whole smoke',
    !calls.some(c => c.endpoint.includes('/v1/videos')))
} else {
  console.log('  (runtime queue checks skipped — Node too old for TS type stripping)')
}

// ── 9. Built artifact carries the shipped API ───────────────────────────────
const bundlePath = join(root, 'lib', 'client.js')
if (!existsSync(bundlePath)) {
  check('lib/client.js exists (run npm run bundle first)', false)
} else {
  const source = readFileSync(bundlePath, 'utf8')
  check('bundle ships queue.resumeRemote', source.includes('resumeRemote'))
  check('bundle ships remoteId / providerModel / resultUrl fields',
    source.includes('remoteId') && source.includes('providerModel') && source.includes('resultUrl'))
  check('bundle ships attachRemote', source.includes('attachRemote'))
  check('bundle ships pollVideoStatus(videoId, model)',
    /function pollVideoStatus\(videoId, model\)/.test(source)
    && source.includes('model_name=${encodeURIComponent('))
  check('bundle keeps the default agnes-video-2.5-flash model',
    source.includes('agnes-video-2.5-flash'))
}

finish()
