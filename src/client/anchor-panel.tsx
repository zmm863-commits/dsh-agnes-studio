/**
 * 数字人口播面板 —— 文稿 → 分段 → 配音 → 画面 → 字幕 → 成片
 *
 * 三种画面模式：静态形象图 / 视频素材 / AI 生成画面。
 * 依赖（ffmpeg、中文字体、TTS Key）缺失时给出明确指引，而不是静默失败。
 */

import { useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'

import { injectStyles } from './styles.ts'
import {
  startAnchor, getAnchorTask, pollAnchorStatus, stopAnchor, resumeAnchor,
  fetchFfmpegStatus, fileToDataUrl, ANCHOR_VOICES,
  type VisualMode, type AnchorStatusPayload, type AnchorSegment,
} from './anchor.ts'
import { iconSvg } from './icons.ts'
import { downloadViaFileActions } from './file-actions'
import { t } from './i18n.ts'
import { type TtsProviderInfo, type CustomVoice, fetchTtsProviders, previewTts } from './drama.ts'

// 图标用 SVG（icons.ts），不用 emoji：无 emoji 字体的系统上会显示成方框
const MODES: Array<{ id: VisualMode; icon: string; name: string; desc: string }> = [
  { id: 'static', icon: 'image', name: '静态形象图', desc: '一张形象图循环展示（最快最稳）' },
  { id: 'clip', icon: 'video', name: '视频素材', desc: '上传视频按旁白长度循环/截取' },
  { id: 'ai', icon: 'expert', name: 'AI 生成画面', desc: '用 AI 生成背景片再铺满（约 2-4 分钟）' },
]

const SAMPLE = '大家好，欢迎使用泡泡猫的影视工具。这里是数字人口播功能，只要输入文稿，系统就会自动完成分段、配音、画面和字幕。'

/** 试听固定短句（≤30 字，宿主校验上限）。 */
const PREVIEW_TEXT = '你好，这是配音引擎试听。'

/** /audio/providers 读取失败时的兜底引擎清单（不阻塞口播面板）。 */
const FALLBACK_PROVIDERS: TtsProviderInfo[] = [
  { id: 'mimo', name: 'MiMo', configured: true, keyEnv: 'MIMO_API_KEY', voices: ANCHOR_VOICES.map(v => ({ id: v.id, name: v.name, lang: 'zh-CN' })) },
  { id: 'minimax', name: 'MiniMax Speech', configured: true, keyEnv: 'MINIMAX_API_KEY', voices: [] },
  { id: 'edge', name: 'Edge TTS', configured: true, keyEnv: '', voices: [] },
]

function defaultAnchorVoice(provider: string): string {
  if (provider === 'edge') return 'zh-CN-XiaoxiaoNeural'
  if (provider === 'minimax') return 'male-qn-qingse'
  return ANCHOR_VOICES[0]?.id ?? 'mimo_default'
}

export function AnchorPanel() {
  injectStyles()
  const [text, setText] = useState('')
  const [mode, setMode] = useState<VisualMode>('static')
  const [provider, setProvider] = useState('mimo')
  const [voice, setVoice] = useState(ANCHOR_VOICES[0]?.id ?? 'mimo_default')
  const [minSeg, setMinSeg] = useState(4)
  const [subtitles, setSubtitles] = useState(true)
  const [aiPrompt, setAiPrompt] = useState('')
  const [perSegment, setPerSegment] = useState(false)
  const [imageData, setImageData] = useState('')
  const [clipData, setClipData] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState<AnchorStatusPayload | null>(null)
  const [segments, setSegments] = useState<AnchorSegment[]>([])
  const [ff, setFf] = useState<{ available: boolean; font: string; hint: string } | null>(null)
  const cancelRef = useRef<(() => void) | null>(null)

  // 1.4.0 · C3 声线档案 / C2 试听
  const [providers, setProviders] = useState<TtsProviderInfo[]>([])
  const [customVoices, setCustomVoices] = useState<CustomVoice[]>([])
  const [selectedVoiceId, setSelectedVoiceId] = useState('')
  const [previewAudio, setPreviewAudio] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewErr, setPreviewErr] = useState('')
  // 1.4.0 · C7 对口型
  const [lipsync, setLipsync] = useState(false)
  const [lipsyncProvider, setLipsyncProvider] = useState<'wan' | 'sync'>('wan')
  const [lipsyncImageUrl, setLipsyncImageUrl] = useState('')
  const [lipsyncVideoUrl, setLipsyncVideoUrl] = useState('')
  const [taskError, setTaskError] = useState('')

  useEffect(() => {
    fetchFfmpegStatus().then(setFf).catch(() => setFf(null))
    let alive = true
    fetchTtsProviders()
      .then((r) => {
        if (!alive) return
        setProviders(r.providers)
        setCustomVoices(r.customVoices)
        const first = r.providers.find(p => p.configured) || r.providers[0]
        if (first && (first.voices[0]?.id || defaultAnchorVoice(first.id))) {
          setProvider(first.id)
          setVoice(first.voices[0]?.id || defaultAnchorVoice(first.id))
        }
      })
      .catch(() => { /* 引擎清单拿不到时继续用兜底清单 */ })
    return () => { alive = false; cancelRef.current?.() }
  }, [])

  const pickFile = useCallback(async (file: File | undefined, kind: 'image' | 'clip') => {
    if (!file) return
    try {
      const url = await fileToDataUrl(file)
      if (kind === 'image') setImageData(url)
      else setClipData(url)
      setError('')
    } catch (e: any) {
      setError(e?.message || t('读取文件失败'))
    }
  }, [])

  const handleStart = useCallback(async () => {
    if (!text.trim()) { setError(t('请先输入口播文稿')); return }
    if (mode === 'static' && !imageData) { setError(t('静态形象图模式需要先选择一张图片')); return }
    if (mode === 'clip' && !clipData) { setError(t('视频素材模式需要先选择一个视频')); return }
    setBusy(true); setError(''); setStatus(null); setSegments([]); setTaskError('')
    try {
      const payload: any = {
        text: text.trim(), mode, voice, provider, min_seg_sec: minSeg, subtitles,
      }
      const picked = customVoices.find(v => v.id === selectedVoiceId)
      if (picked) {
        const profile: Record<string, unknown> = { provider: picked.provider, voice_id: picked.voiceId }
        if (typeof picked.speed === 'number') profile.speed = picked.speed
        if (typeof picked.pitch === 'number') profile.pitch = picked.pitch
        if (picked.emotion) profile.emotion = picked.emotion
        if (picked.stylePrompt) profile.style_prompt = picked.stylePrompt
        if (picked.language) profile.language = picked.language
        payload.voice_profile = profile
        payload.provider = picked.provider
        payload.voice = picked.voiceId
      }
      if (mode === 'static') payload.image = { kind: 'data', value: imageData }
      if (mode === 'clip') payload.clip = { kind: 'data', value: clipData }
      if (mode === 'ai') {
        payload.ai_prompt = aiPrompt.trim() || undefined
        payload.ai_per_segment = perSegment
      }
      if (lipsync) {
        payload.lipsync = true
        payload.lipsync_provider = lipsyncProvider
        if (lipsyncImageUrl.trim() !== '') payload.lipsync_image_url = lipsyncImageUrl.trim()
        if (lipsyncVideoUrl.trim() !== '') payload.lipsync_video_url = lipsyncVideoUrl.trim()
      }

      const r = await startAnchor(payload)
      cancelRef.current?.()
      cancelRef.current = pollAnchorStatus(r.anchor_id, (s) => {
        setStatus(s)
        if (s.error) setTaskError(String(s.error))
        if (s.status === 'completed' || s.status === 'failed' || s.status === 'stopped') {
          setBusy(false)
          getAnchorTask(r.anchor_id)
            .then((task) => {
              setSegments(task.segments || [])
              const te = (task as any).error
              if (typeof te === 'string' && te !== '') setTaskError(te)
            })
            .catch(() => { /* 详情拿不到时仍显示状态里的 error */ })
        }
      })
    } catch (e: any) {
      setError(e?.message || t('提交失败'))
      setBusy(false)
    }
  }, [text, mode, provider, voice, minSeg, subtitles, imageData, clipData, aiPrompt, perSegment, lipsync, lipsyncProvider, lipsyncImageUrl, lipsyncVideoUrl, customVoices, selectedVoiceId])

  const handleStop = useCallback(async () => {
    if (status?.anchor_id) await stopAnchor(status.anchor_id).catch(() => {})
    // 必须把轮询一并停掉：原先只 setBusy(false)，pollAnchorStatus 仍会每 3 秒
    // 去问一次服务器，既白跑请求，也可能在停止后把状态又改回去。
    cancelRef.current?.()
    cancelRef.current = null
    setBusy(false)
  }, [status])

  const handleResume = useCallback(async () => {
    if (!status?.anchor_id) return
    setBusy(true)
    await resumeAnchor(status.anchor_id).catch(() => {})
    cancelRef.current?.()
    cancelRef.current = pollAnchorStatus(status.anchor_id, (s) => {
      setStatus(s)
      if (s.status === 'completed' || s.status === 'failed') setBusy(false)
    })
  }, [status])

  const rowStyle = { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' as const }
  const labelStyle = { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)', minWidth: '64px' }
  const inputStyle = {
    flex: 1, minWidth: '160px', padding: '7px 10px', borderRadius: '8px',
    border: '1px solid var(--ag-line-2, rgba(32,96,190,0.32))',
    background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
    color: 'var(--ag-text, #0c1a33)', fontSize: '13px',
  }

  const effectiveProviders = providers.length > 0 ? providers : FALLBACK_PROVIDERS
  const currentProvider = effectiveProviders.find(p => p.id === provider)
  const voiceList: Array<{ id: string; name: string }> = []
  for (const v of currentProvider?.voices || []) voiceList.push({ id: v.id, name: v.name })
  for (const v of customVoices) {
    if ((v.provider || 'mimo') !== provider) continue
    if (voiceList.some(x => x.id === v.voiceId)) continue
    voiceList.push({ id: v.voiceId, name: `★ ${v.name}` })
  }
  if (!voiceList.some(v => v.id === voice)) voiceList.push({ id: voice, name: voice })

  const handlePreview = async () => {
    if (!voice) { setPreviewErr(t('请先选择音色')); return }
    setPreviewBusy(true); setPreviewErr(''); setPreviewAudio('')
    try {
      const picked = customVoices.find(v => v.id === selectedVoiceId)
      const payload: Parameters<typeof previewTts>[0] = { provider, voiceId: voice, text: PREVIEW_TEXT }
      if (picked && typeof picked.speed === 'number') payload.speed = picked.speed
      if (picked && typeof picked.pitch === 'number') payload.pitch = picked.pitch
      if (picked?.emotion) payload.emotion = picked.emotion
      const r = await previewTts(payload)
      setPreviewAudio(r.audioDataUrl)
    } catch (e: any) {
      setPreviewErr(e?.message || t('试听失败'))
    } finally {
      setPreviewBusy(false)
    }
  }

  return createElement(
    'div',
    { className: 'agnes-anchor' },
    // 依赖提示
    ff && !ff.available
      ? createElement('div', { className: 'agnes-keyguide', style: { margin: '16px 16px 0' } },
          createElement('div', { className: 'agnes-keyguide-head' },
            createElement('div', { className: 'agnes-keyguide-title' }, t('缺少 ffmpeg，口播功能不可用')),
          ),
          createElement('div', { className: 'agnes-keyguide-note' }, ff.hint || t('请安装 ffmpeg 后重试')),
        )
      : null,
    ff && ff.available && !ff.font
      ? createElement('div', { className: 'agnes-keyguide', style: { margin: '16px 16px 0' } },
          createElement('div', { className: 'agnes-keyguide-head' },
            createElement('div', { className: 'agnes-keyguide-title' }, t('未找到中文字体')),
          ),
          createElement('div', { className: 'agnes-keyguide-note' }, ff.hint || t('字幕会显示成方块，建议安装中文字体')),
        )
      : null,

    createElement('div', { className: 'agnes-anchor-grid' },
      createElement('div', { className: 'agnes-anchor-col' },
    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('文稿')),
      createElement('textarea', {
        className: 'agnes-textarea',
        rows: 5,
        placeholder: t('输入口播文稿，支持中文标点自动分段…'),
        value: text,
        onChange: (e: any) => setText(e.target.value),
        style: { width: '100%', resize: 'vertical' as const },
      }),
      createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
        createElement('button', {
          className: 'agnes-btn agnes-btn-ghost',
          onClick: () => setText(SAMPLE),
        }, t('填入示例文稿')),
        createElement('span', { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' } },
          t('{0} 字', [text.length])),
      ),
    ),

    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('画面模式')),
      createElement('div', { className: 'agnes-mode-cards' },
        ...MODES.map(m => createElement('button', {
          key: m.id,
          className: `agnes-mode-card${mode === m.id ? ' active' : ''}`,
          onClick: () => setMode(m.id),
          title: t(m.desc),
        },
          createElement('span', { className: 'agnes-mode-icon', dangerouslySetInnerHTML: { __html: iconSvg(m.icon, 18) } }),
          createElement('span', null, t(m.name)),
          createElement('span', { className: 'agnes-mode-desc' }, t(m.desc)),
        )),
      ),

      mode === 'static'
        ? createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
            createElement('label', { className: 'agnes-btn agnes-btn-ghost' },
              imageData ? t('已选择形象图') : t('选择形象图'),
              createElement('input', {
                type: 'file', accept: 'image/*', style: { display: 'none' },
                onChange: (e: any) => pickFile(e.target.files?.[0], 'image'),
              }),
            ),
            imageData ? createElement('img', {
              src: imageData, alt: t('形象图'),
              style: { height: '48px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.12)' },
            }) : null,
          )
        : null,

      mode === 'clip'
        ? createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
            createElement('label', { className: 'agnes-btn agnes-btn-ghost' },
              clipData ? t('已选择视频') : t('选择视频素材'),
              createElement('input', {
                type: 'file', accept: 'video/*', style: { display: 'none' },
                onChange: (e: any) => pickFile(e.target.files?.[0], 'clip'),
              }),
            ),
            clipData ? createElement('video', {
              src: clipData, muted: true,
              style: { height: '48px', borderRadius: '6px' },
            }) : null,
          )
        : null,

      mode === 'ai'
        ? createElement('div', null,
            createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
              createElement('span', { style: labelStyle }, t('画面风格')),
              createElement('input', {
                style: inputStyle,
                placeholder: t('例如：城市夜景，霓虹灯，电影质感，无人'),
                value: aiPrompt,
                onChange: (e: any) => setAiPrompt(e.target.value),
              }),
            ),
            createElement('label', { style: { ...rowStyle, marginTop: '8px', cursor: 'pointer' } },
              createElement('input', {
                type: 'checkbox', checked: perSegment,
                onChange: (e: any) => setPerSegment(e.target.checked),
              }),
              createElement('span', { style: { fontSize: '12px' } }, t('逐段生成画面（每段台词配一段画面，更贴合内容）')),
            ),
            createElement('div', { className: 'agnes-keyguide-note', style: { marginTop: '4px' } },
              perSegment
                ? t('每段各生成一段视频，耗时 ≈ 段数 × 2-4 分钟，且按段消耗额度')
                : t('整片只生成一段背景画面并循环铺满（快、省额度）')),
          )
        : null,
    ),

    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('参数')),
      // 标签与控件成组，避免 flex 换行时把 label 和 select 拆到两行
      createElement('div', { className: 'agnes-param-grid' },
        createElement('label', { className: 'agnes-param' },
          createElement('span', { className: 'agnes-param-label' }, t('配音引擎')),
          createElement('select', {
            className: 'agnes-param-control',
            value: provider,
            onChange: (e: any) => {
              const id = String(e.target.value)
              setProvider(id); setSelectedVoiceId(''); setPreviewAudio(''); setPreviewErr('')
              const p = effectiveProviders.find(x => x.id === id)
              setVoice(p?.voices[0]?.id || defaultAnchorVoice(id))
            },
          }, ...effectiveProviders.map(p => createElement('option', {
            key: p.id, value: p.id, disabled: !p.configured,
          }, p.configured
            ? p.name
            : `${p.name} · ${t('未配置')}${p.keyEnv ? `（${p.keyEnv}）` : ''}`))),
        ),
        createElement('label', { className: 'agnes-param' },
          createElement('span', { className: 'agnes-param-label' }, t('音色')),
          createElement('select', {
            className: 'agnes-param-control',
            value: voice,
            onChange: (e: any) => { setVoice(e.target.value); setPreviewAudio('') },
          }, ...voiceList.map(v => createElement('option', { key: v.id, value: v.id }, v.name))),
        ),
        createElement('label', { className: 'agnes-param' },
          createElement('span', { className: 'agnes-param-label' }, t('声线档案')),
          createElement('select', {
            className: 'agnes-param-control',
            value: selectedVoiceId,
            onChange: (e: any) => {
              const id = String(e.target.value)
              setSelectedVoiceId(id); setPreviewAudio(''); setPreviewErr('')
              const picked = customVoices.find(v => v.id === id)
              if (picked) { setProvider(picked.provider); setVoice(picked.voiceId) }
            },
          },
            createElement('option', { value: '' }, customVoices.length === 0 ? t('音色库为空') : t('自定义声线…')),
            ...customVoices.map(v => createElement('option', { key: v.id, value: v.id }, `${v.name}（${v.provider}）`)),
          ),
        ),
        createElement('label', { className: 'agnes-param' },
          createElement('span', { className: 'agnes-param-label' }, t('每段最少')),
          createElement('select', {
            className: 'agnes-param-control',
            value: String(minSeg),
            onChange: (e: any) => setMinSeg(Number(e.target.value)),
          }, ...[3, 4, 6, 8, 10].map(s => createElement('option', { key: s, value: String(s) }, t('{0} 秒', [s])))),
        ),
        createElement('label', { className: 'agnes-param agnes-param-check' },
          createElement('input', {
            type: 'checkbox', checked: subtitles,
            onChange: (e: any) => setSubtitles(e.target.checked),
          }),
          createElement('span', { className: 'agnes-param-label' }, t('烧录字幕')),
        ),
      ),
      createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
        createElement('button', {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: previewBusy || !voice,
          title: t('用固定短句试听当前引擎与音色'),
          onClick: () => { void handlePreview() },
        }, previewBusy ? t('试听中…') : t('试听')),
        previewAudio
          ? createElement('audio', { controls: true, src: previewAudio, style: { height: '32px', maxWidth: '260px' } })
          : null,
        previewErr ? createElement('span', { style: { fontSize: '12px', color: '#ff6b6b' } }, previewErr) : null,
      ),
      currentProvider && !currentProvider.configured
        ? createElement('div', { className: 'agnes-keyguide-note', style: { marginTop: '4px' } },
            t('当前引擎未配置：{0}，请在 DSH 设置或本机 .env 填写 {1}。', [currentProvider.name, currentProvider.keyEnv || t('对应 Key')]))
        : null,
    ),

    // 1.4.0 · C7 对口型
    createElement('div', { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('对口型')),
      createElement('label', { style: { ...rowStyle, cursor: 'pointer' } },
        createElement('input', {
          type: 'checkbox', checked: lipsync,
          onChange: (e: any) => setLipsync(Boolean(e.target.checked)),
        }),
        createElement('span', { style: { fontSize: '12px' } }, t('开启对口型（按片段生成说话视频）')),
      ),
      lipsync
        ? createElement('div', null,
            createElement('div', { style: { ...rowStyle, marginTop: '8px' } },
              createElement('span', { style: labelStyle }, t('对口型引擎')),
              createElement('select', {
                style: { ...inputStyle, flex: '0 0 140px', minWidth: '140px' },
                value: lipsyncProvider,
                onChange: (e: any) => setLipsyncProvider(String(e.target.value) === 'sync' ? 'sync' : 'wan'),
              },
                createElement('option', { value: 'wan' }, 'Wan2.2-S2V'),
                createElement('option', { value: 'sync' }, 'Sync.so'),
              ),
            ),
            createElement('div', { style: { ...rowStyle, marginTop: '6px' } },
              createElement('span', { style: labelStyle }, t('形象图公网 URL')),
              createElement('input', {
                style: inputStyle,
                value: lipsyncImageUrl,
                placeholder: 'https://…（Wan 需要）',
                onChange: (e: any) => setLipsyncImageUrl(e.target.value),
              }),
            ),
            createElement('div', { style: { ...rowStyle, marginTop: '6px' } },
              createElement('span', { style: labelStyle }, t('视频公网 URL')),
              createElement('input', {
                style: inputStyle,
                value: lipsyncVideoUrl,
                placeholder: 'https://…（Sync 需要）',
                onChange: (e: any) => setLipsyncVideoUrl(e.target.value),
              }),
            ),
            createElement('div', { className: 'agnes-keyguide-note', style: { marginTop: '4px' } },
              t('Wan 需要 QWEN_API_KEY 或 DASHSCOPE_API_KEY，Sync 需要 SYNC_API_KEY；两者都要求公网可访问的素材 URL。未提供公网 URL 会明确失败（本机文件外部服务读不到）。'),
            ),
          )
        : null,
    ),

    error ? createElement('div', { className: 'agnes-error' }, error) : null,

    createElement('div', { style: { ...rowStyle } },
      createElement('button', {
        className: `agnes-btn ${busy ? 'agnes-btn-danger' : 'agnes-btn-primary'}`,
        onClick: busy ? handleStop : handleStart,
        style: { flex: '0 0 auto', minWidth: '200px' },
      }, busy ? t('停止生成') : t('开始生成口播视频')),
      busy ? createElement('span', { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' } },
        t('生成中…（配音约 3-5 秒/段，AI 画面模式另需 2-4 分钟）')) : null,
    ),

      ),
      createElement('div', { className: 'agnes-anchor-col' },
    createElement('div', { className: 'agnes-anchor-side' },
    // 空态（还没有任务时也要有内容，避免右列塌成黑洞）
    !status
      ? createElement('div', { className: 'agcv-empty' },
          createElement('div', { className: 'agnes-empty-icon', dangerouslySetInnerHTML: { __html: iconSvg('anchor', 22) } }),
          createElement('div', { className: 'agnes-empty-title' }, t('口播成片')),
          createElement('div', { className: 'agcv-hint' }, t('左侧填写文稿并选择画面模式，点击生成后成片会出现在这里')),
          createElement('div', { className: 'agcv-slot-row' },
            ...[1, 2, 3].map(i => createElement('div', { key: i, className: 'agcv-slot-mini' }, createElement('span', null, String(i)))),
          ),
        )
      : null,
    // 进度
    status && status.status !== 'completed'
      ? createElement('div', { className: 'agnes-section', style: { width: '100%' } },
          createElement('div', { className: 'agnes-section-title' }, t('进度')),
          createElement('div', { style: { fontSize: '13px', marginBottom: '6px' } }, status.message),
          createElement('div', { className: 'agnes-progress-bar', style: { width: '100%' } },
            createElement('div', {
              className: 'agnes-progress-fill',
              style: {
                width: `${status.segments ? Math.round((status.done / status.segments) * 100) : 0}%`,
              },
            }),
          ),
          createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)', marginTop: '4px' } },
            t('配音 {0}/{1} 段', [status.done, status.segments])),
          (status.error || taskError) ? createElement('div', { className: 'agnes-error', style: { marginTop: '8px' } },
            `${status.error || taskError}`) : null,
          status.status === 'failed'
            ? createElement('button', { className: 'agnes-btn', onClick: handleResume, style: { marginTop: '8px' } },
                t('重新生成'))
            : null,
        )
      : null,

    // 成片
    status?.status === 'completed' && status.final
      ? createElement('div', { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('成片')),
          createElement('video', {
            src: status.final, controls: true,
            style: { width: '100%', borderRadius: '10px', background: '#000' },
          }),
          createElement('div', { style: { ...rowStyle, marginTop: '10px' } },
            createElement('button', {
              className: 'agnes-btn',
              title: t('下载口播成片（走官方文件服务，无服务时回退浏览器下载）'),
              style: { textDecoration: 'none' },
              onClick: () => {
                void downloadViaFileActions(status.final, `口播-${status.anchor_id}.mp4`)
              },
            }, t('下载成片')),
            createElement('span', { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' } },
              t('{0} 段 · {1} 秒', [status.segments, Number(status.total_duration || 0).toFixed(1)])),
          ),
          segments.length > 0
            ? createElement('div', { style: { marginTop: '12px' } },
                createElement('div', { className: 'agnes-section-title', style: { fontSize: '12px' } }, t('分段台词')),
                ...segments.map(s => createElement('div', {
                  key: s.index,
                  style: {
                    fontSize: '12px', padding: '5px 8px', marginTop: '4px', borderRadius: '6px',
                    background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
                    color: 'var(--ag-text-2, #2a3c5e)',
                  },
                }, `${s.index + 1}. [${s.start.toFixed(1)}-${s.end.toFixed(1)}s] ${s.text}`)),
              )
            : null,
        )
      : null,
    ),
      ),
    ),
  )
}
