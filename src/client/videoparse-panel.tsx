/**
 * 视频解析 + VPT 面板
 * 功能：视频内容分析、关键帧提取、视频提示词生成
 */

import { React, useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { StudioSplit } from './split-layout.tsx'
import { t } from './i18n.ts'
import { openPanelPage } from './nav-bus.ts'
import { createRemakeProject, downloadTextFile } from './drama.ts'

// ─── 类型定义 ──────────────────────────────────────────────────────────────

interface AnalyzedScene {
  index: number
  start: number
  end: number
  description: string
  prompt: string
  shotSize: string
  camera: string
  mood: string
  dialogue: string
  speaker: string
  frames: number[]
}

interface VideoAnalysis {
  durationSec: number
  segmentation: 'scene-cut' | 'even'
  digest: { summary: string; characters: string[]; settings: string[]; pacing: string; style: string }
  scenes: AnalyzedScene[]
  transcript: string
  hasSpeech: boolean
  warnings: string[]
}

interface VideoparseTask {
  id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  message: string
  video_file: string
  scenes?: Array<{ index: number; start: number; end: number; description: string }>
  keyframes?: string[]
  analysis?: VideoAnalysis
  percent?: number
  warnings?: string[]
  created_at: number
  updated_at: number
}

interface VptTask {
  id: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  message: string
  video_file: string
  prompt?: string
  optimized_prompt?: string
  created_at: number
  updated_at: number
}

// ─── API 调用 ──────────────────────────────────────────────────────────────

const API_VIDEO = '/agnes-studio/api/video'
const API_VPT = '/agnes-studio/api/vpt'

async function apiCall<T>(baseUrl: string, method: string, path: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || t('请求失败（HTTP {0}）', [resp.status]))
  return data as T
}

/** 判断输入是不是在线视频链接（视频解析 / VPT 共用）。 */
function isVideoUrlInput(input: string): boolean {
  return /^https?:\/\//i.test(input.trim())
}

/**
 * 把输入解析成本机视频路径：本地路径原样返回；http(s) 链接先调宿主
 * `/video/url`（yt-dlp 下载到本机）再返回下载后的路径。
 * @param input - 用户输入的路径或链接。
 * @param onStage - 可选：进入下载阶段时回调，供按钮显示「下载视频中…」。
 * @returns 本机视频文件路径。
 */
async function resolveVideoFile(input: string, onStage?: (stage: 'download') => void): Promise<string> {
  const value = input.trim()
  if (!isVideoUrlInput(value)) return value
  onStage?.('download')
  const data = await apiCall<{ ok?: boolean; video_file?: string; error?: string }>(API_VIDEO, 'POST', '/url', { url: value })
  if (typeof data.video_file !== 'string' || data.video_file === '') {
    throw new Error(t('视频链接下载失败：宿主没有返回文件路径'))
  }
  return data.video_file
}

// ─── 组件 ──────────────────────────────────────────────────────────────────

export function VideoparsePanel() {
  const [activeTab, setActiveTab] = useState<'parse' | 'vpt'>('parse')

  return createElement('div', { className: 'videoparse-page' },
    // 标题
    createElement('div', { className: 'videoparse-header' },
      createElement('h3', null, t('视频解析 + VPT')),
      createElement('p', { className: 'videoparse-desc' }, t('视频内容分析 + 视频提示词生成')),
    ),

    // 页签切换
    createElement('div', { className: 'videoparse-tabs' },
      createElement('button', {
        className: `videoparse-tab ${activeTab === 'parse' ? 'active' : ''}`,
        onClick: () => setActiveTab('parse'),
      }, t('视频解析')),
      createElement('button', {
        className: `videoparse-tab ${activeTab === 'vpt' ? 'active' : ''}`,
        onClick: () => setActiveTab('vpt'),
      }, t('VPT 提示词')),
    ),

    // 内容
    activeTab === 'parse'
      ? createElement(ParsePanel)
      : createElement(VptPanel),
  )
}

// ─── 视频解析面板 ──────────────────────────────────────────────────────────

function ParsePanel() {
  const [videoFile, setVideoFile] = useState('')
  const [currentTask, setCurrentTask] = useState<VideoparseTask | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  /** 1.6.0：当前阶段（download = 链接下载中）—— 按钮文案用。 */
  const [phase, setPhase] = useState('')

  // 轮询生命周期：卸载 / 重新解析时清掉上一轮 setTimeout（模式同 bgvideo-panel）。
  const alive = useRef(true)
  const pollSeq = useRef(0)
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopPolling = useCallback(() => {
    pollSeq.current += 1
    if (pollTimer.current !== null) {
      clearTimeout(pollTimer.current)
      pollTimer.current = null
    }
  }, [])
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      stopPolling()
    }
  }, [stopPolling])

  const handleParse = useCallback(async () => {
    if (!videoFile.trim()) {
      setError(t('请输入视频文件路径或视频链接'))
      return
    }

    setLoading(true)
    setError('')
    setPhase('')

    try {
      // 1.6.0：链接先走 yt-dlp 下载到本机，再把下载后的路径交给 /parse
      const file = await resolveVideoFile(videoFile, () => { if (alive.current) setPhase('download') })
      if (!alive.current) return
      if (file !== videoFile) setVideoFile(file)
      setPhase('parse')
      const data = await apiCall<{ id: string }>(API_VIDEO, 'POST', '/parse', { video_file: file })

      // 轮询状态
      if (!alive.current) return
      stopPolling()
      const seq = pollSeq.current
      const pollStatus = async () => {
        if (!alive.current || seq !== pollSeq.current) return
        try {
          const statusData = await apiCall<{ task: VideoparseTask }>(API_VIDEO, 'GET', `/parse/status/${data.id}`)
          if (!alive.current || seq !== pollSeq.current) return
          setCurrentTask(statusData.task)
          if (statusData.task.status === 'completed') {
            setLoading(false)
          } else if (statusData.task.status === 'failed') {
            setLoading(false)
            setError(statusData.task.message)
          } else {
            pollTimer.current = setTimeout(() => {
              pollTimer.current = null
              void pollStatus()
            }, 1000)
          }
        } catch (e) {
          if (!alive.current || seq !== pollSeq.current) return
          setLoading(false)
          setError(e instanceof Error ? e.message : t('解析失败'))
        }
      }
      void pollStatus()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('解析失败'))
      setLoading(false)
      setPhase('')
    }
  }, [videoFile, stopPolling])

  return createElement(StudioSplit, {
    title: t('视频解析'),
    desc: t('ffmpeg 找真实切点，视觉模型读画面；拿不到语音识别就如实标注无台词。'),
    params: [
    error && createElement('div', { className: 'parse-error' }, error),

    // 输入区域
    createElement('div', { className: 'parse-section' },
      createElement('h4', null, t('输入视频')),
      createElement('div', { className: 'parse-form' },
        createElement('label', { className: 'parse-label' },
          t('视频文件路径或视频链接'),
          createElement('input', { type: 'text', value: videoFile, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setVideoFile(e.target.value), placeholder: '/path/to/video.mp4 或 https://...' }),
        ),
        createElement('button', {
          className: 'parse-btn parse-btn-primary',
          onClick: handleParse,
          disabled: loading || !videoFile.trim(),
        }, loading ? (phase === 'download' ? t('下载视频中...') : t('解析中...')) : t('开始解析')),
      ),
      createElement('p', { className: 'parse-label', style: { fontSize: '11px', opacity: 0.75, marginTop: '4px' } },
        t('粘贴 B 站 / YouTube 等视频链接会自动下载到本机再解析（需要 yt-dlp）')),
    ),
    ],
    children: [
    // 当前任务状态
    currentTask !== null && createElement('div', { className: 'parse-status' },
      createElement('div', { className: 'parse-status-header' },
        createElement('span', null, t('任务 {0}', [currentTask.id])),
        createElement('span', { className: `parse-badge parse-badge-${currentTask.status}` },
          currentTask.status === 'running' ? t('解析中') :
          currentTask.status === 'completed' ? t('已完成') : t('失败')),
      ),
      createElement('p', null, currentTask.message),
      currentTask.status === 'running' && typeof currentTask.percent === 'number'
        ? createElement('div', { className: 'agnes-progress-bar', style: { marginTop: '6px' } },
            createElement('div', { className: 'agnes-progress-fill', style: { width: `${currentTask.percent}%` } }),
          )
        : null,
    ),

    // 解析结果
    currentTask?.status === 'completed' && (() => {
      const analysis = currentTask.analysis
      if (analysis === undefined) {
        // 老任务（改造前存的）没有分析数据
        return createElement('div', { className: 'parse-section' },
          createElement('h4', null, t('解析结果')),
          createElement('p', null, t('这个任务是旧版本产生的，没有分析数据。重新解析一次即可。')),
        )
      }
      const header = createElement('div', { className: 'parse-analysis-head' },
        createElement('span', null, t('时长 {0}s · {1} 个镜头 · {2}', [
          analysis.durationSec.toFixed(1),
          analysis.scenes.length,
          analysis.segmentation === 'scene-cut' ? t('真实切点') : t('等分兜底'),
        ])),
        createElement('a', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          href: `${API_VIDEO}/report/${currentTask.id}`,
          target: '_blank',
          rel: 'noopener noreferrer',
        }, t('导出报告')),
      )
      return createElement('div', { className: 'parse-section' },
        createElement('h4', null, t('解析结果')),
        header,
        analysis.warnings.length > 0 && createElement('div', { className: 'parse-warnings' },
          ...analysis.warnings.map((w, i) => createElement('div', { key: i }, `⚠ ${w}`)),
        ),
        createElement('div', { className: 'parse-digest' },
          createElement('div', null, createElement('b', null, t('整体理解：')), analysis.digest.summary || '—'),
          analysis.digest.characters.length > 0 ? createElement('div', null, createElement('b', null, t('人物：')), analysis.digest.characters.join('、')) : null,
          analysis.digest.settings.length > 0 ? createElement('div', null, createElement('b', null, t('场景：')), analysis.digest.settings.join('、')) : null,
          createElement('div', null, createElement('b', null, t('节奏：')), analysis.digest.pacing || '—', '　', createElement('b', null, t('风格：')), analysis.digest.style || '—'),
        ),
        typeof analysis.transcript === 'string' && analysis.transcript !== ''
          ? createElement('details', { className: 'parse-transcript' },
              createElement('summary', null, t('台词转写（{0} 字）', [analysis.transcript.length])),
              createElement('p', null, analysis.transcript),
            )
          : null,
        createElement('div', { className: 'parse-scenes' },
          createElement('h5', null, t('分镜表')),
          ...analysis.scenes.map(scene =>
            createElement('div', { key: scene.index, className: 'parse-scene' },
              createElement('div', { className: 'parse-scene-head' },
                createElement('span', null, `#${scene.index}`),
                createElement('span', { className: 'parse-scene-time' }, `${scene.start.toFixed(1)}–${scene.end.toFixed(1)}s`),
                scene.shotSize !== '' ? createElement('span', { className: 'parse-scene-tag' }, scene.shotSize) : null,
                scene.camera !== '' ? createElement('span', { className: 'parse-scene-tag' }, scene.camera) : null,
                scene.mood !== '' ? createElement('span', { className: 'parse-scene-tag' }, scene.mood) : null,
              ),
              createElement('p', null, scene.description || t('（画面描述为空）')),
              scene.dialogue !== ''
                ? createElement('p', { className: 'parse-scene-dialogue' }, t('台词：{0}', [`${scene.dialogue}${scene.speaker === '' ? '' : `（${scene.speaker}）`}`]))
                : null,
              scene.prompt !== ''
                ? createElement('p', { className: 'parse-scene-prompt' }, scene.prompt)
                : null,
            ),
          ),
        ),
        createElement(RemakeShotList, {
          analysis,
          taskId: currentTask.id,
          videoFile: currentTask.video_file,
          keyframes: currentTask.keyframes,
        }),
      )
    })(),
      currentTask === null && createElement('div', { className: 'agnes-empty' },
        t('解析结果会显示在这里：整体理解、分镜表、台词与提示词。')),
    ],
  })
}

// ─── VPT 面板 ──────────────────────────────────────────────────────────────

function VptPanel() {
  const [videoFile, setVideoFile] = useState('')
  const [currentTask, setCurrentTask] = useState<VptTask | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState('')

  const handleGenerate = useCallback(async () => {
    if (!videoFile.trim()) {
      setError(t('请输入视频文件路径或视频链接'))
      return
    }

    setLoading(true)
    setError('')
    setPhase('')

    try {
      // 1.6.0：链接先下载到本机（yt-dlp），再用本地路径抽帧
      const file = await resolveVideoFile(videoFile, () => { setPhase('download') })
      if (file !== videoFile) setVideoFile(file)
      setPhase('generate')
      // 真实接口：抽帧 + 视觉模型，同步返回提示词（旧 /generate 已下线）
      const data = await apiCall<{ prompt?: string; frames?: number; duration?: number; error?: string }>(
        API_VPT, 'POST', '/video',
        { video: file, frames: 6, target: 'general', lang: 'zh' },
      )
      if (data.prompt === undefined || data.prompt === '') throw new Error(t('后端没有返回提示词'))
      setCurrentTask({
        id: 'live',
        status: 'completed',
        message: t('已完成：{0} 帧 / {1}s', [data.frames ?? 0, Math.round(data.duration ?? 0)]),
        video_file: file,
        prompt: data.prompt,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成失败'))
    } finally {
      setLoading(false)
      setPhase('')
    }
  }, [videoFile])

  return createElement(StudioSplit, {
    title: t('VPT 提示词'),
    desc: t('抽帧后交给视觉模型，直接产出可用的视频提示词。'),
    params: [
    error && createElement('div', { className: 'vpt-error' }, error),

    // 输入区域
    createElement('div', { className: 'vpt-section' },
      createElement('h4', null, t('输入视频')),
      createElement('div', { className: 'vpt-form' },
        createElement('label', { className: 'vpt-label' },
          t('视频文件路径或视频链接'),
          createElement('input', { type: 'text', value: videoFile, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setVideoFile(e.target.value), placeholder: '/path/to/video.mp4 或 https://...' }),
        ),
        createElement('button', {
          className: 'vpt-btn vpt-btn-primary',
          onClick: handleGenerate,
          disabled: loading || !videoFile.trim(),
        }, loading ? (phase === 'download' ? t('下载视频中...') : t('生成中...')) : t('生成提示词')),
      ),
    ),
    ],
    children: [
    // 当前任务状态
    currentTask !== null && createElement('div', { className: 'vpt-status' },
      createElement('div', { className: 'vpt-status-header' },
        createElement('span', null, t('任务 {0}', [currentTask.id])),
        createElement('span', { className: `vpt-badge vpt-badge-${currentTask.status}` },
          currentTask.status === 'running' ? t('生成中') :
          currentTask.status === 'completed' ? t('已完成') : t('失败')),
      ),
      createElement('p', null, currentTask.message),
    ),

    // 生成结果
    currentTask?.status === 'completed' && createElement('div', { className: 'vpt-section' },
      createElement('h4', null, t('生成结果')),
      createElement('div', { className: 'vpt-result' },
        createElement('textarea', {
          value: currentTask.prompt || '',
          readOnly: true,
          rows: 10,
        }),
      ),
    ),
    currentTask === null && createElement('div', { className: 'agnes-empty' },
      t('生成的提示词会显示在这里，可直接复制去生视频。')),
    ],
  })
}

// ─── E5 · 解析结果 → 镜头清单 → 复刻项目 ────────────────────────────────────

export interface RemakeShotDraft {
  key: string
  selected: boolean
  start: number
  end: number
  prompt: string
  action: string
  thumb?: string
  shotSize?: string
  camera?: string
  mood?: string
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** 解析结果 → 镜头清单草稿（默认全选；prompt 优先用场景提示词，action 用画面描述）。 */
export function buildRemakeDrafts(analysis: VideoAnalysis, keyframes?: string[]): RemakeShotDraft[] {
  return analysis.scenes.map((scene, i) => {
    const thumb = keyframes && typeof keyframes[i] === 'string' && keyframes[i] !== '' ? keyframes[i] : undefined
    const prompt = scene.prompt && scene.prompt.trim() !== '' ? scene.prompt.trim() : (scene.description || '')
    const action = scene.description || scene.dialogue || ''
    return {
      key: `shot-${scene.index}-${i}`,
      selected: true,
      start: round1(scene.start),
      end: round1(scene.end),
      prompt,
      action,
      ...(thumb ? { thumb } : {}),
      shotSize: scene.shotSize,
      camera: scene.camera,
      mood: scene.mood,
    }
  })
}

/** 合并相邻的已选镜头（未选中的镜头会打断相邻关系；合并后起止取首尾）。 */
export function mergeAdjacentDrafts(drafts: RemakeShotDraft[]): RemakeShotDraft[] {
  const out: RemakeShotDraft[] = []
  let i = 0
  while (i < drafts.length) {
    const d = drafts[i]
    if (!d.selected) { out.push(d); i++; continue }
    const group: RemakeShotDraft[] = [d]
    let j = i
    while (j + 1 < drafts.length && drafts[j + 1].selected) {
      j++
      group.push(drafts[j])
    }
    if (group.length === 1) {
      out.push(d)
      i = j + 1
      continue
    }
    const first = group[0]
    const last = group[group.length - 1]
    out.push({
      ...first,
      key: `${first.key}+${last.key}`,
      start: first.start,
      end: last.end,
      prompt: group.map(g => g.prompt.trim()).filter(s => s !== '').join(' / '),
      action: group.map(g => g.action.trim()).filter(s => s !== '').join(' '),
      selected: true,
    })
    i = j + 1
  }
  return out
}

/** 起止时间 ±0.1s 微调（起点不能小于 0，终点至少比起点晚 0.1s）。 */
export function adjustDraftTime(draft: RemakeShotDraft, edge: 'start' | 'end', delta: number): RemakeShotDraft {
  if (edge === 'start') {
    const next = round1(Math.max(0, Math.min(draft.end - 0.1, draft.start + delta)))
    return { ...draft, start: next }
  }
  const next = round1(Math.max(draft.start + 0.1, draft.end + delta))
  return { ...draft, end: next }
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

/** 镜头清单 → CSV（只含勾选镜头，列：index,start,end,prompt,action）。 */
export function remakeDraftsToCsv(drafts: RemakeShotDraft[]): string {
  const rows = ['index,start,end,prompt,action']
  drafts.filter(d => d.selected).forEach((d, i) => {
    rows.push([String(i + 1), String(d.start), String(d.end), csvCell(d.prompt), csvCell(d.action)].join(','))
  })
  return rows.join('\r\n') + '\r\n'
}

function RemakeShotList(props: {
  analysis: VideoAnalysis
  taskId: string
  videoFile: string
  keyframes?: string[]
}) {
  const { analysis, taskId, videoFile, keyframes } = props
  const [drafts, setDrafts] = useState(buildRemakeDrafts(analysis, keyframes))
  const [title, setTitle] = useState('')
  const [ratio, setRatio] = useState('9:16')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    setDrafts(buildRemakeDrafts(analysis, keyframes))
    setTitle('')
    setError('')
    setNotice('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId])

  const selectedCount = drafts.filter(d => d.selected).length

  const adjust = (index: number, edge: 'start' | 'end', delta: number) => {
    setDrafts((prev: RemakeShotDraft[]) => prev.map((d, i) => (i === index ? adjustDraftTime(d, edge, delta) : d)))
  }

  const setTime = (index: number, edge: 'start' | 'end', raw: string) => {
    const n = Number(raw)
    if (!Number.isFinite(n)) return
    setDrafts((prev: RemakeShotDraft[]) => prev.map((d, i) => {
      if (i !== index) return d
      if (edge === 'start') return { ...d, start: round1(Math.max(0, Math.min(d.end - 0.1, n))) }
      return { ...d, end: round1(Math.max(d.start + 0.1, n)) }
    }))
  }

  const toggle = (index: number) => {
    setDrafts((prev: RemakeShotDraft[]) => prev.map((d, i) => (i === index ? { ...d, selected: !d.selected } : d)))
  }

  const handleExportJson = () => {
    const list = drafts.filter(d => d.selected)
    if (list.length === 0) { setError(t('没有勾选的镜头，无法导出')); return }
    const payload = list.map((d, i) => ({
      index: i + 1,
      start: d.start,
      end: d.end,
      prompt: d.prompt,
      action: d.action,
      ...(d.thumb ? { thumb: d.thumb } : {}),
    }))
    const ok = downloadTextFile(`镜头清单-${taskId}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8')
    setError('')
    setNotice(ok ? t('已导出 JSON（{0} 镜）', [list.length]) : t('浏览器未能发起下载'))
  }

  const handleExportCsv = () => {
    const list = drafts.filter(d => d.selected)
    if (list.length === 0) { setError(t('没有勾选的镜头，无法导出')); return }
    const ok = downloadTextFile(`镜头清单-${taskId}.csv`, remakeDraftsToCsv(drafts), 'text/csv;charset=utf-8')
    setError('')
    setNotice(ok ? t('已导出 CSV（{0} 镜）', [list.length]) : t('浏览器未能发起下载'))
  }

  const handleCreateRemake = async () => {
    const list = drafts.filter(d => d.selected)
    if (list.length === 0) { setError(t('至少勾选一个镜头才能新建复刻项目')); return }
    if (list.some(d => !(d.end > d.start))) { setError(t('每个镜头都要满足：终点 > 起点')); return }
    setBusy(true); setError(''); setNotice('')
    try {
      const sourceName = (videoFile || '').split(/[\\/]/).pop() || ''
      const r = await createRemakeProject({
        ...(title.trim() !== '' ? { title: title.trim() } : {}),
        ...(sourceName !== '' ? { source_name: sourceName } : {}),
        ratio,
        shots: list.map(d => ({
          start: d.start,
          end: d.end,
          ...(d.prompt.trim() !== '' ? { prompt: d.prompt.trim() } : {}),
          ...(d.action.trim() !== '' ? { action: d.action.trim() } : {}),
          ...(d.thumb ? { thumb: d.thumb } : {}),
        })),
        duration_sec: Math.max(...list.map(d => d.end)),
      })
      if (!r.ok) { setError(r.error || t('新建复刻项目失败')); return }
      setNotice(t('已新建复刻项目 {0}（{1} 镜），正在打开短剧分镜页…', [r.drama_id || '', r.shots ?? list.length]))
      openPanelPage('storyboard')
    } catch (e) {
      setError(e instanceof Error ? e.message : t('新建复刻项目失败'))
    } finally {
      setBusy(false)
    }
  }

  const btnStyle = { padding: '2px 6px', fontSize: '12px' }
  const timeInput = { width: '62px', padding: '2px 4px', fontSize: '12px' }
  const rowStyle = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' as const }

  return createElement(
    'div',
    { className: 'parse-section', style: { marginTop: '12px' } },
    createElement('h4', null, t('镜头清单')),
    createElement(
      'div',
      { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5, marginBottom: '6px' } },
      t('从解析结果生成可编辑镜头清单：起止可 ±0.1s 微调、可勾选/反选/合并相邻/删除；导出 JSON/CSV 或一键新建复刻项目（不自动生成、不产生费用）。'),
    ),
    createElement(
      'div',
      { style: { ...rowStyle, marginBottom: '6px' } },
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', onClick: () => setDrafts((prev: RemakeShotDraft[]) => prev.map(d => ({ ...d, selected: true }))),
      }, t('全选')),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', onClick: () => setDrafts((prev: RemakeShotDraft[]) => prev.map(d => ({ ...d, selected: !d.selected }))),
      }, t('反选')),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        title: t('把相邻的已选镜头合并为一镜（起止取首尾）'),
        onClick: () => {
          setDrafts((prev: RemakeShotDraft[]) => mergeAdjacentDrafts(prev))
          setNotice(t('已合并相邻的已选镜头'))
        },
      }, t('合并相邻')),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-danger',
        onClick: () => {
          setDrafts((prev: RemakeShotDraft[]) => prev.filter(d => !d.selected))
          setNotice(t('已删除勾选的镜头'))
        },
      }, t('删除所选')),
      createElement('span', { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' } },
        t('已勾选 {0}/{1} 镜', [selectedCount, drafts.length]),
      ),
    ),
    drafts.length === 0
      ? createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)' } }, t('镜头清单为空。'))
      : createElement(
          'div',
          null,
          ...drafts.map((d, i) => createElement(
            'div',
            {
              key: d.key,
              style: {
                display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '6px 0',
                borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))', opacity: d.selected ? 1 : 0.55,
              },
            },
            createElement('input', {
              type: 'checkbox', checked: d.selected, style: { marginTop: '6px' },
              onChange: () => toggle(i),
            }),
            // 缩略图（解析暂未产出逐镜缩略图时显示镜号占位；thumb 可省略，不阻塞创建）
            d.thumb
              ? createElement('img', {
                  src: d.thumb, alt: t('镜头 {0} 缩略图', [i + 1]),
                  style: { width: '72px', height: '44px', objectFit: 'cover', borderRadius: '6px', background: '#000', flexShrink: 0 },
                })
              : createElement(
                  'div',
                  {
                    style: {
                      width: '72px', height: '44px', borderRadius: '6px', flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: 'linear-gradient(135deg, rgba(32,74,150,0.18), rgba(32,74,150,0.06))',
                      color: 'var(--ag-text-2, #2a3c5e)', fontSize: '12px', fontWeight: 600,
                    },
                    title: t('暂无缩略图（创建复刻项目时可省略 thumb）'),
                  },
                  `#${i + 1}`,
                ),
            createElement(
              'div',
              { style: { flex: 1, minWidth: '220px' } },
              createElement(
                'div',
                { style: { ...rowStyle, fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' } },
                createElement('span', { style: { fontWeight: 600 } }, `#${i + 1}`),
                createElement('span', { style: { color: 'var(--ag-text-3, #6e80a3)' } }, `${d.start.toFixed(1)}–${d.end.toFixed(1)}s`),
                d.shotSize ? createElement('span', { className: 'parse-scene-tag' }, d.shotSize) : null,
                d.camera ? createElement('span', { className: 'parse-scene-tag' }, d.camera) : null,
                d.mood ? createElement('span', { className: 'parse-scene-tag' }, d.mood) : null,
              ),
              // 起点 / 终点 ±0.1s 微调
              createElement(
                'div',
                { style: { ...rowStyle, marginTop: '3px' } },
                createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } }, t('起点')),
                createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', style: btnStyle, onClick: () => adjust(i, 'start', -0.1) }, '−0.1'),
                createElement('input', {
                  className: 'agnes-input', type: 'number', step: 0.1, style: timeInput, value: String(d.start),
                  onChange: (e: any) => setTime(i, 'start', String(e.target.value)),
                }),
                createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', style: btnStyle, onClick: () => adjust(i, 'start', 0.1) }, '+0.1'),
                createElement('span', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', marginLeft: '4px' } }, t('终点')),
                createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', style: btnStyle, onClick: () => adjust(i, 'end', -0.1) }, '−0.1'),
                createElement('input', {
                  className: 'agnes-input', type: 'number', step: 0.1, style: timeInput, value: String(d.end),
                  onChange: (e: any) => setTime(i, 'end', String(e.target.value)),
                }),
                createElement('button', { type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-ghost', style: btnStyle, onClick: () => adjust(i, 'end', 0.1) }, '+0.1'),
              ),
              createElement(
                'div',
                { style: { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)', marginTop: '3px', whiteSpace: 'pre-wrap' as const } },
                d.prompt || t('（无提示词）'),
              ),
              d.action
                ? createElement('div', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', marginTop: '2px', whiteSpace: 'pre-wrap' as const } }, d.action)
                : null,
            ),
          )),
        ),
    error ? createElement('div', { style: { fontSize: '12px', color: '#ff6b6b', marginTop: '6px' } }, error) : null,
    notice ? createElement('div', { style: { fontSize: '12px', color: '#2ecc71', marginTop: '6px' } }, notice) : null,
    createElement(
      'div',
      { style: { ...rowStyle, marginTop: '8px' } },
      createElement('input', {
        className: 'agnes-input', style: { padding: '3px 6px', fontSize: '12px', width: '150px' },
        value: title, placeholder: t('复刻项目标题（可选）'),
        onChange: (e: any) => setTitle(String(e.target.value)),
      }),
      createElement('select', {
        className: 'agnes-select', style: { padding: '3px 6px', fontSize: '12px', width: 'auto' },
        value: ratio, title: t('画幅'),
        onChange: (e: any) => setRatio(String(e.target.value)),
      },
        createElement('option', { value: '9:16' }, '9:16'),
        createElement('option', { value: '16:9' }, '16:9'),
        createElement('option', { value: '1:1' }, '1:1'),
        createElement('option', { value: '3:4' }, '3:4'),
      ),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-secondary', onClick: handleExportJson,
      }, t('导出 JSON')),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-secondary', onClick: handleExportCsv,
      }, t('导出 CSV')),
      createElement('button', {
        type: 'button', className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
        disabled: busy || selectedCount === 0,
        title: t('按勾选镜头新建短剧复刻任务（不自动生成、不产生费用）'),
        onClick: () => { void handleCreateRemake() },
      }, busy ? t('创建中…') : t('用此清单新建复刻项目')),
    ),
  )
}
