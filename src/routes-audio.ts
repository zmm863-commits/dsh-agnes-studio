/**
 * 1.4.0 · 音频（TTS / 音色库 / 清洗 / 音乐曲库）路由。
 *
 * 由 index.ts 的 V14 统一入口调用；只匹配音频/音乐路径，其余返回 null 交给
 * 后面的处理器。兼容两种前缀：
 *   /agnes-studio/api/audio/...  与  /api/audio/...
 *   /agnes-studio/api/music/...  与  /api/music/...
 */
import type { V14RouteHandler, V14RouteContext } from './v14-host.js'
import {
  synthesizeTts, listTtsVoices, designVoice, cloneVoice, probeAudioBufferDuration,
  type TtsHost,
} from './tts-engine.js'
import { listCustomVoices, saveCustomVoice, deleteCustomVoice } from './voice-library.js'
import { listMusicTracks, uploadMusic, startMusicGeneration, getMusicJob } from './music-engine.js'
import { cleanAudio, CLEAN_PRESETS, normalizeCleanPreset, CLEAN_UNSUPPORTED } from './audio-clean.js'

function normalizePath(pathname: string): string {
  let p = pathname
  if (p.startsWith('/agnes-studio/api/')) p = p.slice('/agnes-studio/api'.length)
  else if (p.startsWith('/api/')) p = p.slice('/api'.length)
  return p
}

async function readJsonSafe(c: V14RouteContext): Promise<{ ok: true; body: Record<string, any> } | { ok: false; result: { status: number; data: any } }> {
  try {
    const body = await c.readJson()
    return { ok: true, body: body && typeof body === 'object' ? body as Record<string, any> : {} }
  } catch {
    return { ok: false, result: { status: 400, data: { ok: false, error: '请求体不是合法 JSON' } } }
  }
}

function isConfigError(message: string): boolean {
  return /未配置|缺少|不支持|无法读取|没有提供/.test(message)
}

export const handleAudioRoute: V14RouteHandler = async (c) => {
  const p = normalizePath(c.path)
  const method = c.method.toUpperCase()
  const host = c.host as TtsHost & V14RouteContext['host']

  // ── /audio/* ──────────────────────────────────────────────────────────
  if (p === '/audio/providers' && method === 'GET') {
    const out = await listTtsVoices(host)
    return {
      status: 200,
      data: { ok: true, providers: out.providers, customVoices: listCustomVoices() },
    }
  }

  if (p === '/audio/voices' && method === 'GET') {
    return { status: 200, data: { ok: true, voices: listCustomVoices() } }
  }

  if (p === '/audio/preview' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const provider = String(body.provider ?? 'mimo').trim()
    const voiceId = String(body.voiceId ?? body.voice_id ?? body.voice ?? '').trim()
    const text = String(body.text ?? '').trim()
    if (text === '') return { status: 400, data: { ok: false, error: '缺少 text' } }
    const charCount = Array.from(text).length
    if (charCount > 30) {
      return { status: 400, data: { ok: false, error: `试听文本最多 30 字（当前 ${charCount} 字）` } }
    }
    if (voiceId === '') return { status: 400, data: { ok: false, error: '缺少 voiceId' } }
    const result = await synthesizeTts(host, {
      provider,
      voiceId,
      text,
      speed: body.speed === undefined ? undefined : Number(body.speed),
      pitch: body.pitch === undefined ? undefined : Number(body.pitch),
      emotion: body.emotion === undefined ? undefined : String(body.emotion),
      stylePrompt: body.stylePrompt === undefined ? undefined : String(body.stylePrompt),
      language: body.language === undefined ? undefined : String(body.language),
      timeoutMs: 60_000,
    })
    if (!result.ok || !result.audio) {
      const msg = result.error || '试听合成失败'
      return { status: isConfigError(msg) ? 400 : 502, data: { ok: false, error: msg, provider: result.provider } }
    }
    const mime = result.mime || 'audio/mpeg'
    const audioDataUrl = `data:${mime};base64,${result.audio.toString('base64')}`
    let durationMs: number | undefined
    const durSec = await probeAudioBufferDuration(result.audio, mime)
    if (durSec > 0) durationMs = Math.round(durSec * 1000)
    return {
      status: 200,
      data: {
        ok: true,
        audioDataUrl,
        ...(durationMs !== undefined ? { durationMs } : {}),
        mime,
        provider: result.provider,
        voiceId: result.voiceId ?? voiceId,
        ...(result.words ? { words: result.words } : {}),
      },
    }
  }

  if (p === '/audio/voice/save' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const saved = saveCustomVoice(parsed.body.voice)
    if (!saved.ok) return { status: 400, data: { ok: false, error: saved.error } }
    return { status: 200, data: { ok: true, voice: saved.voice } }
  }

  if (p === '/audio/voice/delete' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const id = String(parsed.body.id ?? '').trim()
    if (id === '') return { status: 400, data: { ok: false, error: '缺少 id' } }
    const removed = deleteCustomVoice(id)
    if (!removed) return { status: 404, data: { ok: false, error: `音色 ${id} 不存在` } }
    return { status: 200, data: { ok: true, deleted: id } }
  }

  if (p === '/audio/voice-design' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const prompt = String(body.prompt ?? '').trim()
    if (prompt === '') return { status: 400, data: { ok: false, error: '缺少音色描述 prompt' } }
    const previewText = body.previewText !== undefined ? String(body.previewText) : (body.preview_text !== undefined ? String(body.preview_text) : undefined)
    const name = String(body.name ?? prompt.slice(0, 20)).trim()
    const designed = await designVoice(host, { prompt, previewText, name })
    if (!designed.ok) {
      return { status: isConfigError(designed.error ?? '') ? 400 : 502, data: { ok: false, error: designed.error || '音色设计失败' } }
    }
    let savedVoice: any = undefined
    if (designed.voiceId) {
      const saved = saveCustomVoice({
        name: name || 'AI 设计音色',
        provider: 'minimax',
        voiceId: designed.voiceId,
        language: 'zh-CN',
      })
      if (saved.ok) savedVoice = saved.voice
    }
    return {
      status: 200,
      data: {
        ok: true,
        ...(designed.voiceId ? { voiceId: designed.voiceId } : {}),
        ...(designed.audioDataUrl ? { audioDataUrl: designed.audioDataUrl } : {}),
        ...(savedVoice ? { voice: savedVoice } : {}),
        ...(designed.error ? { warning: designed.error } : {}),
      },
    }
  }

  if (p === '/audio/voice-clone' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const name = String(body.name ?? '').trim()
    if (name === '') return { status: 400, data: { ok: false, error: '缺少音色名称 name' } }
    const audioDataUrl = String(body.audioDataUrl ?? body.audio_data_url ?? '')
    if (audioDataUrl === '') return { status: 400, data: { ok: false, error: '缺少音频 audioDataUrl' } }
    const cloned = await cloneVoice(host, { name, audioDataUrl })
    if (!cloned.ok) {
      return { status: isConfigError(cloned.error ?? '') ? 400 : 502, data: { ok: false, error: cloned.error || '音色复刻失败' } }
    }
    let savedVoice: any = undefined
    if (cloned.voiceId) {
      const saved = saveCustomVoice({
        name,
        provider: 'minimax',
        voiceId: cloned.voiceId,
        cloned: true,
        language: body.language !== undefined ? String(body.language) : undefined,
      })
      if (saved.ok) savedVoice = saved.voice
    }
    return {
      status: 200,
      data: {
        ok: true,
        voiceId: cloned.voiceId,
        ...(cloned.demoAudioDataUrl ? { demoAudioDataUrl: cloned.demoAudioDataUrl } : {}),
        ...(savedVoice ? { voice: savedVoice } : {}),
      },
    }
  }

  if (p === '/audio/clean' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const op = String(body.operation ?? body.mode ?? '').trim().toLowerCase()
    if (op !== '' && /dereverb|reverb|separat|vocal|stem|去混响|人声分离/.test(op)) {
      return {
        status: 400,
        data: {
          ok: false,
          error: `音频清洗明确不支持「${body.operation ?? body.mode}」：只做降噪/去齿音/响度归一（${CLEAN_UNSUPPORTED.join('、')}需要专门的声源分离模型）。`,
          unsupported: [...CLEAN_UNSUPPORTED],
        },
      }
    }
    const presetRaw = String(body.preset ?? 'medium').trim().toLowerCase()
    if (!['light', 'medium', 'strong'].includes(presetRaw)) {
      return {
        status: 400,
        data: { ok: false, error: `未知 preset「${body.preset}」；可选：light / medium / strong`, presets: CLEAN_PRESETS },
      }
    }
    const result = await cleanAudio({ dataUrl: body.dataUrl, preset: normalizeCleanPreset(presetRaw) })
    if (!result.ok) return { status: isConfigError(result.error ?? '') || /dataUrl|音频/.test(result.error ?? '') ? 400 : 500, data: { ok: false, error: result.error || '音频清洗失败', unsupported: [...CLEAN_UNSUPPORTED] } }
    return { status: 200, data: result }
  }

  // ── /music/* ──────────────────────────────────────────────────────────
  if ((p === '/music/library' || p === '/music/list') && method === 'GET') {
    const tracks = await listMusicTracks()
    return { status: 200, data: { ok: true, tracks } }
  }

  if (p === '/music/upload' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const uploaded = await uploadMusic({ dataUrl: body.dataUrl, name: body.name })
    if (!uploaded.ok) return { status: 400, data: { ok: false, error: uploaded.error } }
    return {
      status: 200,
      data: {
        ok: true,
        track: uploaded.track,
        name: uploaded.track.name,
        rel: uploaded.track.rel,
        bytes: uploaded.track.bytes,
        ...(uploaded.track.durationMs !== undefined ? { durationMs: uploaded.track.durationMs } : {}),
      },
    }
  }

  if (p === '/music/generate' && method === 'POST') {
    const parsed = await readJsonSafe(c)
    if (!parsed.ok) return parsed.result
    const body = parsed.body
    const started = await startMusicGeneration(c.host, {
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      instrumental: body.instrumental === true,
      lyrics: typeof body.lyrics === 'string' ? body.lyrics : undefined,
    })
    if (!started.ok) {
      const msg = started.error || 'Mureka 生成提交失败'
      return {
        status: isConfigError(msg) ? 400 : 502,
        data: { ok: false, ...(started.id ? { id: started.id } : {}), status: started.status ?? 'failed', error: msg },
      }
    }
    return { status: 200, data: { ok: true, id: started.id, status: started.status ?? 'running' } }
  }

  if (p === '/music/status' && method === 'GET') {
    const id = String(c.url.searchParams.get('id') ?? '').trim()
    if (id === '') return { status: 400, data: { ok: false, error: '缺少 id' } }
    const job = getMusicJob(id)
    if (!job) return { status: 404, data: { ok: false, error: `音乐任务 ${id} 不存在（id 无效或已过期）` } }
    return {
      status: 200,
      data: {
        ok: true,
        id: job.id,
        status: job.status,
        message: job.message ?? null,
        error: job.error ?? null,
        track: job.track ?? null,
        prompt: job.prompt,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      },
    }
  }

  return null
}
