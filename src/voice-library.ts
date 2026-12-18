/**
 * 1.4.0 · C3 角色声线档案（用户自定义音色库）。
 *
 * 持久化在 `dataRoot()/voice-library.json`：
 *   { voices: [{ id, name, provider, voiceId, speed?, pitch?, emotion?,
 *                stylePrompt?, language?, cloned?, createdAt }] }
 *
 * 只负责 CRUD 与字段归一；试听 / 音色设计 / 复刻在 tts-engine 与路由里完成。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataRoot } from './ffmpeg.js'

export interface CustomVoice {
  id: string
  name: string
  provider: 'mimo' | 'minimax' | 'edge' | string
  voiceId: string
  speed?: number
  pitch?: number
  emotion?: string
  stylePrompt?: string
  language?: string
  cloned?: boolean
  createdAt: number
}

export interface VoiceLibraryFile {
  voices: CustomVoice[]
}

export function voiceLibraryPath(): string {
  return join(dataRoot(), 'voice-library.json')
}

function cleanStr(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function normalizeVoice(raw: unknown, index: number): CustomVoice | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const voiceId = cleanStr(r.voiceId ?? r.voice_id, 120)
  const name = cleanStr(r.name, 80) || voiceId || `音色 ${index + 1}`
  if (!voiceId) return null
  const providerRaw = cleanStr(r.provider, 20).toLowerCase()
  const provider = providerRaw === 'minimax' || providerRaw === 'edge' || providerRaw === 'mimo' ? providerRaw : (providerRaw || 'mimo')
  const voice: CustomVoice = {
    id: cleanStr(r.id, 80) || `v-${randomUUID().slice(0, 8)}`,
    name,
    provider,
    voiceId,
    createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : Date.now(),
  }
  const speed = Number(r.speed)
  if (Number.isFinite(speed) && speed > 0) voice.speed = Math.min(2, Math.max(0.5, speed))
  const pitch = Number(r.pitch)
  if (Number.isFinite(pitch)) voice.pitch = Math.min(12, Math.max(-12, pitch))
  const emotion = cleanStr(r.emotion, 40)
  if (emotion) voice.emotion = emotion
  const stylePrompt = cleanStr(r.stylePrompt ?? r.style_prompt, 1000)
  if (stylePrompt) voice.stylePrompt = stylePrompt
  const language = cleanStr(r.language, 20)
  if (language) voice.language = language
  if (r.cloned === true) voice.cloned = true
  return voice
}

/** 读取音色库（文件损坏时返回空库，不抛错）。 */
export function loadVoiceLibrary(): VoiceLibraryFile {
  try {
    const p = voiceLibraryPath()
    if (!existsSync(p)) return { voices: [] }
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as { voices?: unknown }
    const list = Array.isArray(parsed?.voices) ? parsed.voices : []
    const voices: CustomVoice[] = []
    const seen = new Set<string>()
    list.forEach((item, i) => {
      const v = normalizeVoice(item, i)
      if (!v) return
      if (seen.has(v.id)) v.id = `v-${randomUUID().slice(0, 8)}`
      seen.add(v.id)
      voices.push(v)
    })
    return { voices }
  } catch {
    return { voices: [] }
  }
}

function saveVoiceLibrary(lib: VoiceLibraryFile): void {
  const p = voiceLibraryPath()
  try { mkdirSync(dirname(p), { recursive: true }) } catch { /* ignore */ }
  const tmp = `${p}.tmp-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(lib, null, 2), 'utf8')
  renameSync(tmp, p)
}

export function listCustomVoices(): CustomVoice[] {
  return loadVoiceLibrary().voices
}

export function findCustomVoice(id: string): CustomVoice | null {
  return listCustomVoices().find(v => v.id === id) ?? null
}

/**
 * 新增或更新一个音色。带 id 且已存在 → 更新（保留 createdAt）；否则新建。
 */
export function saveCustomVoice(
  input: Record<string, unknown>,
): { ok: true; voice: CustomVoice } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: '缺少 voice 对象' }
  const r = input as Record<string, unknown>
  const voiceId = cleanStr(r.voiceId ?? r.voice_id, 120)
  if (!voiceId) return { ok: false, error: '缺少 voiceId（音色 id）' }
  const name = cleanStr(r.name, 80)
  if (!name) return { ok: false, error: '缺少音色名称 name' }
  const providerRaw = cleanStr(r.provider, 20).toLowerCase() || 'mimo'
  if (!['mimo', 'minimax', 'edge'].includes(providerRaw)) {
    return { ok: false, error: `不支持的 provider「${providerRaw}」；可选 mimo / minimax / edge` }
  }
  const lib = loadVoiceLibrary()
  const wantedId = cleanStr(r.id, 80)
  const existingIndex = wantedId ? lib.voices.findIndex(v => v.id === wantedId) : -1
  const existing = existingIndex >= 0 ? lib.voices[existingIndex]! : undefined
  const normalized = normalizeVoice({
    ...r,
    id: wantedId || existing?.id || `v-${randomUUID().slice(0, 8)}`,
    name,
    provider: providerRaw,
    voiceId,
    createdAt: existing?.createdAt ?? Date.now(),
  }, existingIndex >= 0 ? existingIndex : lib.voices.length)
  if (!normalized) return { ok: false, error: '音色字段不合法' }
  if (existingIndex >= 0) lib.voices[existingIndex] = normalized
  else lib.voices.push(normalized)
  try {
    saveVoiceLibrary(lib)
  } catch (e) {
    return { ok: false, error: `音色库写入失败：${e instanceof Error ? e.message : String(e)}` }
  }
  return { ok: true, voice: normalized }
}

export function deleteCustomVoice(id: string): boolean {
  const key = cleanStr(id, 80)
  if (!key) return false
  const lib = loadVoiceLibrary()
  const next = lib.voices.filter(v => v.id !== key)
  if (next.length === lib.voices.length) return false
  try {
    saveVoiceLibrary({ voices: next })
    return true
  } catch {
    return false
  }
}
