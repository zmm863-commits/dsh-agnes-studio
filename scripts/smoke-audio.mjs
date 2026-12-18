/**
 * 1.4.0 · 音频与短剧宿主（P2 包）冒烟测试。
 *
 * 不触网：外部 API 全部用假 host / 假 fetch 验证请求构造与错误可读性；
 * 本地能力用真实 ffmpeg 生成测试音验证混音、音效、清洗与成片合成。
 * 直接用 Node 24 的类型擦除 + 解析钩子加载 src/*.ts，无需先构建。
 */
import { registerHooks } from 'node:module'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { tmpdir } from 'node:os'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL) {
      const parentFile = fileURLToPath(context.parentURL)
      const ts = resolvePath(dirname(parentFile), specifier.slice(0, -3) + '.ts')
      if (existsSync(ts)) return { url: pathToFileURL(ts).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = (name) => pathToFileURL(join(root, 'src', `${name}.ts`)).href

const ffmpegMod = await import(src('ffmpeg'))
const { ffmpeg, probeMedia, dataRoot, dramaDir, anchorDir, findCjkFont } = ffmpegMod
const audioMix = await import(src('audio-mix'))
const sfxMod = await import(src('sfx-engine'))
const cleanMod = await import(src('audio-clean'))
const ttsMod = await import(src('tts-engine'))
const voiceLib = await import(src('voice-library'))
const musicMod = await import(src('music-engine'))
const lyricMod = await import(src('lyric-align'))
const lipMod = await import(src('lipsync-engine'))
const routesMod = await import(src('routes-audio'))
const dramaMod = await import(src('drama-engine'))
const anchorMod = await import(src('anchor-engine'))
const toolboxMod = await import(src('toolbox-engine'))
const mvMod = await import(src('mv-pipeline'))

const failures = []
let passed = 0
function check(label, ok, detail) {
  if (ok) { passed++; console.log(`  ✅ ${label}`) }
  else {
    console.log(`  ❌ ${label}${detail !== undefined ? ` — ${String(detail).slice(0, 300)}` : ''}`)
    failures.push(label)
  }
}
function section(title) { console.log(`\n${title}`) }
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// ─── 环境保存 / 清理 ────────────────────────────────────────────────────────
const originalFetch = globalThis.fetch
const originalWebSocket = globalThis.WebSocket
const ENV_KEYS = ['MUREKA_API_KEY', 'MINIMAX_API_KEY', 'MIMO_API_KEY', 'QWEN_API_KEY', 'DASHSCOPE_API_KEY', 'SYNC_API_KEY', 'DEEPSEEK_API_KEY', 'AGNES_API_KEY']
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
for (const k of ENV_KEYS) delete process.env[k]

const voiceLibPath = voiceLib.voiceLibraryPath()
const voiceLibBackup = existsSync(voiceLibPath) ? readFileSync(voiceLibPath, 'utf8') : null
const workDir = join(tmpdir(), `agnes-audio-smoke-${Date.now()}`)
mkdirSync(workDir, { recursive: true })
const cleanupFiles = []
const cleanupDirs = []
const sfxDir = sfxMod.sfxDir()
const sfxPreexisting = new Set(sfxMod.SFX_TYPES.filter(t => existsSync(join(sfxDir, `${t}.wav`))))
const smokeTag = `smoke${Date.now().toString(36)}`
const hasCjkFont = Boolean(findCjkFont())

const jsonResponse = (obj, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => 'application/json' },
  text: async () => JSON.stringify(obj),
  json: async () => obj,
  arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(obj)).buffer,
})
const binaryResponse = (buf, type = 'audio/mpeg', status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? type : null) },
  text: async () => buf.toString('utf8'),
  json: async () => JSON.parse(buf.toString('utf8')),
  arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
})

async function makeTone(file, freq, dur, extra = []) {
  const r = await ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${dur}:sample_rate=44100`, '-af', 'volume=0.5', ...extra, '-c:a', 'pcm_s16le', file])
  if (!r.ok) throw new Error(`生成测试音失败：${r.error}`)
  return file
}

let exitCode = 0
try {
  // ────────────────────────────────────────────────────────────────────────
  section('C1 混音总线（真实 ffmpeg）')
  const voiceWav = await makeTone(join(workDir, 'voice.wav'), 440, 2)
  const bgmWav = await makeTone(join(workDir, 'bgm.wav'), 220, 1)
  const tone3s = await makeTone(join(workDir, 'tone3.wav'), 330, 3)
  const toneBytes = readFileSync(tone3s)
  const toneB64 = toneBytes.toString('base64')

  const filter = audioMix.buildMixFilter({
    durationSec: 5,
    voice: [{ file: voiceWav, delayMs: 0, audioFx: 'telephone' }],
    bgm: { file: bgmWav, loop: true, ducking: 0.4 },
  })
  check('filter 含 sidechaincompress', filter.filterComplex.includes('sidechaincompress'))
  check('sidechain 支路 apad 到全片时长', filter.filterComplex.includes('apad=whole_dur=5'))
  check('filter 含 alimiter', filter.filterComplex.includes('alimiter'))
  check('filter 含淡入淡出 afade', filter.filterComplex.includes('afade=t=in') && filter.filterComplex.includes('afade=t=out'))
  check('audio_fx telephone 套用 highpass/lowpass', filter.filterComplex.includes('highpass=f=300') && filter.filterComplex.includes('lowpass=f=3400'))
  const noDuck = audioMix.buildMixFilter({
    durationSec: 5,
    voice: [{ file: voiceWav, delayMs: 0 }],
    bgm: { file: bgmWav, loop: true, ducking: 0 },
  })
  check('ducking=0 时不启用 sidechain', !noDuck.filterComplex.includes('sidechaincompress'))
  check('applied 标记 loop/fade/ducking', filter.applied.loop === true && filter.applied.fadeIn > 0 && filter.applied.fadeOut > 0 && filter.applied.ducking === 0.4)

  const whoosh = await sfxMod.ensureSfxFile('whoosh')
  check('音效 whoosh 可用于混音', whoosh.ok === true)
  const mixOut = join(workDir, 'mix.m4a')
  const mix = await audioMix.renderMixTrack({
    durationSec: 5,
    voice: [{ file: voiceWav, delayMs: 0, audioFx: 'telephone' }],
    sfx: [{ file: whoosh.file, delayMs: 500, gain: 0.4 }],
    bgm: { file: bgmWav, volume: 0.4, loop: true, fadeIn: 0.5, fadeOut: 1.5, ducking: 0.4 },
    loudnessTarget: -14,
    output: mixOut,
  })
  check('renderMixTrack 成功', mix.ok === true && existsSync(mixOut), mix.error)
  check('applied 含 sfx/voice/loudnorm', mix.applied.sfx === 1 && mix.applied.voice === 1 && mix.applied.loudnorm === true)
  const mixProbe = await probeMedia(mixOut)
  check('输出时长覆盖全片（人声 2s 结束但 BGM 循环铺满 5s）', mixProbe.ok && Math.abs(mixProbe.duration - 5) < 0.25, mixProbe.duration)
  check('两遍 loudnorm 生效', mix.loudness?.applied === true, JSON.stringify(mix.loudness))
  if (mix.loudness?.applied) {
    const measured = await ffmpeg(['-i', mixOut, '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'], 60_000)
    const parsed = audioMix.parseLoudnormJson(measured.stderr)
    check('输出响度接近 -14 LUFS', parsed !== null && Math.abs(parsed.inputI - (-14)) <= 3, parsed ? `input_i=${parsed.inputI}` : 'parse failed')
  }
  const bgmOnlyOut = join(workDir, 'bgm-only.m4a')
  const bgmOnly = await audioMix.renderMixTrack({
    durationSec: 4,
    bgm: { file: bgmWav, volume: 0.5, loop: true, fadeIn: 0, fadeOut: 0, ducking: 0 },
    loudness: false,
    output: bgmOnlyOut,
  })
  const bgmProbe = await probeMedia(bgmOnlyOut)
  check('1s BGM 循环铺满 4s', bgmOnly.ok && bgmProbe.ok && Math.abs(bgmProbe.duration - 4) < 0.25, bgmProbe.duration)
  const earlyOut = join(workDir, 'early.m4a')
  const early = await audioMix.renderMixTrack({
    durationSec: 4,
    voice: [{ file: voiceWav, delayMs: 0 }],
    bgm: { file: bgmWav, volume: 0.3, loop: true, ducking: 0.5 },
    loudnessTarget: null,
    output: earlyOut,
  })
  const earlyProbe = await probeMedia(earlyOut)
  check('sidechain 不截短输出（人声 2s，输出仍 4s）', early.ok && early.loudness === undefined && earlyProbe.ok && Math.abs(earlyProbe.duration - 4) < 0.25, earlyProbe.duration)
  check('loudnessTarget=null 时跳过两遍 loudnorm', early.ok && early.loudness === undefined)
  const mvVid = join(workDir, 'mv.mp4')
  const mvVidGen = await ffmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=3:r=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', mvVid], 60_000)
  if (mvVidGen.ok) {
    const mvOut = join(workDir, 'mv-muxed.mp4')
    const mvMux = await mvMod.muxMusic(mvVid, bgmWav, mvOut)
    const mp = await probeMedia(mvOut)
    check('mv-pipeline muxMusic 走混音总线（1s 配乐循环铺满 3s 成片）', mvMux.ok && mp.ok && mp.hasAudio && Math.abs(mp.duration - 3) < 0.3, `${mvMux.detail} dur=${mp.duration}`)
  } else {
    check('生成 MV 测试视频', false, mvVidGen.error)
  }

  // ────────────────────────────────────────────────────────────────────────
  section('C6 音效层')
  const allSfx = await sfxMod.ensureAllSfx()
  check('五个内置音效全部生成', allSfx.ok && allSfx.files.length === sfxMod.SFX_TYPES.length, allSfx.errors.join('；'))
  for (const t of sfxMod.SFX_TYPES) {
    const f = sfxMod.sfxFilePath(t)
    const p = f && existsSync(f) ? await probeMedia(f) : { ok: false, duration: 0 }
    check(`音效 ${t} 可探测且时长合理`, p.ok && p.duration > 0.5, p.duration)
  }
  const sfxAgain = await sfxMod.ensureSfxFile('whoosh')
  check('音效懒生成幂等', sfxAgain.ok && existsSync(sfxAgain.file))
  const badSfx = await sfxMod.ensureSfxFile('nope')
  check('未知音效类型返回可读错误', badSfx.ok === false && /未知音效类型/.test(badSfx.error || ''))
  check('对白滤镜四种齐全', ['telephone', 'auditorium', 'echo', 'robot'].every(fx => typeof sfxMod.audioFxFilter(fx) === 'string') && sfxMod.audioFxFilter('nope') === null)

  // ────────────────────────────────────────────────────────────────────────
  section('C10 素材音频清洗')
  const cleanDataUrl = `data:audio/wav;base64,${toneB64}`
  const cleaned = await cleanMod.cleanAudio({ dataUrl: cleanDataUrl, preset: 'medium' })
  check('清洗成功并输出 wav', cleaned.ok === true && /^audio-clean\/.+\.wav$/.test(cleaned.rel || '') && existsSync(join(dataRoot(), cleaned.rel || '')), cleaned.error)
  if (cleaned.ok) {
    const cleanAbs = join(dataRoot(), cleaned.rel)
    const st = statSync(cleanAbs)
    check('清洗后字节数与 durationMs 合理', cleaned.bytes === st.size && cleaned.bytes > 1000 && (cleaned.durationMs || 0) > 2000, JSON.stringify(cleaned))
    check('返回可访问的媒体 URL', typeof cleaned.url === 'string' && cleaned.url.includes('/agnes-studio/api/media/agent/audio-clean/'))
    check('明确标注不支持去混响/人声分离', Array.isArray(cleaned.unsupported) && cleaned.unsupported.includes('去混响') && cleaned.unsupported.includes('人声分离'))
    cleanupFiles.push(cleanAbs, join(dataRoot(), 'agent', 'audio-clean', `${cleaned.id}.wav`))
  }
  const cleanStrong = await cleanMod.cleanAudio({ dataUrl: cleanDataUrl, preset: 'strong' })
  check('strong preset 可用', cleanStrong.ok === true, cleanStrong.error)
  if (cleanStrong.ok) {
    cleanupFiles.push(join(dataRoot(), cleanStrong.rel), join(dataRoot(), 'agent', 'audio-clean', `${cleanStrong.id}.wav`))
  }
  const cleanBad = await cleanMod.cleanAudio({ dataUrl: 'data:text/plain;base64,aGVsbG8=', preset: 'medium' })
  check('非音频 dataUrl 返回可读错误', cleanBad.ok === false && /只支持音频/.test(cleanBad.error || ''))

  // ────────────────────────────────────────────────────────────────────────
  section('C2 TTS 适配层（假 host / 假 fetch，不触网）')
  const mp3File = join(workDir, 'voice.mp3')
  const mp3Enc = await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2:sample_rate=44100', '-c:a', 'libmp3lame', '-b:a', '64k', mp3File])
  if (!mp3Enc.ok) throw new Error(`生成测试 mp3 失败：${mp3Enc.error}`)
  const mp3Bytes = readFileSync(mp3File)
  const mp3Hex = mp3Bytes.toString('hex')
  const wavB64 = toneB64

  // MiMo：tp- 前缀必须直连 token-plan 集群
  {
    let log = null
    globalThis.fetch = async (url, init) => {
      log = { url: String(url), body: JSON.parse(String(init?.body || '{}')), headers: init?.headers }
      return jsonResponse({ choices: [{ message: { audio: { data: wavB64 } } }] })
    }
    const host = { resolveCredential: async (_n, env) => (env === 'MIMO_API_KEY' ? 'tp-test-key' : '') }
    const res = await ttsMod.synthesizeTts(host, { provider: 'mimo', voice: 'mimo_default', text: '你好世界', stylePrompt: '项目级风格覆盖' })
    check('MiMo 合成成功并返回音频字节', res.ok && res.mime === 'audio/wav' && Buffer.compare(res.audio, toneBytes) === 0, res.error)
    check('tp- Key 直连 token-plan 集群域名', log?.url === 'https://token-plan-cn.xiaomimimo.com/v1/chat/completions', log?.url)
    check('MiMo 请求带 Authorization 与 stylePrompt 覆盖', log?.headers?.Authorization === 'Bearer tp-test-key' && log?.body?.messages?.[0]?.content === '项目级风格覆盖')
    check('MiMo 文本放在 assistant 消息', log?.body?.messages?.[1]?.content === '你好世界' && log?.body?.audio?.voice === 'mimo_default')

    globalThis.fetch = async () => ({ ok: false, status: 401, text: async () => 'unauthorized', json: async () => ({}) })
    const bad = await ttsMod.synthesizeTts(host, { provider: 'mimo', text: '你好' })
    check('MiMo 401 返回可读认证错误（含 Key 检查提示）', !bad.ok && /401/.test(bad.error || '') && /MIMO_API_KEY/.test(bad.error || ''))
  }

  // MiniMax：hex / URL / 词级时间戳 / 区域错误 / 缺 Key
  {
    let captured = null
    const host = {
      resolveCredential: async (_n, env) => (env === 'MINIMAX_API_KEY' ? 'mm-key' : ''),
      resolveKey: async () => 'mm-key',
      call: async (vendor, endpoint, opts) => {
        captured = { vendor, endpoint, body: opts?.body, timeoutMs: opts?.timeoutMs }
        return {
          base_resp: { status_code: 0 },
          data: { audio: mp3Hex },
          subtitle: { words: [{ word: '你好', start_time: 0, end_time: 500 }, { word: '世界', start_time: 500, end_time: 1000 }] },
        }
      },
    }
    const res = await ttsMod.synthesizeTts(host, {
      provider: 'minimax', voiceId: 'female-shaonv', text: '你好世界', speed: 1.2, pitch: 2, emotion: 'happy', language: 'en',
    })
    check('MiniMax 合成成功并解码 hex', res.ok && res.mime === 'audio/mpeg' && Buffer.compare(res.audio, mp3Bytes) === 0, res.error)
    check('MiniMax 词级时间戳可解析', res.words?.length === 2 && res.words[0].text === '你好' && res.words[1].endMs === 1000, JSON.stringify(res.words))
    check('MiniMax 请求体契约正确',
      captured?.vendor === 'minimax' && captured?.endpoint === '/t2a_v2' &&
      captured?.body?.model === 'speech-2.8-hd' && captured?.body?.stream === false &&
      captured?.body?.voice_setting?.voice_id === 'female-shaonv' && captured?.body?.voice_setting?.speed === 1.2 &&
      captured?.body?.voice_setting?.pitch === 2 && captured?.body?.voice_setting?.emotion === 'happy' &&
      captured?.body?.audio_setting?.format === 'mp3' && captured?.body?.audio_setting?.sample_rate === 44100 &&
      captured?.body?.subtitle_enable === true && captured?.body?.language_boost === 'English',
      JSON.stringify(captured?.body))

    // data.audio 为 URL
    let audioUrlFetched = ''
    globalThis.fetch = async (url) => {
      audioUrlFetched = String(url)
      return binaryResponse(mp3Bytes, 'audio/mpeg')
    }
    const urlHost = {
      resolveCredential: async () => 'mm-key',
      resolveKey: async () => 'mm-key',
      call: async () => ({ base_resp: { status_code: 0 }, data: { audio: 'https://cdn.example.com/tts.mp3' } }),
    }
    const urlRes = await ttsMod.synthesizeTts(urlHost, { provider: 'minimax', voiceId: 'female-shaonv', text: '测试' })
    check('MiniMax data.audio 为 URL 时下载音频', urlRes.ok && Buffer.compare(urlRes.audio, mp3Bytes) === 0 && audioUrlFetched === 'https://cdn.example.com/tts.mp3', urlRes.error)

    // 区域不匹配：host.call 401 → 尝试另一区域也 401 → 清晰报错
    const attempted = []
    globalThis.fetch = async (url) => {
      attempted.push(String(url))
      return { ok: false, status: 401, text: async () => 'invalid api key', json: async () => ({}) }
    }
    const authHost = {
      resolveCredential: async () => 'bad-key',
      resolveKey: async () => 'bad-key',
      call: async () => { throw new Error('API 401: {"error":"invalid api key"}') },
    }
    const authRes = await ttsMod.synthesizeTts(authHost, { provider: 'minimax', text: '测试' })
    check('MiniMax 认证失败给出区域不匹配的可读说明',
      !authRes.ok && /401/.test(authRes.error || '') && /不通用/.test(authRes.error || '') && /api\.minimaxi\.com/.test(authRes.error || ''),
      authRes.error)
    check('区域回退尝试了中国站与国际站', attempted.some(u => u.includes('api.minimaxi.com')) && attempted.some(u => u.includes('api.minimax.io')), JSON.stringify(attempted))

    // 缺 Key
    const noKeyHost = {
      resolveCredential: async () => { throw new Error('未配置 MINIMAX_API_KEY：请在 DSH 设置里的模型页填入') },
      resolveKey: async () => { throw new Error('minimax API Key 未配置') },
      call: async () => { throw new Error('minimax API Key 未配置：请在 DSH 设置里的模型页填入 MINIMAX_API_KEY') },
    }
    const noKey = await ttsMod.synthesizeTts(noKeyHost, { provider: 'minimax', text: '测试' })
    check('MiniMax 缺 Key 返回可读错误', !noKey.ok && /MINIMAX_API_KEY|API Key 未配置/.test(noKey.error || ''), noKey.error)
  }

  // 音色设计 / 复刻：请求构造（假 fetch）
  {
    const designCalls = []
    globalThis.fetch = async (url, init) => {
      designCalls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null, headers: init?.headers })
      if (String(url).endsWith('/voice_design')) {
        return jsonResponse({ voice_id: 'v-design-smoke', audio: Buffer.from('ID3' + 'a'.repeat(40)).toString('hex') })
      }
      return jsonResponse({ error: 'unexpected' }, 500)
    }
    const host = { resolveCredential: async () => 'mm-key', resolveKey: async () => 'mm-key' }
    const designed = await ttsMod.designVoice(host, { prompt: '温柔的城市女声', previewText: '你好' })
    check('designVoice 返回 voiceId 与试听 data URL', designed.ok === true && designed.voiceId === 'v-design-smoke' && String(designed.audioDataUrl || '').startsWith('data:audio/'), designed.error)
    check('designVoice 请求 /voice_design 带 prompt/preview_text', designCalls[0]?.url.endsWith('/v1/voice_design') && designCalls[0]?.body?.prompt === '温柔的城市女声' && designCalls[0]?.body?.preview_text === '你好', JSON.stringify(designCalls[0]))

    const cloneCalls = []
    globalThis.fetch = async (url, init) => {
      cloneCalls.push({ url: String(url), body: init?.body, headers: init?.headers })
      if (String(url).endsWith('/files/upload')) return jsonResponse({ file: { file_id: 'file-smoke' } })
      if (String(url).endsWith('/voice_clone')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {}
        if (body.file_id !== 'file-smoke' || !body.voice_id) return jsonResponse({ base_resp: { status_code: 1004, status_msg: 'bad' } }, 200)
        return jsonResponse({ voice_id: body.voice_id })
      }
      return jsonResponse({ error: 'unexpected' }, 500)
    }
    const cloned = await ttsMod.cloneVoice(host, { name: '复刻音', audioDataUrl: cleanDataUrl })
    check('cloneVoice 先上传文件再调用 /voice_clone', cloned.ok === true && Boolean(cloned.voiceId) && cloneCalls.some(c => c.url.endsWith('/files/upload') && c.body instanceof FormData) && cloneCalls.some(c => c.url.endsWith('/voice_clone')), cloned.error)
  }

  // Edge：无 WebSocket 时快速返回可读错误（不卡死）
  {
    globalThis.WebSocket = undefined
    const t0 = Date.now()
    const res = await ttsMod.synthesizeTts({}, { provider: 'edge', voice: 'zh-CN-XiaoxiaoNeural', text: '测试' })
    check('Edge 不可用时快速返回可读错误（不卡死）', !res.ok && /WebSocket|不可用/.test(res.error || '') && Date.now() - t0 < 2000, res.error)
    globalThis.WebSocket = originalWebSocket
  }

  // 音色列表
  {
    const host = {
      resolveCredential: async (_n, env) => (env === 'MIMO_API_KEY' ? 'tp' : env === 'MINIMAX_API_KEY' ? 'mm' : ''),
      resolveKey: async () => 'mm',
    }
    const list = await ttsMod.listTtsVoices(host)
    const ids = list.providers.map(p => p.id)
    check('listTtsVoices 返回三家 provider', ids.join(',') === 'mimo,minimax,edge', ids.join(','))
    check('provider 含 configured/keyEnv/voices', list.providers.every(p => typeof p.configured === 'boolean' && Array.isArray(p.voices) && p.voices.length > 0) && list.providers[0].configured === true && list.providers[0].keyEnv === 'MIMO_API_KEY')
    check('MiniMax/Edge 内置音色列表非空', list.providers[1].voices.length >= 8 && list.providers[2].voices.length >= 6)
  }

  // ────────────────────────────────────────────────────────────────────────
  section('C3 声线档案 CRUD')
  {
    const voiceId = `v-${smokeTag}`
    const saved = voiceLib.saveCustomVoice({ id: voiceId, name: '冒烟音色', provider: 'minimax', voiceId: 'female-shaonv', speed: 1.1, emotion: 'happy', language: 'zh-CN' })
    check('新增自定义音色', saved.ok === true && saved.voice.voiceId === 'female-shaonv' && saved.voice.provider === 'minimax')
    check('音色落盘 voice-library.json', existsSync(voiceLibPath) && JSON.parse(readFileSync(voiceLibPath, 'utf8')).voices.some(v => v.id === voiceId))
    const listed = voiceLib.listCustomVoices()
    check('列表包含新增音色', listed.some(v => v.id === voiceId && v.name === '冒烟音色'))
    const updated = voiceLib.saveCustomVoice({ id: voiceId, name: '冒烟音色改', provider: 'minimax', voiceId: 'male-qn-qingse', cloned: true })
    check('按 id 更新音色并保留 createdAt', updated.ok === true && updated.voice.name === '冒烟音色改' && updated.voice.createdAt === saved.voice.createdAt && updated.voice.cloned === true)
    const bad = voiceLib.saveCustomVoice({ name: 'x', provider: 'nope', voiceId: 'y' })
    check('非法 provider 拒绝保存', bad.ok === false && /不支持/.test(bad.error))
    const del = voiceLib.deleteCustomVoice(voiceId)
    check('删除音色成功', del === true && !voiceLib.listCustomVoices().some(v => v.id === voiceId))
    check('删除不存在音色返回 false', voiceLib.deleteCustomVoice(voiceId) === false)
  }

  // ────────────────────────────────────────────────────────────────────────
  section('C9 曲库扫描 / 上传 / Mureka（不触网）')
  {
    const libDir = musicMod.musicLibraryDir()
    const scanName = `__${smokeTag}-scan.wav`
    const scanFile = join(libDir, scanName)
    copyFileSync(tone3s, scanFile)
    cleanupFiles.push(scanFile)
    const tracks = await musicMod.listMusicTracks()
    const hit = tracks.find(t => t.rel === `bgm/${scanName}`)
    check('曲库扫描到新文件并带时长', Boolean(hit) && hit.bytes > 0 && (hit.durationMs || 0) > 2500, JSON.stringify(hit))
    const up = await musicMod.uploadMusic({ dataUrl: cleanDataUrl, name: `__${smokeTag}-up.wav` })
    check('上传曲库成功', up.ok === true && up.track && existsSync(join(libDir, up.track.name)), up.ok ? '' : up.error)
    if (up.ok) {
      cleanupFiles.push(join(libDir, up.track.name))
      check('resolveMusicRel 解析曲库 rel', musicMod.resolveMusicRel(up.track.rel) === join(libDir, up.track.name))
      check('resolveMusicRel 拒绝越界路径', musicMod.resolveMusicRel('bgm/../../etc/passwd') === null)
    }
    // 短剧目录里的 BGM
    const dramaId = `sql${smokeTag}`
    const ddir = dramaDir(dramaId)
    mkdirSync(ddir, { recursive: true })
    cleanupDirs.push(ddir)
    copyFileSync(tone3s, join(ddir, 'bgm-local.wav'))
    writeFileSync(join(ddir, 'task.json'), JSON.stringify({ drama_id: dramaId, bgm_file: 'bgm-local.wav' }))
    const tracks2 = await musicMod.listMusicTracks()
    check('扫描到短剧目录已有 BGM', tracks2.some(t => t.rel === `dramas/${dramaId}/bgm-local.wav` && t.source === 'drama'))
    const gen = await musicMod.startMusicGeneration(
      { resolveCredential: async () => { throw new Error('no mureka') }, resolveKey: async () => { throw new Error('no mureka') } },
      { prompt: '轻快的钢琴' },
    )
    check('缺 MUREKA_API_KEY 时给出可读错误', gen.ok === false && /MUREKA_API_KEY/.test(gen.error || ''), gen.error)
  }

  // ────────────────────────────────────────────────────────────────────────
  section('C5 歌词对齐（ASR 优先 + 比例/静音回退 + 微调结构）')
  {
    const lyricAudio = join(workDir, 'lyric.wav')
    const seq = await ffmpeg([
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2:sample_rate=44100',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.2:sample_rate=44100',
      '-filter_complex', '[1:a]atrim=0:0.5[s];[0:a][s][2:a]concat=n=3:v=0:a=1[out]',
      '-map', '[out]', '-c:a', 'pcm_s16le', lyricAudio,
    ], 60_000)
    if (!seq.ok) throw new Error(`生成对齐测试音失败：${seq.error}`)
    delete process.env.MINIMAX_API_KEY
    const aligned = await lyricMod.alignLyrics('第一行\n第二行\n第三行', lyricAudio)
    check('回退算法输出 3 行且时间单调', aligned.cues.length === 3 && aligned.cues.every((c, i, a) => c.end > c.start && (i === 0 || c.start >= a[i - 1].end - 1e-6)))
    check('回退标注来源与静音检测', aligned.source === 'proportional+silencedetect' || aligned.source === 'proportional', aligned.source)
    check('提供逐行起止微调数据结构', Array.isArray(aligned.adjustments) && aligned.adjustments.length === 3 && aligned.adjustments[0].startSec !== undefined)
    const adjusted = lyricMod.applyCueAdjustments(aligned.cues, [{ line: 2, startSec: 1.3, endSec: 1.7 }], { durationSec: aligned.durationSec })
    const c2 = adjusted.find(c => c.index === 2)
    const c1 = adjusted.find(c => c.index === 1)
    check('applyCueAdjustments 微调第 2 行起止并保持单调', Boolean(c2 && c1 && c2.end === 1.7 && c2.adjusted === true && c2.start >= c1.end - 1e-6 && c2.start <= 1.7), JSON.stringify({ c1: c1 && [c1.start, c1.end], c2: c2 && [c2.start, c2.end] }))
    const segItems = lyricMod.extractAsrTimedItems({ segments: [{ text: '第一行', start: 0, end: 1.1 }, { text: '第二行', start: 1.2, end: 2.2 }] }, 3)
    check('extractAsrTimedItems 解析句级秒时间', segItems?.kind === 'segment' && segItems.items.length === 2 && segItems.items[1].start === 1.2)
    const msItems = lyricMod.extractAsrTimedItems({ data: { segments: [{ text: 'hello world', start_time: 0, end_time: 500 }] } }, 3)
    check('extractAsrTimedItems 解析毫秒时间', msItems?.items?.[0]?.end === 0.5)

    globalThis.fetch = async (url) => {
      check('ASR 请求走 MiniMax /v1/asr', String(url).includes('/v1/asr'), String(url))
      return jsonResponse({ segments: [
        { text: '第一行', start: 0, end: 1.0 },
        { text: '第二行', start: 1.2, end: 2.0 },
        { text: '第三行', start: 2.2, end: 3.0 },
      ] })
    }
    const asr = await lyricMod.alignLyrics('第一行\n第二行\n第三行', lyricAudio, {
      host: { resolveCredential: async () => 'mm-asr-key' },
    })
    check('ASR 成功时来源标为 asr 且使用句级时间', asr.source === 'asr' && asr.asr?.ok === true && Math.abs(asr.cues[1].start - 1.2) < 0.01, asr.warning)
    globalThis.fetch = originalFetch
  }

  // ────────────────────────────────────────────────────────────────────────
  section('C7 对口型适配器（假 fetch，不触网）')
  {
    const dest1 = join(workDir, 'lip-bad.mp4')
    const bad = await lipMod.runLipsync({}, { provider: 'nope', destFile: dest1 })
    check('未知 provider 返回可读错误', !bad.ok && /未知对口型 provider/.test(bad.error || ''))
    const local = await lipMod.runLipsync({}, { provider: 'wan', imageUrl: '/tmp/a.png', audioUrl: 'https://example.com/a.mp3', destFile: dest1 })
    check('本机路径明确提示需要公网 URL', !local.ok && /公网/.test(local.error || '') && /本机路径/.test(local.error || ''))
    const noKey = await lipMod.runLipsync({}, { provider: 'wan', imageUrl: 'https://example.com/a.png', audioUrl: 'https://example.com/a.mp3', destFile: dest1 })
    check('Wan 缺 Key 返回可读错误', !noKey.ok && /QWEN_API_KEY|DASHSCOPE_API_KEY/.test(noKey.error || ''), noKey.error)

    // Wan 全流程（假 fetch）
    const wanBodyLog = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('/video-synthesis')) {
        wanBodyLog.push({ headers: init?.headers, body: JSON.parse(String(init?.body || '{}')) })
        return jsonResponse({ output: { task_id: 'task-smoke' } })
      }
      if (u.includes('/tasks/task-smoke')) {
        return jsonResponse({ output: { task_status: 'SUCCEEDED', video_url: 'https://cdn.example.com/wan-out.mp4' } })
      }
      if (u === 'https://cdn.example.com/wan-out.mp4') return binaryResponse(Buffer.from('FAKE-MP4-WAN'), 'video/mp4')
      return jsonResponse({ error: { message: 'unexpected ' + u } }, 500)
    }
    const wanHost = { resolveCredential: async (_n, env) => (env === 'QWEN_API_KEY' ? 'qwen-key' : '') }
    const wanDest = join(workDir, 'lip-wan.mp4')
    const wan = await lipMod.runLipsync(wanHost, {
      provider: 'wan', imageUrl: 'https://example.com/a.png', audioUrl: 'https://example.com/a.mp3', destFile: wanDest,
      pollIntervalMs: 5, timeoutMs: 5000,
    })
    check('Wan 提交-轮询-下载全流程成功', wan.ok === true && existsSync(wanDest) && readFileSync(wanDest).toString() === 'FAKE-MP4-WAN', wan.error)
    check('Wan 请求模型/输入/异步头正确',
      wanBodyLog[0]?.body?.model === 'wan2.2-s2v' && wanBodyLog[0]?.body?.input?.image_url === 'https://example.com/a.png' &&
      wanBodyLog[0]?.body?.input?.audio_url === 'https://example.com/a.mp3' && wanBodyLog[0]?.headers?.['X-DashScope-Async'] === 'enable')

    // Sync 全流程（假 fetch）
    const syncBodyLog = []
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (u === 'https://api.sync.so/v2/generate' && (init?.method || 'GET') === 'POST') {
        syncBodyLog.push({ headers: init?.headers, body: JSON.parse(String(init?.body || '{}')) })
        return jsonResponse({ id: 'job-smoke' })
      }
      if (u === 'https://api.sync.so/v2/generate/job-smoke') return jsonResponse({ status: 'COMPLETED', outputUrl: 'https://cdn.example.com/sync-out.mp4' })
      if (u === 'https://cdn.example.com/sync-out.mp4') return binaryResponse(Buffer.from('FAKE-MP4-SYNC'), 'video/mp4')
      return jsonResponse({ error: 'unexpected ' + u }, 500)
    }
    const syncHost = { resolveCredential: async (_n, env) => (env === 'SYNC_API_KEY' ? 'sync-key' : '') }
    const syncDest = join(workDir, 'lip-sync.mp4')
    const synced = await lipMod.runLipsync(syncHost, {
      provider: 'sync', videoUrl: 'https://example.com/v.mp4', audioUrl: 'https://example.com/a.mp3', destFile: syncDest,
      pollIntervalMs: 5, timeoutMs: 5000,
    })
    check('Sync 提交-轮询-下载全流程成功', synced.ok === true && existsSync(syncDest) && readFileSync(syncDest).toString() === 'FAKE-MP4-SYNC', synced.error)
    check('Sync 请求头与 input 结构正确',
      syncBodyLog[0]?.headers?.['x-api-key'] === 'sync-key' &&
      syncBodyLog[0]?.body?.input?.[0]?.type === 'video' && syncBodyLog[0]?.body?.input?.[0]?.url === 'https://example.com/v.mp4' &&
      syncBodyLog[0]?.body?.input?.[1]?.type === 'audio')
    globalThis.fetch = originalFetch
  }

  // ────────────────────────────────────────────────────────────────────────
  section('路由：/api/audio/* 与 /api/music/*')
  {
    globalThis.fetch = async (url) => {
      if (String(url).includes('xiaomimimo.com')) return jsonResponse({ choices: [{ message: { audio: { data: wavB64 } } }] })
      return jsonResponse({ error: 'unexpected' }, 500)
    }
    const host = {
      resolveKey: async (vendor) => (vendor === 'mureka' ? '' : 'tp-route-key'),
      resolveCredential: async (_n, env) => (env === 'MIMO_API_KEY' ? 'tp-route-key' : env === 'MINIMAX_API_KEY' ? 'mm-route-key' : ''),
      call: async () => ({}),
      callVision: async () => '',
      callSpeech: async () => '',
    }
    const callRoute = async (method, path, body) => {
      const url = new URL(`http://dsh.invalid${path}`)
      return routesMod.handleAudioRoute({
        method, path: url.pathname, url,
        readJson: async () => body ?? {},
        host,
      })
    }
    const prov = await callRoute('GET', '/agnes-studio/api/audio/providers')
    check('GET /api/audio/providers', prov?.status === 200 && prov.data.ok === true && prov.data.providers.length === 3 && Array.isArray(prov.data.customVoices))
    const saved = await callRoute('POST', '/api/audio/voice/save', { voice: { name: '路由音色', provider: 'mimo', voiceId: 'mimo_default' } })
    check('POST /api/audio/voice/save', saved?.status === 200 && saved.data.ok === true && Boolean(saved.data.voice?.id))
    const prov2 = await callRoute('GET', '/api/audio/providers')
    check('providers.customVoices 含新建音色', prov2?.data?.customVoices?.some(v => v.id === saved?.data?.voice?.id))
    const deleted = await callRoute('POST', '/api/audio/voice/delete', { id: saved?.data?.voice?.id })
    check('POST /api/audio/voice/delete', deleted?.status === 200 && deleted.data.ok === true)
    const preview = await callRoute('POST', '/api/audio/preview', { provider: 'mimo', voiceId: 'mimo_default', text: '试听一下' })
    check('POST /api/audio/preview 返回 data URL 与时长', preview?.status === 200 && preview.data.ok === true && String(preview.data.audioDataUrl || '').startsWith('data:audio/') && preview.data.durationMs > 0, JSON.stringify(preview?.data).slice(0, 200))
    const tooLong = await callRoute('POST', '/api/audio/preview', { provider: 'mimo', voiceId: 'mimo_default', text: '一'.repeat(31) })
    check('试听超 30 字被拒绝', tooLong?.status === 400 && /30/.test(tooLong.data.error || ''))
    const cleanRoute = await callRoute('POST', '/api/audio/clean', { dataUrl: cleanDataUrl, preset: 'light' })
    check('POST /api/audio/clean', cleanRoute?.status === 200 && cleanRoute.data.ok === true && cleanRoute.data.rel && cleanRoute.data.url && cleanRoute.data.bytes > 0, cleanRoute?.data?.error)
    if (cleanRoute?.data?.id) cleanupFiles.push(join(dataRoot(), 'audio-clean', `${cleanRoute.data.id}.wav`), join(dataRoot(), 'agent', 'audio-clean', `${cleanRoute.data.id}.wav`))
    const cleanUnsupported = await callRoute('POST', '/api/audio/clean', { dataUrl: cleanDataUrl, operation: '去混响' })
    check('清洗明确拒绝去混响/人声分离', cleanUnsupported?.status === 400 && /不支持/.test(cleanUnsupported.data.error || ''))
    const cleanBadPreset = await callRoute('POST', '/api/audio/clean', { dataUrl: cleanDataUrl, preset: 'extreme' })
    check('清洗非法 preset 返回 400 可读错误', cleanBadPreset?.status === 400 && /light \/ medium \/ strong/.test(cleanBadPreset.data.error || ''))
    const designNoKey = await routesMod.handleAudioRoute({
      method: 'POST', path: '/api/audio/voice-design', url: new URL('http://dsh.invalid/api/audio/voice-design'),
      readJson: async () => ({ prompt: '温柔女声' }),
      host: { resolveCredential: async () => { throw new Error('未配置 MINIMAX_API_KEY') }, resolveKey: async () => { throw new Error('未配置 MINIMAX_API_KEY') }, call: async () => ({}) },
    })
    check('音色设计缺 Key 返回可读 error', designNoKey?.status === 400 && /MINIMAX_API_KEY/.test(designNoKey.data.error || ''), designNoKey?.data?.error)

    const upRoute = await callRoute('POST', '/api/music/upload', { dataUrl: cleanDataUrl, name: `__${smokeTag}-route.wav` })
    check('POST /api/music/upload', upRoute?.status === 200 && upRoute.data.ok === true && upRoute.data.rel, upRoute?.data?.error)
    if (upRoute?.data?.rel) cleanupFiles.push(join(dataRoot(), upRoute.data.rel))
    const libRoute = await callRoute('GET', '/api/music/library')
    check('GET /api/music/library 含刚上传曲目', libRoute?.status === 200 && libRoute.data.tracks.some(t => t.rel === upRoute?.data?.rel))
    const genRoute = await callRoute('POST', '/api/music/generate', { prompt: '轻快钢琴' })
    check('POST /api/music/generate 缺 Key 返回可读错误', genRoute?.status === 400 && /MUREKA_API_KEY/.test(genRoute.data.error || ''), genRoute?.data?.error)
    const statusRoute = await callRoute('GET', '/api/music/status?id=nope')
    check('GET /api/music/status 未知 id 返回 404', statusRoute?.status === 404 && statusRoute.data.error)
    const unrelated = await callRoute('GET', '/agnes-studio/api/drama/list')
    check('非音频路径返回 null（不抢其它路由）', unrelated === null)
    const toolbox = await toolboxMod.handleToolboxRoute('POST', '/agnes-studio/api/toolbox/tts', { text: '你好', voice: 'mimo_default' }, { resolveKey: async () => 'tp-tool', call: async () => ({}) })
    check('toolbox /tts 走统一 TTS 层', toolbox?.status === 200 && toolbox.data.success === true && String(toolbox.data.audio || '').startsWith('data:audio/wav;base64,'), JSON.stringify(toolbox?.data).slice(0, 160))
    globalThis.fetch = originalFetch
  }

  // ────────────────────────────────────────────────────────────────────────
  section('短剧路由：设置 / 配音先行 / 翻译 / 字幕样式 / 音效 / 批注 / 合并')
  {
    const id = `dr${smokeTag}`
    const dir = dramaDir(id)
    cleanupDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    const mkBaseTask = (extra = {}) => ({
      drama_id: id, prompt: 'smoke', status: 'paused_video', step: 'step4', message: '',
      text_model: 'deepseek-chat', image_model: 'x', video_model: 'y', shot_duration: 3,
      shots: [
        { shot_index: 1, scene_desc: '', characters: ['A'], action: '', camera: '', camera_movement: { type: '', intent: '' }, dialogue: '你好世界', prompt_en: '', transition: { type: '', description: '' }, voice_id: 'mimo_default' },
        { shot_index: 2, scene_desc: '', characters: ['B'], action: '', camera: '', camera_movement: { type: '', intent: '' }, dialogue: '再见', prompt_en: '', transition: { type: '', description: '' } },
      ],
      video_results: [
        { shot_index: 1, status: 'completed', review_status: 'approved', approved_version_id: 'v1', versions: [
          { id: 'v1', file: 'shot-1.mp4', prompt: '', mode: 'text', model: 'y', started_at: 1, finished_at: 2, duration: 3, attempts: 1, status: 'completed' },
          { id: 'v2', file: 'shot-1-v2.mp4', prompt: '', mode: 'text', model: 'y', started_at: 2, finished_at: 3, duration: 3, attempts: 1, status: 'completed' },
        ], attempts: 2, elapsed_ms: 0, billed_seconds: 0, est_cost: 0 },
        { shot_index: 2, status: 'completed', review_status: 'approved', versions: [
          { id: 'v1', file: 'shot-2.mp4', prompt: '', mode: 'text', model: 'y', started_at: 1, finished_at: 2, duration: 3, attempts: 1, status: 'completed' },
        ], attempts: 1, elapsed_ms: 0, billed_seconds: 0, est_cost: 0 },
      ],
      created_at: Date.now(), updated_at: Date.now(), ...extra,
    })
    writeFileSync(join(dir, 'task.json'), JSON.stringify(mkBaseTask(), null, 2))
    const calls = []
    const host = {
      resolveKey: async () => 'k',
      resolveCredential: async (_n, env) => (env === 'MINIMAX_API_KEY' ? 'mm' : env === 'MIMO_API_KEY' ? 'tp' : 'k'),
      call: async (vendor, endpoint, opts) => {
        calls.push({ vendor, endpoint, body: opts?.body })
        if (endpoint === '/chat/completions') {
          return { choices: [{ message: { content: JSON.stringify({ translations: [{ index: 1, translated: 'Hello world' }, { index: 2, translated: 'Goodbye' }] }) } }] }
        }
        if (endpoint === '/t2a_v2') {
          return { base_resp: { status_code: 0 }, data: { audio: mp3Hex }, subtitle: { words: [{ word: '你好', start_time: 0, end_time: 400 }, { word: '世界', start_time: 400, end_time: 900 }] } }
        }
        return {}
      },
    }
    const DR = async (method, sub, body) => {
      const res = await dramaMod.handleDramaRoute(method, `/agnes-studio/api/drama/${sub}`, body, host)
      if (!res) throw new Error(`drama route ${method} ${sub} returned null`)
      return res
    }
    const settings = await DR('POST', `${id}/voice`, {
      action: 'settings',
      voice_profiles: { A: { provider: 'minimax', voice_id: 'female-shaonv', speed: 1.1 }, B: { provider: 'minimax', voice_id: 'male-qn-qingse', language: 'en' } },
      bgm_volume: 0.5, bgm_loop: false, bgm_fade_in: 1, bgm_fade_out: 2, bgm_ducking: 0.6, loudness_target: -16,
      keep_native_audio: true, native_audio_mode: 'replace', language: 'en', speech_rate: 1.05, pause_ms: 300, reaction_tail: 0.4,
    })
    check('voice settings 接受 C1/C3/C4/C8/E1 字段', settings.status === 200 && settings.data.bgm_loop === false && settings.data.bgm_ducking === 0.6 && settings.data.loudness_target === -16 && settings.data.keep_native_audio === true && settings.data.voice_profiles?.A?.provider === 'minimax' && settings.data.language === 'en', JSON.stringify(settings.data).slice(0, 200))
    const styleRes = await DR('POST', `${id}/subtitle-style`, { style: 'karaoke' })
    check('POST subtitle-style 设置卡拉 OK', styleRes.status === 200 && styleRes.data.subtitle_style === 'karaoke')
    const badStyle = await DR('POST', `${id}/subtitle-style`, { style: 'nope' })
    check('非法字幕样式被拒绝', badStyle.status === 400)
    const shotSfx = await DR('POST', `${id}/shot`, {
      shot_index: 1, sfx: [{ type: 'whoosh', at: 'start', gain: 0.5 }, { type: 'impact', at: 'end' }], audio_fx: 'telephone',
      speech_rate: 1.2, reaction_tail: 0.5, pause_ms: 120, voice_profile: { provider: 'minimax', voice_id: 'female-shaonv', emotion: 'happy' },
    })
    check('POST shot 接受 sfx/audio_fx/节奏/声线覆盖', shotSfx.status === 200)
    const shotBad = await DR('POST', `${id}/shot`, { shot_index: 1, sfx: [{ type: 'nope', at: 'start' }] })
    check('shot 非法音效类型被拒绝', shotBad.status === 400 && /未知音效类型/.test(shotBad.data.error || ''))
    const shotBadFx = await DR('POST', `${id}/shot`, { shot_index: 1, audio_fx: 'warp' })
    check('shot 非法 audio_fx 被拒绝', shotBadFx.status === 400)
    const bgmUp = await DR('POST', `${id}/bgm`, { dataUrl: `data:audio/wav;base64,${toneB64}`, filename: 'song.wav' })
    check('POST /drama/:id/bgm 上传并写入 task.bgm_file', bgmUp.status === 200 && bgmUp.data.bgm_file && existsSync(join(dir, bgmUp.data.bgm_file)), JSON.stringify(bgmUp.data))
    const bgmRel = await DR('POST', `${id}/bgm`, { rel: bgmUp.data.bgm_file })
    check('POST /drama/:id/bgm 接受短剧目录 rel', bgmRel.status === 200 && bgmRel.data.bgm_file === bgmUp.data.bgm_file)
    const tr = await DR('POST', `${id}/translate`, { lang: 'en' })
    check('POST translate 返回逐镜译文', tr.status === 200 && tr.data.lines.length === 2 && tr.data.lines[0].translated === 'Hello world' && tr.data.lines[0].zh === '你好世界', JSON.stringify(tr.data).slice(0, 160))
    const taskAfterTr = (await DR('GET', id)).data
    check('译文写入 task.translations[lang]', taskAfterTr.translations?.en?.['1'] === 'Hello world' && taskAfterTr.translate_lang === 'en')

    // D6 批注：版本各自保留
    const cAdd1 = await DR('POST', `${id}/comment`, { action: 'add', shot_index: 1, version_id: 'v1', comment: { text: '第一版意见, 带逗号', timecodeStart: '00:01.2', timecodeEnd: 2.5, category: '字幕', severity: 'high', author: '导演' } })
    check('POST comment add（v1）', cAdd1.status === 200 && cAdd1.data.comment?.resolved === false && Boolean(cAdd1.data.comment?.id))
    const cAdd2 = await DR('POST', `${id}/comment`, { action: 'add', shot_index: 1, version_id: 'v2', comment: { text: '第二版意见' } })
    check('POST comment add（v2）与旧版本隔离', cAdd2.status === 200 && cAdd2.data.comments.length === 1 && cAdd2.data.comments[0].text === '第二版意见')
    const taskComments = (await DR('GET', id)).data
    const v1Comments = taskComments.video_results.find(r => r.shot_index === 1).versions.find(v => v.id === 'v1').comments
    const v2Comments = taskComments.video_results.find(r => r.shot_index === 1).versions.find(v => v.id === 'v2').comments
    check('旧版本保留自己的评论', v1Comments?.length === 1 && v2Comments?.length === 1 && v1Comments[0].text !== v2Comments[0].text)
    const cid1 = cAdd1.data.comment.id
    const upd = await DR('POST', `${id}/comment`, { action: 'update', shot_index: 1, comment_id: cid1, comment: { text: '修改后的意见, 需要换行\n第二行', resolved: true } })
    check('POST comment update', upd.status === 200 && upd.data.comment?.text === '修改后的意见, 需要换行\n第二行' && upd.data.comment?.resolved === true)
    const resv = await DR('POST', `${id}/comment`, { action: 'resolve', shot_index: 1, comment_id: cid1, resolved: false })
    check('POST comment resolve 可取消解决', resv.status === 200 && resv.data.comment?.resolved === false)
    const exp = await DR('POST', `${id}/comments/export`, {})
    check('comments/export 返回带 BOM 的 CSV 与完整列', exp.status === 200 && exp.data.csv.startsWith('\uFEFF') && exp.data.csv.includes('镜号,版本,状态,时间码,分类,意见,是否解决') && exp.data.csv.includes('修改后的意见') && exp.data.csv.includes('第二版意见') && exp.data.count === 2, exp.data.csv)
    check('CSV 正确转义逗号与换行', exp.data.csv.includes('"修改后的意见, 需要换行\n第二行"') && exp.data.csv.includes('00:01.2-2.5') && exp.data.csv.includes('字幕'), exp.data.csv)
    const cDel = await DR('POST', `${id}/comment`, { action: 'delete', shot_index: 1, comment_id: cAdd2.data.comment.id })
    check('POST comment delete', cDel.status === 200 && cDel.data.comments.length === 0)

    // C4 配音先行（缓存命中）
    const callsBefore = calls.length
    const vf1 = await DR('POST', `${id}/voice-first`, {})
    const vfCalls = calls.length - callsBefore
    check('POST voice-first 返回逐镜时长建议', vf1.status === 200 && vf1.data.ok === true && vf1.data.shots.length === 2 && vf1.data.totalMs > 0, JSON.stringify(vf1.data).slice(0, 200))
    if (vf1.status === 200) {
      const s1 = vf1.data.shots[0]
      check('voice-first 字段齐全且不改镜头时长', s1.index === 1 && s1.shot_id === null && typeof s1.durationMs === 'number' && s1.videoSec === 3 && s1.overSec >= 0 && s1.suggestedSec >= 3)
      const cacheFiles = readdirSync(join(dir, 'voice-first')).filter(f => /^[12]-[0-9a-f]{16}\.(mp3|wav|json)$/.test(f))
      check('voice-first 缓存文件落盘', cacheFiles.length >= 4, cacheFiles.join(','))
      const vf2 = await DR('POST', `${id}/voice-first`, {})
      check('voice-first 第二次命中缓存不重复调 TTS', vf2.status === 200 && calls.length === callsBefore + vfCalls, `${calls.length} vs ${callsBefore + vfCalls}`)
      const taskAfterVf = (await DR('GET', id)).data
      check('voice-first 不改镜头时长/不写 audio_file', taskAfterVf.shots[0].duration_sec === undefined && taskAfterVf.shots[0].audio_file === undefined)
    }

    // C5 字幕样式 ASS 生成
    const sampleCues = [
      { start: 0.2, end: 2.0, text: '你好世界', translation: 'Hello world', words: [{ text: '你好', startMs: 0, endMs: 800 }, { text: '世界', startMs: 800, endMs: 1600 }] },
      { start: 2.2, end: 3.4, text: '再见' },
    ]
    const assDefault = dramaMod.buildStyledAss(sampleCues, { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'default' })
    const assVertical = dramaMod.buildStyledAss(sampleCues, { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'vertical' })
    const assCinema = dramaMod.buildStyledAss(sampleCues, { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'cinema' })
    const assBilingual = dramaMod.buildStyledAss(sampleCues, { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'bilingual' })
    const assKaraoke = dramaMod.buildStyledAss(sampleCues, { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'karaoke' })
    check('ASS default 输出（含 Dialogue）', assDefault.includes('Dialogue:') && assDefault.includes('你好世界'))
    check('ASS vertical 输出竖排样式', assVertical.includes('Style: Vertical') && assVertical.includes('\\N'))
    check('ASS cinema 输出电影样式与淡入淡出', assCinema.includes('Style: Cinema') && assCinema.includes('\\fad('))
    check('ASS bilingual 输出两行（译文较小字号）', assBilingual.includes('Hello world') && assBilingual.includes('\\N{\\fs'))
    check('ASS karaoke 用词级 \\kf 标签', assKaraoke.includes('{\\kf') && assKaraoke.includes('Style: Karaoke') && assKaraoke.includes('\\kf'))
    const assKaraokeEst = dramaMod.buildStyledAss([{ start: 0, end: 2, text: '没有词级时间' }], { width: 1280, height: 720, fontName: 'DejaVu Sans', style: 'karaoke' })
    check('卡拉 OK 无词级时间戳时按字数估算', assKaraokeEst.includes('{\\kf'))

    // ── E1/C1/C5 合并集成（真实 mp4 + 原生音轨保留 + 音效 + 卡拉 OK 烧录）──
    const id2 = `mg${smokeTag}`
    const dir2 = dramaDir(id2)
    cleanupDirs.push(dir2)
    mkdirSync(dir2, { recursive: true })
    const mkVideoAt = async (destDir, name, withAudio, dur = 2) => {
      const args = ['-f', 'lavfi', '-i', `color=c=navy:s=320x240:d=${dur}:r=25`]
      if (withAudio) args.push('-f', 'lavfi', '-i', `sine=frequency=300:duration=${dur}:sample_rate=44100`)
      args.push('-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-crf', '32')
      if (withAudio) args.push('-c:a', 'aac', '-b:a', '96k')
      args.push(join(destDir, name))
      const r = await ffmpeg(args, 60_000)
      if (!r.ok) throw new Error(`生成镜头视频失败：${r.error}`)
    }
    await mkVideoAt(dir2, 'shot-1.mp4', true)
    await mkVideoAt(dir2, 'shot-2.mp4', false)
    await makeTone(join(dir2, 'voice-1.wav'), 440, 1.4)
    await makeTone(join(dir2, 'voice-2.wav'), 520, 1.2)
    await makeTone(join(dir2, 'bgm-song.wav'), 220, 1)
    const mergeTask2 = mkBaseTask({
      drama_id: id2,
      shots: [
        { shot_index: 1, scene_desc: '', characters: ['A'], action: '', camera: '', camera_movement: { type: '', intent: '' }, dialogue: '你好世界', prompt_en: '', transition: { type: '', description: '' }, audio_file: 'voice-1.wav', subtitle_words: [{ text: '你好', startMs: 0, endMs: 700 }, { text: '世界', startMs: 700, endMs: 1400 }], sfx: [{ type: 'whoosh', at: 'start', gain: 0.4 }], audio_fx: 'telephone' },
        { shot_index: 2, scene_desc: '', characters: ['B'], action: '', camera: '', camera_movement: { type: '', intent: '' }, dialogue: '再见', prompt_en: '', transition: { type: '', description: '' }, audio_file: 'voice-2.wav' },
      ],
      keep_native_audio: true,
      native_audio_mode: 'replace',
      bgm_file: 'bgm-song.wav',
      bgm_volume: 0.3,
      subtitle_style: 'karaoke',
    })
    writeFileSync(join(dir2, 'task.json'), JSON.stringify(mergeTask2, null, 2))
    const mres = await DR('POST', `${id2}/merge`, { subtitles: hasCjkFont })
    check('merge 合成成功（E1 原生音轨保留 + 混音总线）', mres.status === 200 && mres.data.ok === true && mres.data.voiced === 1, JSON.stringify({ status: mres.status, error: mres.data.error, warning: mres.data.voice_warning, voiced: mres.data.voiced }).slice(0, 300))
    if (mres.status === 200 && mres.data.ok) {
      const finalAbs = join(dir2, mres.data.file)
      const p = await probeMedia(finalAbs)
      check('成片存在、有音轨且时长约 4s', existsSync(finalAbs) && p.ok && p.hasAudio && Math.abs(p.duration - 4) < 0.4, `dur=${p.duration} audio=${p.hasAudio}`)
      check('混音无 warning', mres.data.voice_warning === null, mres.data.voice_warning)
      if (hasCjkFont) {
        check('字幕交付三件套落盘', Boolean(mres.data.subtitles) && existsSync(join(dir2, 'final.srt')) && existsSync(join(dir2, 'final.ass')) && existsSync(join(dir2, 'final.vtt')))
        const ass = existsSync(join(dir2, 'final.ass')) ? readFileSync(join(dir2, 'final.ass'), 'utf8') : ''
        check('成片 ASS 含卡拉 OK 标签', ass.includes('Style: Karaoke') && ass.includes('{\\kf'), ass.slice(0, 160))
      }
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  section('口播 anchor：统一 TTS / BGM 混音 / 可配置停顿（真实 ffmpeg）')
  {
    const id = `an${smokeTag}`
    const adir = anchorDir(id)
    cleanupDirs.push(adir)
    const img = join(adir, 'avatar.png')
    mkdirSync(adir, { recursive: true })
    const ir = await ffmpeg(['-f', 'lavfi', '-i', 'color=c=purple:s=320x240', '-frames:v', '1', img], 30_000)
    if (!ir.ok) throw new Error(`生成图片失败：${ir.error}`)
    const host = {
      resolveTtsKey: async () => 'tp-mimo',
      resolveCredential: async (_n, env) => (env === 'MINIMAX_API_KEY' ? 'mm-anchor' : ''),
      resolveKey: async () => 'mm-anchor',
      call: async (vendor, endpoint, opts) => {
        if (endpoint === '/t2a_v2') {
          return { base_resp: { status_code: 0 }, data: { audio: mp3Hex } }
        }
        throw new Error(`unexpected anchor call ${vendor} ${endpoint}`)
      },
    }
    const text = '这是第一句比较长的台词用来测试口播分段的逻辑。这是第二句同样比较长的台词用来验证停顿设置！'
    const start = await anchorMod.handleAnchorRoute('POST', '/agnes-studio/api/anchor/start', {
      text, mode: 'static', provider: 'minimax', voice_profile: { voice_id: 'female-shaonv', speed: 1.05 },
      image: { kind: 'url', value: img },
      bgm: `data:audio/wav;base64,${toneB64}`, bgm_volume: 0.3, bgm_loop: true, bgm_fade_in: 0.3, bgm_fade_out: 1,
      pause_ms: 400, reaction_tail: 0.2, subtitles: hasCjkFont,
    }, host)
    check('POST /anchor/start 接受 BGM/停顿/lipsync 字段', start.status === 200 && Boolean(start.data.anchor_id), JSON.stringify(start.data))
    if (start.status === 200) {
      const aid = start.data.anchor_id
      let task = null
      for (let i = 0; i < 60; i++) {
        await sleep(300)
        const got = await anchorMod.handleAnchorRoute('GET', `/agnes-studio/api/anchor/${aid}`, null, host)
        task = got.data
        if (task.status === 'completed' || task.status === 'failed') break
      }
      check('anchor 2 段配音完成', task?.status === 'completed' && task.segments.length === 2 && task.segments.every(s => s.status === 'done'), `${task?.status} ${task?.message}`)
      if (task?.status === 'completed') {
        const gap = task.segments[1].start - task.segments[0].end
        check('anchor 段间停顿按 pause_ms+reaction_tail 生效（约 0.6s）', Math.abs(gap - 0.6) < 0.2, gap)
        check('anchor 任务记录 provider/BGM 且成片含音轨', task.tts_provider === 'minimax' && Boolean(task.bgm_file) && existsSync(task.final_file || ''))
        const p = await probeMedia(task.final_file)
        check('anchor 成片有音轨', p.ok && p.hasAudio)
      }
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  section('OpenAPI 依赖与构建产物检查（仅确认可加载，不跑整包构建）')
  check('新模块均通过 TS 解析钩子加载', [audioMix, sfxMod, cleanMod, ttsMod, voiceLib, musicMod, lyricMod, lipMod, routesMod, dramaMod, anchorMod, toolboxMod].every(Boolean))
} catch (e) {
  console.error('\n[smoke-audio] 未捕获异常：', e)
  failures.push('uncaught exception')
} finally {
  // 还原环境
  globalThis.fetch = originalFetch
  globalThis.WebSocket = originalWebSocket
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  if (voiceLibBackup === null) {
    try { if (existsSync(voiceLibPath)) unlinkSync(voiceLibPath) } catch { /* ignore */ }
  } else {
    try { writeFileSync(voiceLibPath, voiceLibBackup, 'utf8') } catch { /* ignore */ }
  }
  for (const f of cleanupFiles) { try { if (existsSync(f)) unlinkSync(f) } catch { /* ignore */ } }
  for (const d of cleanupDirs) { try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ } }
  try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  for (const t of sfxMod.SFX_TYPES) {
    if (sfxPreexisting.has(t)) continue
    try {
      const f = join(sfxDir, `${t}.wav`)
      if (existsSync(f)) unlinkSync(f)
    } catch { /* ignore */ }
  }
}

console.log(`\n${failures.length === 0 ? '✅ 全部通过' : '❌ 有失败项'}：通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length > 0) {
  console.log('失败项：\n - ' + failures.join('\n - '))
  exitCode = 1
}
process.exit(exitCode)
