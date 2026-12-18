/**
 * 1.4.0 · P8 短剧配音 / 音频 / 逐镜音效 UI（C1–C6 / C8 / C9）。
 *
 * 全部是独立 React 组件（createElement，无 JSX），由 drama-views / drama-renderers
 * 以 createElement 挂载 —— 这样每个区域的表单/弹窗状态与轮询生命周期都在组件内
 * 自持，不必把二十多个 state 再堆回 drama-panel.tsx。
 *
 * 数据改动后统一 `onRefresh()` 重新拉任务；错误原文透传到界面，不做静默降级。
 */
import { createElement, useState, useEffect, useCallback, useRef } from './react-shim.ts'
import { t } from './i18n.ts'
import {
  type DramaTask, type DramaShot, type DramaVoiceProfile, type TtsProviderInfo, type CustomVoice,
  type MusicTrack, type DramaSfxItem, type VoiceFirstShotResult, type TranslateLine,
  previewTts, fetchTtsProviders, saveCustomVoice, deleteCustomVoice, designCustomVoice, cloneCustomVoice,
  listMusicTracks, uploadMusicTrack, startMusicGeneration, getMusicGeneration,
  importDramaBgm, voiceAction, updateShotSettings, runVoiceFirst, setSubtitleStyle, translateDramaLines,
  mediaUrl, readFileAsDataUrl,
} from './drama.ts'

/** 试听固定短句（≤30 字，宿主校验上限）。 */
const PREVIEW_TEXT = '你好，这是配音引擎试听。'

const FALLBACK_PROVIDERS: TtsProviderInfo[] = [
  {
    id: 'mimo', name: 'MiMo', configured: true, keyEnv: 'MIMO_API_KEY',
    voices: [
      { id: 'mimo_default', name: '默认音色', lang: 'zh-CN' },
      { id: 'mimo_female_1', name: '女声 · 温柔', lang: 'zh-CN' },
      { id: 'mimo_male_1', name: '男声 · 沉稳', lang: 'zh-CN' },
    ],
  },
  { id: 'minimax', name: 'MiniMax Speech', configured: true, keyEnv: 'MINIMAX_API_KEY', voices: [] },
  { id: 'edge', name: 'Edge TTS', configured: true, keyEnv: '', voices: [] },
]

const SFX_TYPE_LABELS: Record<string, string> = {
  whoosh: '呼啸', riser: '渐强', impact: '撞击', heartbeat: '心跳', ambience: '环境',
}
const AUDIO_FX_LABELS: Record<string, string> = {
  telephone: '电话', auditorium: '礼堂', echo: '回声', robot: '机器人',
}
const SUBTITLE_STYLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'default', label: '默认' },
  { value: 'vertical', label: '竖排' },
  { value: 'cinema', label: '影院' },
  { value: 'bilingual', label: '双语' },
  { value: 'karaoke', label: '卡拉 OK' },
]
const LANGUAGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'zh', label: '中文 (zh)' },
  { value: 'en', label: 'English (en)' },
  { value: 'ja', label: '日本語 (ja)' },
  { value: 'ko', label: '한국어 (ko)' },
  { value: 'es', label: 'Español (es)' },
]

const rowStyle = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' as const }
const labelStyle = { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' }
const hintStyle = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5 }
const subTitleStyle = { fontSize: '13px', fontWeight: 600, margin: '10px 0 6px', color: 'var(--ag-text, #0c1a33)' }
const errStyle = { fontSize: '12px', color: '#ff6b6b', marginTop: '4px' }
const okStyle = { fontSize: '12px', color: '#2ecc71', marginTop: '4px' }
const smallInput = { padding: '3px 6px', fontSize: '12px' }
const smallSelect = { padding: '3px 6px', fontSize: '12px', width: 'auto' }
const overlayStyle = {
  position: 'fixed' as const, left: 0, top: 0, right: 0, bottom: 0, zIndex: 80,
  background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
}
const modalStyle = {
  width: '560px', maxWidth: '100%', maxHeight: '84vh', overflowY: 'auto' as const,
  borderRadius: '12px', padding: '14px',
  background: 'var(--ag-surface, #ffffff)', color: 'var(--ag-text, #0c1a33)',
  border: '1px solid var(--ag-line, rgba(32,74,150,0.15))',
  boxShadow: '0 12px 40px rgba(0,0,0,0.28)',
}

function msgOf(e: unknown, fallback: string): string {
  return e instanceof Error && e.message !== '' ? e.message : fallback
}

function defaultVoiceId(provider: string): string {
  if (provider === 'edge') return 'zh-CN-XiaoxiaoNeural'
  if (provider === 'minimax') return 'male-qn-qingse'
  return 'mimo_default'
}

function collectSpeakers(shots: DramaShot[], profiles: Record<string, DramaVoiceProfile> | undefined): string[] {
  const names: string[] = []
  for (const s of shots) {
    if (!String(s.dialogue || '').trim()) continue
    const name = String(s.dialogue_speaker || s.characters?.[0] || '').trim() || '旁白'
    if (!names.includes(name)) names.push(name)
  }
  for (const name of Object.keys(profiles || {})) if (!names.includes(name)) names.push(name)
  return names
}

function voiceOptionsFor(
  providerId: string,
  providers: TtsProviderInfo[],
  customVoices: CustomVoice[],
  current?: string,
): Array<{ id: string; name: string }> {
  const provider = providers.find(p => p.id === providerId)
  const out: Array<{ id: string; name: string }> = []
  for (const v of provider?.voices || []) out.push({ id: v.id, name: v.name })
  for (const v of customVoices) {
    if ((v.provider || 'mimo') !== providerId) continue
    if (out.some(x => x.id === v.voiceId)) continue
    out.push({ id: v.voiceId, name: `★ ${v.name}` })
  }
  if (current && !out.some(x => x.id === current)) out.push({ id: current, name: current })
  return out
}

function effectiveProviders(providers: TtsProviderInfo[]): TtsProviderInfo[] {
  return providers.length > 0 ? providers : FALLBACK_PROVIDERS
}

function initialProfiles(task: DramaTask, speakers: string[]): Record<string, DramaVoiceProfile> {
  const out: Record<string, DramaVoiceProfile> = {}
  for (const [k, v] of Object.entries(task.voice_profiles || {})) out[k] = { ...v }
  for (const name of speakers) {
    if (out[name] && out[name].voice_id) continue
    const voice = out[name]?.voice_id || task.voice_map?.[name] || 'mimo_default'
    const provider = out[name]?.provider || (voice.startsWith('zh-') ? 'edge' : (voice === 'mimo_default' || voice.startsWith('mimo_') ? 'mimo' : 'minimax'))
    out[name] = { ...(out[name] || {}), provider, voice_id: voice }
  }
  return out
}

// ─── C3 · 单行声线编辑 + 试听 ───────────────────────────────────────────────

function VoiceProfileRow(props: {
  name: string
  profile: DramaVoiceProfile
  providers: TtsProviderInfo[]
  customVoices: CustomVoice[]
  onChange: (profile: DramaVoiceProfile) => void
}) {
  const { name, profile, providers, customVoices, onChange } = props
  const [audio, setAudio] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const providerId = profile.provider || 'mimo'
  const voiceId = profile.voice_id || ''
  const options = voiceOptionsFor(providerId, providers, customVoices, voiceId)

  const handleProvider = (id: string) => {
    setAudio('')
    setErr('')
    onChange({ ...profile, provider: id, voice_id: defaultVoiceId(id) })
  }

  const handlePreview = async () => {
    if (!voiceId) { setErr(t('请先选择音色')); return }
    setBusy(true); setErr(''); setAudio('')
    try {
      const payload: Parameters<typeof previewTts>[0] = { provider: providerId, voiceId, text: PREVIEW_TEXT }
      if (typeof profile.speed === 'number' && Number.isFinite(profile.speed)) payload.speed = profile.speed
      if (typeof profile.pitch === 'number' && Number.isFinite(profile.pitch)) payload.pitch = profile.pitch
      if (profile.emotion && profile.emotion.trim() !== '') payload.emotion = profile.emotion.trim()
      const r = await previewTts(payload)
      setAudio(r.audioDataUrl)
    } catch (e) {
      setErr(msgOf(e, t('试听失败')))
    } finally {
      setBusy(false)
    }
  }

  return createElement(
    'div',
    { style: { display: 'flex', flexDirection: 'column' as const, gap: '4px', padding: '6px 0', borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' } },
    createElement(
      'div',
      { style: rowStyle },
      createElement('span', { style: { ...labelStyle, minWidth: '56px', fontWeight: 600 } }, name === '旁白' ? t('旁白') : name),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '150px' },
          value: providerId,
          title: t('配音引擎'),
          onChange: (e: any) => handleProvider(String(e.target.value)),
        },
        ...providers.map((p) => createElement(
          'option',
          { key: p.id, value: p.id },
          p.configured ? p.name : t('{0}（未配置）', [p.name]),
        )),
      ),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '170px' },
          value: voiceId,
          title: t('音色'),
          onChange: (e: any) => { setAudio(''); onChange({ ...profile, voice_id: String(e.target.value) }) },
        },
        options.length === 0
          ? createElement('option', { value: voiceId }, voiceId || t('（无可用音色）'))
          : null,
        ...options.map((v) => createElement('option', { key: v.id, value: v.id }, v.name)),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' }, title: t('语速 0.5~2') },
        t('语速'),
        createElement('input', {
          className: 'agnes-input',
          type: 'number', min: 0.5, max: 2, step: 0.05,
          style: { ...smallInput, width: '62px' },
          value: typeof profile.speed === 'number' ? String(profile.speed) : '',
          placeholder: '1.0',
          onChange: (e: any) => {
            const raw = String(e.target.value)
            const n = Number(raw)
            onChange({ ...profile, speed: raw.trim() === '' || !Number.isFinite(n) ? undefined : n })
          },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' }, title: t('音高 -12~12') },
        t('音高'),
        createElement('input', {
          className: 'agnes-input',
          type: 'number', min: -12, max: 12, step: 1,
          style: { ...smallInput, width: '54px' },
          value: typeof profile.pitch === 'number' ? String(profile.pitch) : '',
          placeholder: '0',
          onChange: (e: any) => {
            const raw = String(e.target.value)
            const n = Number(raw)
            onChange({ ...profile, pitch: raw.trim() === '' || !Number.isFinite(n) ? undefined : n })
          },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('情绪'),
        createElement('input', {
          className: 'agnes-input',
          style: { ...smallInput, width: '88px' },
          value: profile.emotion || '',
          placeholder: t('如：平静/激动'),
          onChange: (e: any) => onChange({ ...profile, emotion: String(e.target.value) }),
        }),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          disabled: busy,
          title: t('用当前声线试听固定短句'),
          onClick: () => { void handlePreview() },
        },
        busy ? t('试听中…') : t('试听'),
      ),
    ),
    audio
      ? createElement('audio', { controls: true, src: audio, style: { height: '28px', maxWidth: '260px' } })
      : null,
    err ? createElement('div', { style: errStyle }, err) : null,
  )
}

// ─── C3 · 音色库弹窗（保存当前声线 / 删除 / 音色设计 / 复刻）───────────────

function VoiceLibraryModal(props: {
  speakers: string[]
  selectedName: string
  profile: DramaVoiceProfile | undefined
  customVoices: CustomVoice[]
  reloadVoices: () => Promise<void> | void
  onSelectSpeaker: (name: string) => void
  onApply: (profile: DramaVoiceProfile) => void
  onClose: () => void
  onError?: (msg: string) => void
}) {
  const { speakers, selectedName, profile, customVoices, reloadVoices, onSelectSpeaker, onApply, onClose, onError } = props
  const [libName, setLibName] = useState('')
  const [libMsg, setLibMsg] = useState('')
  const [libErr, setLibErr] = useState('')
  const [busy, setBusy] = useState('')
  // 音色设计
  const [designPrompt, setDesignPrompt] = useState('')
  const [designPreview, setDesignPreview] = useState('')
  const [designName, setDesignName] = useState('')
  const [designAudio, setDesignAudio] = useState('')
  const [designMsg, setDesignMsg] = useState('')
  const [designErr, setDesignErr] = useState('')
  const [designBusy, setDesignBusy] = useState(false)
  // 音色复刻
  const [cloneName, setCloneName] = useState('')
  const [cloneAudio, setCloneAudio] = useState('')
  const [cloneAudioName, setCloneAudioName] = useState('')
  const [cloneDemo, setCloneDemo] = useState('')
  const [cloneMsg, setCloneMsg] = useState('')
  const [cloneErr, setCloneErr] = useState('')
  const [cloneBusy, setCloneBusy] = useState(false)

  const handleSaveCurrent = async () => {
    if (!libName.trim()) { setLibErr(t('请填写音色名称')); return }
    if (!profile || !profile.voice_id) { setLibErr(t('当前角色还没有可保存的声线')); return }
    setBusy('save'); setLibErr(''); setLibMsg('')
    try {
      const voice: Parameters<typeof saveCustomVoice>[0] = {
        name: libName.trim(),
        provider: profile.provider || 'mimo',
        voiceId: profile.voice_id,
      }
      if (typeof profile.speed === 'number' && Number.isFinite(profile.speed)) voice.speed = profile.speed
      if (typeof profile.pitch === 'number' && Number.isFinite(profile.pitch)) voice.pitch = profile.pitch
      if (profile.emotion && profile.emotion.trim() !== '') voice.emotion = profile.emotion.trim()
      if (profile.style_prompt && profile.style_prompt.trim() !== '') voice.stylePrompt = profile.style_prompt.trim()
      await saveCustomVoice(voice)
      setLibMsg(t('已保存到音色库'))
      setLibName('')
      await reloadVoices()
    } catch (e) {
      const msg = msgOf(e, t('保存音色失败'))
      setLibErr(msg); onError?.(msg)
    } finally {
      setBusy('')
    }
  }

  const handleDelete = async (v: CustomVoice) => {
    setBusy(`del:${v.id}`); setLibErr(''); setLibMsg('')
    try {
      await deleteCustomVoice(v.id)
      setLibMsg(t('已删除音色 {0}', [v.name]))
      await reloadVoices()
    } catch (e) {
      const msg = msgOf(e, t('删除音色失败'))
      setLibErr(msg); onError?.(msg)
    } finally {
      setBusy('')
    }
  }

  const handleDesign = async () => {
    if (!designPrompt.trim()) { setDesignErr(t('请填写音色描述')); return }
    setDesignBusy(true); setDesignErr(''); setDesignMsg(''); setDesignAudio('')
    try {
      const r = await designCustomVoice({
        prompt: designPrompt.trim(),
        previewText: designPreview.trim() || undefined,
        name: designName.trim() || undefined,
      })
      if (r.audioDataUrl) setDesignAudio(r.audioDataUrl)
      setDesignMsg(r.voiceId ? t('已设计音色 {0}，并加入音色库', [r.voiceId]) : t('音色设计完成'))
      if (r.warning) setDesignErr(`⚠ ${r.warning}`)
      await reloadVoices()
    } catch (e) {
      const msg = msgOf(e, t('音色设计失败'))
      setDesignErr(msg); onError?.(msg)
    } finally {
      setDesignBusy(false)
    }
  }

  const handleClone = async () => {
    if (!cloneName.trim()) { setCloneErr(t('请填写音色名称')); return }
    if (!cloneAudio) { setCloneErr(t('请先选择要复刻的音频')); return }
    setCloneBusy(true); setCloneErr(''); setCloneMsg(''); setCloneDemo('')
    try {
      const r = await cloneCustomVoice({ name: cloneName.trim(), audioDataUrl: cloneAudio })
      if (r.demoAudioDataUrl) setCloneDemo(r.demoAudioDataUrl)
      setCloneMsg(t('复刻完成，已加入音色库'))
      await reloadVoices()
    } catch (e) {
      const msg = msgOf(e, t('音色复刻失败'))
      setCloneErr(msg); onError?.(msg)
    } finally {
      setCloneBusy(false)
    }
  }

  return createElement(
    'div',
    { style: overlayStyle, onClick: onClose },
    createElement(
      'div',
      { style: modalStyle, onClick: (e: any) => e.stopPropagation() },
      createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' } },
        createElement('div', { style: { fontSize: '14px', fontWeight: 600 } }, t('音色库')),
        createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', onClick: onClose }, '✕'),
      ),

      // 保存当前声线
      createElement(
        'div',
        { style: { marginBottom: '10px' } },
        createElement('div', { style: subTitleStyle }, t('保存当前声线')),
        createElement(
          'div',
          { style: rowStyle },
          createElement(
            'select',
            {
              className: 'agnes-select',
              style: { ...smallSelect, maxWidth: '140px' },
              value: selectedName,
              onChange: (e: any) => onSelectSpeaker(String(e.target.value)),
            },
            ...(speakers.length > 0 ? speakers : ['旁白']).map((name) =>
              createElement('option', { key: name, value: name }, name === '旁白' ? t('旁白') : name),
            ),
          ),
          createElement('input', {
            className: 'agnes-input',
            style: { ...smallInput, flex: 1, minWidth: '120px' },
            value: libName,
            placeholder: t('音色名称，例如：女主温柔'),
            onChange: (e: any) => setLibName(String(e.target.value)),
          }),
          createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: busy === 'save',
              onClick: () => { void handleSaveCurrent() },
            },
            busy === 'save' ? t('保存中…') : t('保存当前声线'),
          ),
        ),
        createElement(
          'div',
          { style: hintStyle },
          profile && profile.voice_id
            ? t('当前声线：{0} / {1}', [profile.provider || 'mimo', profile.voice_id])
            : t('当前角色还没有声线，先在上方选择引擎与音色'),
        ),
        libMsg ? createElement('div', { style: okStyle }, libMsg) : null,
        libErr ? createElement('div', { style: errStyle }, libErr) : null,
      ),

      // 已有音色
      createElement(
        'div',
        { style: { marginBottom: '10px' } },
        createElement('div', { style: subTitleStyle }, t('已有音色（{0}）', [customVoices.length])),
        customVoices.length === 0
          ? createElement('div', { style: hintStyle }, t('音色库还是空的：可以保存当前声线、设计或复刻一个新音色。'))
          : createElement(
              'div',
              null,
              ...customVoices.map((v) => createElement(
                'div',
                { key: v.id, style: { ...rowStyle, justifyContent: 'space-between', padding: '3px 0' } },
                createElement(
                  'span',
                  { style: { ...labelStyle, fontSize: '12px' } },
                  `${v.name} · ${v.provider} · ${v.voiceId}${v.cloned ? t(' · 复刻') : ''}`,
                ),
                createElement(
                  'span',
                  { style: { display: 'inline-flex', gap: '4px' } },
                  createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                      title: t('套用到当前选中的角色'),
                      onClick: () => {
                        const next: DramaVoiceProfile = { provider: v.provider, voice_id: v.voiceId }
                        if (typeof v.speed === 'number') next.speed = v.speed
                        if (typeof v.pitch === 'number') next.pitch = v.pitch
                        if (v.emotion) next.emotion = v.emotion
                        if (v.stylePrompt) next.style_prompt = v.stylePrompt
                        onApply(next)
                        setLibMsg(t('已套用到 {0}（记得点保存声线）', [selectedName || t('当前角色')]))
                      },
                    },
                    t('套用'),
                  ),
                  createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'agnes-btn agnes-btn-sm agnes-btn-danger',
                      disabled: busy === `del:${v.id}`,
                      onClick: () => { void handleDelete(v) },
                    },
                    busy === `del:${v.id}` ? t('删除中…') : t('删除'),
                  ),
                ),
              )),
            ),
      ),

      // 音色设计
      createElement(
        'div',
        { style: { marginBottom: '10px', borderTop: '1px solid var(--ag-line, rgba(32,74,150,0.15))', paddingTop: '8px' } },
        createElement('div', { style: subTitleStyle }, t('音色设计')),
        createElement(
          'div',
          { style: hintStyle },
          t('用文字描述想要的音色（MiniMax 音色设计），可附带试听文案；需要 MINIMAX_API_KEY。'),
        ),
        createElement('input', {
          className: 'agnes-input',
          style: { ...smallInput, width: '100%', marginTop: '4px' },
          value: designPrompt,
          placeholder: t('例如：温柔的中年男声，低沉沙哑，语速偏慢'),
          onChange: (e: any) => setDesignPrompt(String(e.target.value)),
        }),
        createElement(
          'div',
          { style: { ...rowStyle, marginTop: '4px' } },
          createElement('input', {
            className: 'agnes-input',
            style: { ...smallInput, flex: 1, minWidth: '110px' },
            value: designPreview,
            placeholder: t('试听文案（可选）'),
            onChange: (e: any) => setDesignPreview(String(e.target.value)),
          }),
          createElement('input', {
            className: 'agnes-input',
            style: { ...smallInput, width: '120px' },
            value: designName,
            placeholder: t('音色名称（可选）'),
            onChange: (e: any) => setDesignName(String(e.target.value)),
          }),
          createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: designBusy,
              onClick: () => { void handleDesign() },
            },
            designBusy ? t('设计中…') : t('设计音色'),
          ),
        ),
        designAudio ? createElement('audio', { controls: true, src: designAudio, style: { height: '28px', marginTop: '4px', maxWidth: '260px' } }) : null,
        designMsg ? createElement('div', { style: okStyle }, designMsg) : null,
        designErr ? createElement('div', { style: errStyle }, designErr) : null,
      ),

      // 音色复刻
      createElement(
        'div',
        { style: { borderTop: '1px solid var(--ag-line, rgba(32,74,150,0.15))', paddingTop: '8px' } },
        createElement('div', { style: subTitleStyle }, t('音色复刻')),
        createElement(
          'div',
          { style: hintStyle },
          t('上传一段清晰人声（建议 10–60 秒），复刻成可复用音色；需要 MINIMAX_API_KEY。'),
        ),
        createElement(
          'div',
          { style: { ...rowStyle, marginTop: '4px' } },
          createElement('input', {
            className: 'agnes-input',
            style: { ...smallInput, width: '140px' },
            value: cloneName,
            placeholder: t('音色名称'),
            onChange: (e: any) => setCloneName(String(e.target.value)),
          }),
          createElement(
            'label',
            { className: 'agnes-btn agnes-btn-sm agnes-btn-ghost' },
            cloneAudioName ? t('已选择：{0}', [cloneAudioName]) : t('选择音频文件'),
            createElement('input', {
              type: 'file', accept: 'audio/*', style: { display: 'none' },
              onChange: async (e: any) => {
                const file = e.target?.files?.[0] as File | undefined
                if (!file) return
                try {
                  setCloneAudio(await readFileAsDataUrl(file))
                  setCloneAudioName(file.name)
                  setCloneErr('')
                } catch (err) {
                  setCloneErr(msgOf(err, t('读取音频失败')))
                }
              },
            }),
          ),
          createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: cloneBusy,
              onClick: () => { void handleClone() },
            },
            cloneBusy ? t('复刻中…') : t('复刻音色'),
          ),
        ),
        cloneDemo ? createElement('audio', { controls: true, src: cloneDemo, style: { height: '28px', marginTop: '4px', maxWidth: '260px' } }) : null,
        cloneMsg ? createElement('div', { style: okStyle }, cloneMsg) : null,
        cloneErr ? createElement('div', { style: errStyle }, cloneErr) : null,
      ),
    ),
  )
}

// ─── C3 · 角色声线档案编辑器 ────────────────────────────────────────────────

function VoiceProfileEditor(props: {
  task: DramaTask
  speakers: string[]
  providers: TtsProviderInfo[]
  customVoices: CustomVoice[]
  reloadVoices: () => Promise<void> | void
  onRefresh?: () => Promise<void> | void
  onError?: (msg: string) => void
  onNotice?: (msg: string) => void
}) {
  const { task, speakers, providers, customVoices, reloadVoices, onRefresh, onError, onNotice } = props
  const [profiles, setProfiles] = useState(initialProfiles(task, speakers) as Record<string, DramaVoiceProfile>)
  const [saveBusy, setSaveBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [libOpen, setLibOpen] = useState(false)
  const [selectedName, setSelectedName] = useState(speakers[0] || '')

  // 换任务时重置草稿
  useEffect(() => {
    setProfiles(initialProfiles(task, speakers))
    setMsg('')
    setErr('')
    setLibOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.drama_id])

  const speakerKey = speakers.join('|')
  useEffect(() => {
    setProfiles((prev: Record<string, DramaVoiceProfile>) => {
      let changed = false
      const next = { ...prev }
      for (const name of speakers) {
        if (!next[name] || !next[name].voice_id) {
          const cur = next[name] || {}
          next[name] = {
            ...cur,
            provider: cur.provider || 'mimo',
            voice_id: cur.voice_id || task.voice_map?.[name] || 'mimo_default',
          }
          changed = true
        }
      }
      return changed ? next : prev
    })
    if (speakers.length > 0 && !speakers.includes(selectedName)) setSelectedName(speakers[0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speakerKey])

  const setOne = (name: string, profile: DramaVoiceProfile) => {
    setProfiles((prev: Record<string, DramaVoiceProfile>) => ({ ...prev, [name]: profile }))
    setMsg('')
  }

  const handleSave = async () => {
    setSaveBusy(true); setMsg(''); setErr('')
    try {
      const clean: Record<string, DramaVoiceProfile> = {}
      for (const [name, p] of Object.entries(profiles)) {
        const entry: DramaVoiceProfile = {}
        if (p.provider) entry.provider = p.provider
        const vid = p.voice_id || ''
        if (vid !== '') entry.voice_id = vid
        if (typeof p.speed === 'number' && Number.isFinite(p.speed)) entry.speed = p.speed
        if (typeof p.pitch === 'number' && Number.isFinite(p.pitch)) entry.pitch = p.pitch
        if (p.emotion && p.emotion.trim() !== '') entry.emotion = p.emotion.trim()
        if (p.style_prompt && p.style_prompt.trim() !== '') entry.style_prompt = p.style_prompt.trim()
        if (Object.keys(entry).length > 0) clean[name] = entry
      }
      const r = await voiceAction(task.drama_id, { action: 'settings', voice_profiles: clean })
      if (!r.ok) {
        const m = r.error || t('声线保存失败')
        setErr(m); onError?.(m); return
      }
      setMsg(t('声线档案已保存'))
      onNotice?.(t('声线档案已保存'))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('声线保存失败'))
      setErr(m); onError?.(m)
    } finally {
      setSaveBusy(false)
    }
  }

  const selectedProfile = profiles[selectedName] || (selectedName ? { provider: 'mimo', voice_id: 'mimo_default' } : undefined)

  return createElement(
    'div',
    { style: { marginBottom: '8px' } },
    createElement(
      'div',
      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
      createElement('div', { style: subTitleStyle }, t('角色声线档案')),
      createElement(
        'div',
        { style: { display: 'inline-flex', gap: '6px' } },
        createElement(
          'button',
          {
            type: 'button',
            className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
            title: t('保存每个角色的引擎/音色/语速/情绪，随配音设置发送'),
            disabled: saveBusy,
            onClick: () => { void handleSave() },
          },
          saveBusy ? t('保存中…') : t('保存声线'),
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => setLibOpen(true),
          },
          t('音色库'),
        ),
      ),
    ),
    speakers.length === 0
      ? createElement('div', { style: hintStyle }, t('没有任何镜头带台词，无需配音。'))
      : createElement(
          'div',
          null,
          ...speakers.map((name) => createElement(VoiceProfileRow, {
            key: name,
            name,
            profile: profiles[name] || { provider: 'mimo', voice_id: 'mimo_default' },
            providers,
            customVoices,
            onChange: (p: DramaVoiceProfile) => setOne(name, p),
          })),
        ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,
    libOpen
      ? createElement(VoiceLibraryModal, {
          speakers,
          selectedName,
          profile: selectedProfile,
          customVoices,
          reloadVoices,
          onSelectSpeaker: setSelectedName,
          onApply: (p: DramaVoiceProfile) => {
            if (selectedName !== '') setOne(selectedName, p)
          },
          onClose: () => setLibOpen(false),
          onError,
        })
      : null,
  )
}

// ─── C2 · 配音引擎下拉 + 试听 ────────────────────────────────────────────────

function TtsPreviewBar(props: {
  providers: TtsProviderInfo[]
  customVoices: CustomVoice[]
  onError?: (msg: string) => void
}) {
  const { providers, customVoices, onError } = props
  const [providerId, setProviderId] = useState('')
  const [voiceId, setVoiceId] = useState('')
  const [audioUrl, setAudioUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const providerKey = providers.map(p => `${p.id}:${p.configured}`).join('|')
  useEffect(() => {
    if (providers.length === 0) return
    const current = providers.find(p => p.id === providerId)
    if (current && current.configured) return
    const first = providers.find(p => p.configured) || providers[0]
    setProviderId(first.id)
    setVoiceId(first.voices[0]?.id || defaultVoiceId(first.id))
    setAudioUrl('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerKey])

  const provider = providers.find(p => p.id === providerId)
  const options = voiceOptionsFor(providerId, providers, customVoices, voiceId)

  const handleProvider = (id: string) => {
    setProviderId(id); setAudioUrl(''); setError('')
    const p = providers.find(x => x.id === id)
    setVoiceId(p?.voices[0]?.id || defaultVoiceId(id))
  }

  const handlePreview = async () => {
    if (!providerId || !voiceId) { setError(t('请先选择配音引擎与音色')); return }
    setBusy(true); setError(''); setAudioUrl('')
    try {
      const r = await previewTts({ provider: providerId, voiceId, text: PREVIEW_TEXT })
      setAudioUrl(r.audioDataUrl)
    } catch (e) {
      const m = msgOf(e, t('试听失败'))
      setError(m); onError?.(m)
    } finally {
      setBusy(false)
    }
  }

  return createElement(
    'div',
    { style: { marginBottom: '8px' } },
    createElement('div', { style: subTitleStyle }, t('配音引擎与试听')),
    createElement(
      'div',
      { style: rowStyle },
      createElement('span', { style: labelStyle }, t('配音引擎')),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '230px' },
          value: providerId,
          onChange: (e: any) => handleProvider(String(e.target.value)),
        },
        ...providers.map((p) => {
          const suffix = p.configured
            ? ''
            : (p.keyEnv ? t(' · 未配置（需要 {0}）', [p.keyEnv]) : t(' · 未配置'))
          return createElement('option', { key: p.id, value: p.id, disabled: !p.configured }, p.name + suffix)
        }),
      ),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '170px' },
          value: voiceId,
          onChange: (e: any) => { setVoiceId(String(e.target.value)); setAudioUrl('') },
        },
        options.length === 0
          ? createElement('option', { value: voiceId }, voiceId || t('（无可用音色）'))
          : null,
        ...options.map((v) => createElement('option', { key: v.id, value: v.id }, v.name)),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
          disabled: busy || !providerId || !voiceId || (provider ? !provider.configured : false),
          title: t('用固定短句试听当前引擎与音色'),
          onClick: () => { void handlePreview() },
        },
        busy ? t('试听中…') : t('试听'),
      ),
    ),
    provider && !provider.configured
      ? createElement('div', { style: hintStyle }, t('当前引擎未配置：{0}，请在设置里填写 {1}。', [provider.name, provider.keyEnv || t('对应 Key')]))
      : null,
    audioUrl
      ? createElement('audio', { controls: true, src: audioUrl, style: { height: '32px', marginTop: '4px', maxWidth: '320px' } })
      : null,
    error ? createElement('div', { style: errStyle }, error) : null,
  )
}

// ─── C5 / C8 · 语言、字幕样式、节奏、翻译 ───────────────────────────────────

function VoiceParamsPanel(props: {
  task: DramaTask
  onRefresh?: () => Promise<void> | void
  onError?: (msg: string) => void
  onNotice?: (msg: string) => void
}) {
  const { task, onRefresh, onError, onNotice } = props
  const [lang, setLang] = useState(task.language || 'zh')
  const [style, setStyle] = useState(task.subtitle_style || 'default')
  const [rate, setRate] = useState(typeof task.speech_rate === 'number' ? task.speech_rate : 1)
  const [pauseMs, setPauseMs] = useState(typeof task.pause_ms === 'number' ? task.pause_ms : 250)
  const [tail, setTail] = useState(typeof task.reaction_tail === 'number' ? task.reaction_tail : 0)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [lines, setLines] = useState(null as TranslateLine[] | null)
  const [warnings, setWarnings] = useState([] as string[])

  useEffect(() => {
    setLang(task.language || 'zh')
    setStyle(task.subtitle_style || 'default')
    setRate(typeof task.speech_rate === 'number' ? task.speech_rate : 1)
    setPauseMs(typeof task.pause_ms === 'number' ? task.pause_ms : 250)
    setTail(typeof task.reaction_tail === 'number' ? task.reaction_tail : 0)
    setLines(null)
    setWarnings([])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.drama_id])

  const shots = task.shots || task.storyboard?.shots || []
  const dialogueShots = shots.filter(s => String(s.dialogue || '').trim() !== '')
  const stored = task.translations?.[lang]
  const storedLines: TranslateLine[] | null = stored
    ? dialogueShots.map(s => ({ index: s.shot_index, zh: String(s.dialogue || ''), translated: stored[String(s.shot_index)] || '' }))
    : null
  const shown = lines ?? storedLines

  const handleLanguage = async (next: string) => {
    setLang(next)
    setLines(null)
    setWarnings([])
    try {
      const r = await voiceAction(task.drama_id, { action: 'settings', language: next })
      if (!r.ok) {
        const m = r.error || t('语言保存失败')
        setErr(m); onError?.(m); return
      }
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('语言保存失败'))
      setErr(m); onError?.(m)
    }
  }

  const handleStyle = async (next: string) => {
    setStyle(next); setErr('')
    try {
      await setSubtitleStyle(task.drama_id, next)
      onNotice?.(t('字幕样式已切换为 {0}', [next]))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('字幕样式保存失败'))
      setErr(m); onError?.(m)
    }
  }

  const handleSaveRhythm = async () => {
    setBusy('rhythm'); setMsg(''); setErr('')
    try {
      const r = await voiceAction(task.drama_id, {
        action: 'settings',
        language: lang,
        speech_rate: rate,
        pause_ms: pauseMs,
        reaction_tail: tail,
      })
      if (!r.ok) {
        const m = r.error || t('配音节奏保存失败')
        setErr(m); onError?.(m); return
      }
      setMsg(t('配音节奏已保存'))
      onNotice?.(t('配音节奏已保存'))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('配音节奏保存失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  const handleTranslate = async () => {
    if (!lang.trim()) { setErr(t('请先选择目标语言')); return }
    setBusy('translate'); setErr(''); setMsg('')
    try {
      const r = await translateDramaLines(task.drama_id, lang)
      setLines(r.lines)
      setWarnings(r.warnings || [])
      onNotice?.(t('已翻译 {0} 镜台词（{1}）', [r.lines.length, lang]))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('翻译失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  return createElement(
    'div',
    { style: { marginBottom: '8px' } },
    createElement('div', { style: subTitleStyle }, t('语言、字幕与配音节奏')),
    createElement(
      'div',
      { style: rowStyle },
      createElement('span', { style: labelStyle }, t('语言')),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '140px' },
          value: lang,
          title: t('配音与翻译使用的语言；切换后随配音设置保存'),
          onChange: (e: any) => { void handleLanguage(String(e.target.value)) },
        },
        ...LANGUAGE_OPTIONS.map(o => createElement('option', { key: o.value, value: o.value }, o.label)),
        ...(LANGUAGE_OPTIONS.some(o => o.value === lang) ? [] : [createElement('option', { key: lang, value: lang }, lang)]),
      ),
      createElement('span', { style: labelStyle, marginLeft: '6px' }, t('字幕样式')),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '130px' },
          value: style,
          onChange: (e: any) => { void handleStyle(String(e.target.value)) },
        },
        ...SUBTITLE_STYLE_OPTIONS.map(o => createElement('option', { key: o.value, value: o.value }, t(o.label))),
      ),
    ),
    createElement(
      'div',
      { style: { ...rowStyle, marginTop: '6px' } },
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('语速'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0.5, max: 2, step: 0.05,
          style: { ...smallInput, width: '62px' }, value: String(rate),
          onChange: (e: any) => { const n = Number(e.target.value); setRate(Number.isFinite(n) ? n : 1) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('停顿(ms)'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 20000, step: 10,
          style: { ...smallInput, width: '74px' }, value: String(pauseMs),
          onChange: (e: any) => { const n = Number(e.target.value); setPauseMs(Number.isFinite(n) ? n : 250) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('句末留白(s)'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 10, step: 0.1,
          style: { ...smallInput, width: '62px' }, value: String(tail),
          onChange: (e: any) => { const n = Number(e.target.value); setTail(Number.isFinite(n) ? n : 0) },
        }),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'rhythm',
          onClick: () => { void handleSaveRhythm() },
        },
        busy === 'rhythm' ? t('保存中…') : t('保存配音设置'),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
          disabled: busy === 'translate' || dialogueShots.length === 0,
          title: dialogueShots.length === 0 ? t('没有任何镜头带台词，无法翻译') : t('把台词翻译成当前语言'),
          onClick: () => { void handleTranslate() },
        },
        busy === 'translate' ? t('翻译中…') : t('翻译台词'),
      ),
    ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,
    warnings.length > 0 ? createElement('div', { style: { ...hintStyle, color: '#f39c12', marginTop: '4px' } }, warnings.join('；')) : null,
    shown && shown.length > 0
      ? createElement(
          'div',
          { style: { marginTop: '6px', maxHeight: '180px', overflowY: 'auto' as const, border: '1px solid var(--ag-line, rgba(32,74,150,0.15))', borderRadius: '8px', padding: '6px' } },
          ...shown.map((line) => createElement(
            'div',
            { key: line.index, style: { fontSize: '12px', padding: '2px 0', color: 'var(--ag-text-2, #2a3c5e)' } },
            createElement('span', { style: { fontWeight: 600 } }, `#${line.index} `),
            createElement('span', null, line.zh || '—'),
            createElement('span', { style: { margin: '0 4px', color: 'var(--ag-text-3, #6e80a3)' } }, '→'),
            createElement('span', null, line.translated || t('（未返回译文）')),
          )),
        )
      : null,
  )
}

// ─── C1 / C9 · BGM、混音、曲库与生成 ────────────────────────────────────────

function BgmPanel(props: {
  task: DramaTask
  onRefresh?: () => Promise<void> | void
  onError?: (msg: string) => void
  onNotice?: (msg: string) => void
}) {
  const { task, onRefresh, onError, onNotice } = props
  const [volume, setVolume] = useState(typeof task.bgm_volume === 'number' ? task.bgm_volume : 0.4)
  const [loop, setLoop] = useState(task.bgm_loop !== false)
  const [fadeIn, setFadeIn] = useState(typeof task.bgm_fade_in === 'number' ? task.bgm_fade_in : 0.5)
  const [fadeOut, setFadeOut] = useState(typeof task.bgm_fade_out === 'number' ? task.bgm_fade_out : 1.5)
  const [ducking, setDucking] = useState(typeof task.bgm_ducking === 'number' ? task.bgm_ducking : 0.4)
  const [loudness, setLoudness] = useState(typeof task.loudness_target === 'number' ? task.loudness_target : -14)
  const [tracks, setTracks] = useState([] as MusicTrack[])
  const [trackRel, setTrackRel] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [genOpen, setGenOpen] = useState(false)
  const [genPrompt, setGenPrompt] = useState('')
  const [genInstrumental, setGenInstrumental] = useState(true)
  const [genLyrics, setGenLyrics] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [genStatus, setGenStatus] = useState('')
  const [genError, setGenError] = useState('')
  const [genMsg, setGenMsg] = useState('')

  const alive = useRef(true)
  const pollSeq = useRef(0)
  const pollTimer = useRef(null as ReturnType<typeof setTimeout> | null)
  const stopPoll = useCallback(() => {
    pollSeq.current += 1
    if (pollTimer.current !== null) {
      clearTimeout(pollTimer.current)
      pollTimer.current = null
    }
  }, [])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; stopPoll() }
  }, [stopPoll])

  useEffect(() => {
    setVolume(typeof task.bgm_volume === 'number' ? task.bgm_volume : 0.4)
    setLoop(task.bgm_loop !== false)
    setFadeIn(typeof task.bgm_fade_in === 'number' ? task.bgm_fade_in : 0.5)
    setFadeOut(typeof task.bgm_fade_out === 'number' ? task.bgm_fade_out : 1.5)
    setDucking(typeof task.bgm_ducking === 'number' ? task.bgm_ducking : 0.4)
    setLoudness(typeof task.loudness_target === 'number' ? task.loudness_target : -14)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.drama_id])

  const loadTracks = useCallback(async () => {
    const list = await listMusicTracks()
    setTracks(list)
    setTrackRel((prev: string) => (prev !== '' && list.some(x => x.rel === prev) ? prev : (list[0]?.rel || '')))
  }, [])

  useEffect(() => { void loadTracks() }, [loadTracks])

  const handleUploadBgm = async (file: File | undefined) => {
    if (!file) return
    setBusy('bgm'); setErr(''); setMsg('')
    try {
      const dataUrl = await readFileAsDataUrl(file)
      const r = await importDramaBgm(task.drama_id, { dataUrl, filename: file.name })
      setMsg(t('BGM 已更新：{0}', [r.bgm_file]))
      onNotice?.(t('BGM 已更新：{0}', [r.bgm_file]))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('BGM 上传失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  const handleUseLibrary = async () => {
    if (!trackRel) { setErr(t('请先从曲库选择一首 BGM')); return }
    setBusy('lib'); setErr(''); setMsg('')
    try {
      const r = await importDramaBgm(task.drama_id, { rel: trackRel })
      setMsg(t('已从曲库设为 BGM：{0}', [r.bgm_file]))
      onNotice?.(t('已从曲库设为 BGM：{0}', [r.bgm_file]))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('使用曲库 BGM 失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  const handleUploadLibrary = async (file: File | undefined) => {
    if (!file) return
    setBusy('upl'); setErr(''); setMsg('')
    try {
      const dataUrl = await readFileAsDataUrl(file)
      const r = await uploadMusicTrack(dataUrl, file.name)
      if (r.error) { setErr(r.error); onError?.(r.error); return }
      await loadTracks()
      if (r.track?.rel) setTrackRel(r.track.rel)
      setMsg(t('已上传到曲库：{0}', [r.track?.name || file.name]))
    } catch (e) {
      const m = msgOf(e, t('上传曲库失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  const handleSaveMix = async () => {
    setBusy('mix'); setMsg(''); setErr('')
    try {
      const r = await voiceAction(task.drama_id, {
        action: 'settings',
        bgm_volume: volume,
        bgm_loop: loop,
        bgm_fade_in: fadeIn,
        bgm_fade_out: fadeOut,
        bgm_ducking: ducking,
        loudness_target: loudness,
      })
      if (!r.ok) {
        const m = r.error || t('混音设置保存失败')
        setErr(m); onError?.(m); return
      }
      setMsg(t('混音设置已保存'))
      onNotice?.(t('混音设置已保存'))
      if (onRefresh) await onRefresh()
    } catch (e) {
      const m = msgOf(e, t('混音设置保存失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy('')
    }
  }

  const handleGenerate = async () => {
    if (!genPrompt.trim()) { setGenError(t('请填写音乐描述')); return }
    setGenBusy(true); setGenError(''); setGenMsg(''); setGenStatus(t('正在提交…'))
    try {
      const started = await startMusicGeneration({
        prompt: genPrompt.trim(),
        instrumental: genInstrumental,
        ...(genInstrumental ? {} : { lyrics: genLyrics }),
      })
      if (started.error) { setGenBusy(false); setGenError(started.error); return }
      const id = started.id
      if (!id) { setGenBusy(false); setGenError(t('音乐生成没有返回任务 id')); return }
      stopPoll()
      const seq = pollSeq.current
      const poll = async (): Promise<void> => {
        if (!alive.current || seq !== pollSeq.current) return
        const s = await getMusicGeneration(id)
        if (!alive.current || seq !== pollSeq.current) return
        if (s.status === 'completed') {
          setGenBusy(false)
          setGenMsg(t('音乐已生成：{0}', [s.track?.name || id]))
          setGenStatus('')
          await loadTracks()
          if (s.track?.rel) setTrackRel(s.track.rel)
          return
        }
        if (!s.ok || s.status === 'failed') {
          setGenBusy(false)
          setGenStatus('')
          setGenError(s.error || s.message || t('音乐生成失败'))
          return
        }
        setGenStatus(s.message || t('生成中…'))
        pollTimer.current = setTimeout(() => {
          pollTimer.current = null
          void poll()
        }, 3000)
      }
      void poll()
    } catch (e) {
      setGenBusy(false)
      setGenStatus('')
      setGenError(msgOf(e, t('音乐生成提交失败')))
    }
  }

  const closeGen = () => {
    stopPoll()
    setGenBusy(false)
    setGenOpen(false)
  }

  return createElement(
    'div',
    { style: { marginBottom: '8px' } },
    createElement('div', { style: subTitleStyle }, t('BGM 与混音')),
    createElement(
      'div',
      { style: { ...rowStyle, marginBottom: '4px' } },
      createElement(
        'span',
        { style: labelStyle },
        t('当前 BGM：{0}', [task.bgm_file || t('未设置')]),
      ),
      task.bgm_file
        ? createElement('audio', { controls: true, src: mediaUrl(task.drama_id, task.bgm_file), style: { height: '28px', maxWidth: '220px' } })
        : null,
    ),
    createElement(
      'div',
      { style: rowStyle },
      createElement(
        'label',
        { className: 'agnes-btn agnes-btn-sm agnes-btn-ghost' },
        busy === 'bgm' ? t('上传中…') : t('上传 BGM'),
        createElement('input', {
          type: 'file', accept: 'audio/*', style: { display: 'none' },
          onChange: (e: any) => {
            const file = e.target?.files?.[0] as File | undefined
            void handleUploadBgm(file)
          },
        }),
      ),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '210px' },
          value: trackRel,
          title: t('曲库'),
          onChange: (e: any) => setTrackRel(String(e.target.value)),
        },
        tracks.length === 0
          ? createElement('option', { value: '' }, t('曲库为空'))
          : null,
        ...tracks.map(tr => createElement(
          'option',
          { key: tr.rel, value: tr.rel },
          `${tr.name}${typeof tr.durationMs === 'number' && tr.durationMs > 0 ? ` · ${Math.round(tr.durationMs / 1000)}s` : ''}`,
        )),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'lib' || !trackRel,
          onClick: () => { void handleUseLibrary() },
        },
        busy === 'lib' ? t('导入中…') : t('使用曲库 BGM'),
      ),
      createElement(
        'label',
        { className: 'agnes-btn agnes-btn-sm agnes-btn-ghost' },
        busy === 'upl' ? t('上传中…') : t('上传到曲库'),
        createElement('input', {
          type: 'file', accept: 'audio/*', style: { display: 'none' },
          onChange: (e: any) => {
            const file = e.target?.files?.[0] as File | undefined
            void handleUploadLibrary(file)
          },
        }),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          onClick: () => { setGenOpen(true); setGenError(''); setGenMsg('') },
        },
        t('生成音乐'),
      ),
    ),
    createElement(
      'div',
      { style: { ...rowStyle, marginTop: '6px' } },
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('BGM 音量'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 1, step: 0.05,
          style: { ...smallInput, width: '62px' }, value: String(volume),
          onChange: (e: any) => { const n = Number(e.target.value); setVolume(Number.isFinite(n) ? n : 0.4) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        createElement('input', {
          type: 'checkbox', checked: loop,
          onChange: (e: any) => setLoop(Boolean(e.target.checked)),
        }),
        t('循环'),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('淡入(s)'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 60, step: 0.1,
          style: { ...smallInput, width: '58px' }, value: String(fadeIn),
          onChange: (e: any) => { const n = Number(e.target.value); setFadeIn(Number.isFinite(n) ? n : 0.5) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
        t('淡出(s)'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 60, step: 0.1,
          style: { ...smallInput, width: '58px' }, value: String(fadeOut),
          onChange: (e: any) => { const n = Number(e.target.value); setFadeOut(Number.isFinite(n) ? n : 1.5) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' }, title: t('有人声时压低 BGM 的幅度（0~1）') },
        t('避让'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: 0, max: 1, step: 0.05,
          style: { ...smallInput, width: '58px' }, value: String(ducking),
          onChange: (e: any) => { const n = Number(e.target.value); setDucking(Number.isFinite(n) ? n : 0.4) },
        }),
      ),
      createElement(
        'label',
        { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' }, title: t('两遍响度目标（LUFS）；0 表示不归一') },
        t('响度目标(LUFS)'),
        createElement('input', {
          className: 'agnes-input', type: 'number', min: -60, max: 0, step: 1,
          style: { ...smallInput, width: '66px' }, value: String(loudness),
          onChange: (e: any) => { const n = Number(e.target.value); setLoudness(Number.isFinite(n) ? n : -14) },
        }),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'mix',
          onClick: () => { void handleSaveMix() },
        },
        busy === 'mix' ? t('保存中…') : t('保存混音设置'),
      ),
    ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,

    genOpen
      ? createElement(
          'div',
          { style: overlayStyle, onClick: closeGen },
          createElement(
            'div',
            { style: modalStyle, onClick: (e: any) => e.stopPropagation() },
            createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              createElement('div', { style: { fontSize: '14px', fontWeight: 600 } }, t('生成音乐（Mureka）')),
              createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', onClick: closeGen }, '✕'),
            ),
            createElement('div', { style: { ...hintStyle, marginTop: '4px' } },
              t('需要配置 MUREKA_API_KEY；生成完成后自动进入曲库。仅作背景音乐素材，不保证版权归属。'),
            ),
            createElement('textarea', {
              className: 'agnes-textarea',
              rows: 3,
              style: { width: '100%', marginTop: '6px', fontSize: '12px' },
              value: genPrompt,
              placeholder: t('描述想要的音乐，例如：悬疑、紧张、钢琴与弦乐，适合短剧追逐场景'),
              onChange: (e: any) => setGenPrompt(String(e.target.value)),
            }),
            createElement(
              'label',
              { style: { ...rowStyle, marginTop: '6px', fontSize: '12px' } },
              createElement('input', {
                type: 'checkbox', checked: genInstrumental,
                onChange: (e: any) => setGenInstrumental(Boolean(e.target.checked)),
              }),
              t('纯音乐（instrumental）'),
            ),
            genInstrumental
              ? null
              : createElement('textarea', {
                  className: 'agnes-textarea',
                  rows: 3,
                  style: { width: '100%', marginTop: '6px', fontSize: '12px' },
                  value: genLyrics,
                  placeholder: t('歌词（可选）'),
                  onChange: (e: any) => setGenLyrics(String(e.target.value)),
                }),
            createElement(
              'div',
              { style: { ...rowStyle, marginTop: '8px' } },
              createElement(
                'button',
                {
                  type: 'button',
                  className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
                  disabled: genBusy || !genPrompt.trim(),
                  onClick: () => { void handleGenerate() },
                },
                genBusy ? t('生成中…') : t('开始生成'),
              ),
              genBusy ? createElement('span', { style: hintStyle }, genStatus || t('生成中…')) : null,
            ),
            genMsg ? createElement('div', { style: okStyle }, genMsg) : null,
            genError ? createElement('div', { style: errStyle }, genError) : null,
          ),
        )
      : null,
  )
}

// ─── C4 · 配音先行 ───────────────────────────────────────────────────────────

function VoiceFirstPanel(props: { task: DramaTask; onError?: (msg: string) => void }) {
  const { task, onError } = props
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null as { shots: VoiceFirstShotResult[]; totalMs: number } | null)
  const [err, setErr] = useState('')

  useEffect(() => {
    setResult(null)
    setErr('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.drama_id])

  const handleRun = async () => {
    setBusy(true); setErr('')
    try {
      const r = await runVoiceFirst(task.drama_id)
      setResult(r)
    } catch (e) {
      const m = msgOf(e, t('配音先行失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy(false)
    }
  }

  const shots = result?.shots || []
  return createElement(
    'div',
    { style: { marginBottom: '8px' } },
    createElement(
      'div',
      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
      createElement('div', { style: subTitleStyle }, t('配音先行')),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy,
          title: t('先合成台词量时长，与画面时长对比；只给建议，不改镜头时长'),
          onClick: () => { void handleRun() },
        },
        busy ? t('计算中…') : t('配音先行'),
      ),
    ),
    createElement(
      'div',
      { style: hintStyle },
      t('先估算每镜配音时长与画面时长的差：超出时标红并给出建议时长。命中缓存不重复扣费。'),
    ),
    err ? createElement('div', { style: errStyle }, err) : null,
    result
      ? createElement(
          'div',
          { style: { marginTop: '6px' } },
          createElement(
            'div',
            { style: { ...hintStyle, marginBottom: '4px' } },
            t('总配音 {0}s · {1} 个带台词镜头', [ (result.totalMs / 1000).toFixed(1), shots.length ]),
          ),
          ...shots.map((s) => {
            const dur = (s.durationMs / 1000).toFixed(2)
            const over = s.overSec > 0
            return createElement(
              'div',
              { key: s.index, style: { ...rowStyle, fontSize: '12px', padding: '3px 0', borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' } },
              createElement('span', { style: { fontWeight: 600, minWidth: '58px' } }, t('镜头 {0}', [s.index])),
              createElement('span', null, t('配音 {0}s', [dur])),
              createElement('span', { style: { color: 'var(--ag-text-3, #6e80a3)' } }, ' / '),
              createElement('span', null, t('画面 {0}s', [String(s.videoSec)])),
              over
                ? createElement('span', { style: { color: '#ff6b6b', fontWeight: 600 } }, t('超出 {0}s · 建议 {1}s', [s.overSec.toFixed(2), String(s.suggestedSec)]))
                : createElement('span', { style: { color: '#2ecc71' } }, t('时长合适')),
              s.cached ? createElement('span', { style: hintStyle }, t('（缓存）')) : null,
            )
          }),
        )
      : null,
  )
}

// ─── 顶部总装 ────────────────────────────────────────────────────────────────

export function VoiceStudioSection(props: {
  task: DramaTask
  voiceBusy?: boolean
  onVoiceAll?: () => void
  onRefresh?: () => Promise<void> | void
  onError?: (msg: string) => void
  onNotice?: (msg: string) => void
}) {
  const { task, voiceBusy, onVoiceAll, onRefresh, onError, onNotice } = props
  const [providers, setProviders] = useState([] as TtsProviderInfo[])
  const [customVoices, setCustomVoices] = useState([] as CustomVoice[])

  const reloadVoices = useCallback(async () => {
    try {
      const r = await fetchTtsProviders()
      setProviders(r.providers)
      setCustomVoices(r.customVoices)
    } catch (e) {
      const m = msgOf(e, t('读取配音引擎失败'))
      onError?.(m)
    }
  }, [onError])

  useEffect(() => { void reloadVoices() }, [reloadVoices])

  const shots = task.shots || task.storyboard?.shots || []
  const speakers = collectSpeakers(shots, task.voice_profiles)
  const dialogueCount = shots.filter(s => String(s.dialogue || '').trim() !== '').length
  const done = shots.filter(s => s.audio_file).length
  const list = effectiveProviders(providers)

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement(
      'div',
      { className: 'agnes-section-title' },
      t('配音'),
      createElement(
        'span',
        { className: 'agdr-hint', style: { marginLeft: '8px', fontWeight: 400 } },
        t('已配 {0}/{1} 镜', [done, dialogueCount]),
      ),
    ),
    createElement(VoiceProfileEditor, {
      task,
      speakers,
      providers: list,
      customVoices,
      reloadVoices,
      onRefresh,
      onError,
      onNotice,
    }),
    createElement(TtsPreviewBar, { providers: list, customVoices, onError }),
    createElement(VoiceParamsPanel, { task, onRefresh, onError, onNotice }),
    createElement(BgmPanel, { task, onRefresh, onError, onNotice }),
    createElement(VoiceFirstPanel, { task, onError }),
    createElement(
      'div',
      { className: 'agdr-actions' },
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
          disabled: voiceBusy || speakers.length === 0,
          title: t('逐镜合成台词配音（按声线档案与引擎配置）'),
          onClick: onVoiceAll,
        },
        voiceBusy ? t('配音中…') : t('全片配音'),
      ),
    ),
    createElement(
      'div',
      { className: 'agdp-bind-hint' },
      t('配音按角色声线档案选择引擎与音色；没配置对应 Key 时会直接报错，不会静默出一条空音轨。字幕按实际配音时长对齐。'),
    ),
  )
}

// ─── C6 · 逐镜说话人 / 对白滤镜 / 音效（A8）─────────────────────────────────

export function ShotAudioPanel(props: {
  dramaId: string
  shot: DramaShot
  onRefresh?: () => Promise<void> | void
  onError?: (msg: string) => void
}) {
  const { dramaId, shot, onRefresh, onError } = props
  const [speaker, setSpeaker] = useState(shot.dialogue_speaker || '')
  const [audioFx, setAudioFx] = useState(shot.audio_fx || '')
  const [sfx, setSfx] = useState((shot.sfx || []) as DramaSfxItem[])
  const [newType, setNewType] = useState('whoosh')
  const [newAt, setNewAt] = useState<'start' | 'end'>('start')
  const [newGain, setNewGain] = useState('1')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const sig = `${dramaId}|${shot.shot_index}|${shot.dialogue_speaker || ''}|${shot.audio_fx || ''}|${JSON.stringify(shot.sfx || [])}`
  useEffect(() => {
    setSpeaker(shot.dialogue_speaker || '')
    setAudioFx(shot.audio_fx || '')
    setSfx((shot.sfx || []).slice())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  const apply = async (payload: Record<string, unknown>, tag: string): Promise<boolean> => {
    setBusy(tag); setErr(''); setMsg('')
    try {
      const r = await updateShotSettings(dramaId, { shot_index: shot.shot_index, ...payload } as any)
      if (!r.ok) {
        const m = r.error || t('保存失败')
        setErr(m); onError?.(m); return false
      }
      setMsg(t('已保存'))
      if (onRefresh) await onRefresh()
      return true
    } catch (e) {
      const m = msgOf(e, t('保存失败'))
      setErr(m); onError?.(m)
      return false
    } finally {
      setBusy('')
    }
  }

  const handleFx = (value: string) => {
    const prev = audioFx
    setAudioFx(value)
    void apply({ audio_fx: value === '' ? null : value }, 'fx').then((ok: boolean) => {
      if (!ok) setAudioFx(prev)
    })
  }

  const handleAddSfx = () => {
    if (sfx.length >= 8) { setErr(t('每镜最多 8 个音效')); return }
    const g = newGain.trim() === '' ? 1 : Number(newGain)
    if (!Number.isFinite(g) || g < 0 || g > 4) { setErr(t('增益需在 0~4 之间')); return }
    const prev = sfx
    const next: DramaSfxItem[] = [...sfx, { type: newType, at: newAt, gain: g }]
    setSfx(next)
    void apply({ sfx: next }, 'sfx').then((ok: boolean) => { if (!ok) setSfx(prev) })
  }

  const handleRemoveSfx = (index: number) => {
    const prev = sfx
    const next = sfx.filter((_, i) => i !== index)
    setSfx(next)
    void apply({ sfx: next }, 'sfx').then((ok: boolean) => { if (!ok) setSfx(prev) })
  }

  return createElement(
    'div',
    { style: { marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' } },
    createElement(
      'div',
      { style: rowStyle },
      createElement('span', { style: labelStyle }, t('说话人')),
      createElement('input', {
        className: 'agnes-input',
        style: { ...smallInput, width: '130px' },
        value: speaker,
        placeholder: t('如：女主 / 旁白'),
        title: t('本镜台词由哪个角色说；留空时回落到分镜角色表'),
        onChange: (e: any) => setSpeaker(String(e.target.value)),
      }),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'speaker',
          onClick: () => { void apply({ dialogue_speaker: speaker.trim() }, 'speaker') },
        },
        busy === 'speaker' ? t('保存中…') : t('保存说话人'),
      ),
      createElement('span', { style: { ...labelStyle, marginLeft: '6px' } }, t('对白滤镜')),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '120px' },
          value: audioFx,
          disabled: busy === 'fx',
          onChange: (e: any) => handleFx(String(e.target.value)),
        },
        createElement('option', { value: '' }, t('无')),
        ...Object.entries(AUDIO_FX_LABELS).map(([id, label]) =>
          createElement('option', { key: id, value: id }, t(label)),
        ),
      ),
    ),
    createElement(
      'div',
      { style: { ...rowStyle, marginTop: '4px' } },
      createElement('span', { style: labelStyle }, t('音效')),
      sfx.length === 0 ? createElement('span', { style: hintStyle }, t('暂无音效')) : null,
      ...sfx.map((item, i) => createElement(
        'span',
        {
          key: `${item.type}-${i}`,
          style: {
            display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11px',
            padding: '1px 6px', borderRadius: '999px',
            background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
            color: 'var(--ag-text-2, #2a3c5e)',
          },
        },
        `${t(SFX_TYPE_LABELS[item.type] || item.type)} · ${item.at === 'start' ? t('开头') : item.at === 'end' ? t('结尾') : `${item.at}s`}${item.gain !== undefined ? ` · ${t('增益')} ${item.gain}` : ''}`,
        createElement(
          'button',
          {
            type: 'button',
            style: { border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: '#ff6b6b', fontSize: '11px' },
            title: t('移除这个音效'),
            disabled: busy === 'sfx',
            onClick: () => handleRemoveSfx(i),
          },
          '✕',
        ),
      )),
    ),
    createElement(
      'div',
      { style: { ...rowStyle, marginTop: '4px' } },
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '100px' },
          value: newType,
          onChange: (e: any) => setNewType(String(e.target.value)),
        },
        ...Object.entries(SFX_TYPE_LABELS).map(([id, label]) =>
          createElement('option', { key: id, value: id }, t(label)),
        ),
      ),
      createElement(
        'select',
        {
          className: 'agnes-select',
          style: { ...smallSelect, maxWidth: '90px' },
          value: newAt,
          onChange: (e: any) => setNewAt(String(e.target.value) === 'end' ? 'end' : 'start'),
        },
        createElement('option', { value: 'start' }, t('开头')),
        createElement('option', { value: 'end' }, t('结尾')),
      ),
      createElement('input', {
        className: 'agnes-input',
        type: 'number', min: 0, max: 4, step: 0.1,
        style: { ...smallInput, width: '58px' },
        value: newGain,
        title: t('增益（0~4，1 为原始音量）'),
        placeholder: t('增益'),
        onChange: (e: any) => setNewGain(String(e.target.value)),
      }),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
          disabled: busy === 'sfx',
          onClick: handleAddSfx,
        },
        busy === 'sfx' ? t('保存中…') : t('添加音效'),
      ),
    ),
    msg ? createElement('div', { style: { ...hintStyle, color: '#2ecc71', marginTop: '2px' } }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,
  )
}
