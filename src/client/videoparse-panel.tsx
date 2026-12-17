/**
 * 视频解析 + VPT 面板
 * 功能：视频内容分析、关键帧提取、视频提示词生成
 */

import { React, useState, useCallback, createElement } from './react-shim.ts'
import { StudioSplit } from './split-layout.tsx'
import { t } from './i18n.ts'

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

  const handleParse = useCallback(async () => {
    if (!videoFile.trim()) {
      setError(t('请输入视频文件路径'))
      return
    }

    setLoading(true)
    setError('')

    try {
      const data = await apiCall<{ id: string }>(API_VIDEO, 'POST', '/parse', { video_file: videoFile })

      // 轮询状态
      const pollStatus = async () => {
        const statusData = await apiCall<{ task: VideoparseTask }>(API_VIDEO, 'GET', `/parse/status/${data.id}`)
        setCurrentTask(statusData.task)
        if (statusData.task.status === 'completed') {
          setLoading(false)
        } else if (statusData.task.status === 'failed') {
          setLoading(false)
          setError(statusData.task.message)
        } else {
          setTimeout(pollStatus, 1000)
        }
      }
      pollStatus()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('解析失败'))
      setLoading(false)
    }
  }, [videoFile])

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
          t('视频文件路径'),
          createElement('input', { type: 'text', value: videoFile, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setVideoFile(e.target.value), placeholder: '/path/to/video.mp4' }),
        ),
        createElement('button', {
          className: 'parse-btn parse-btn-primary',
          onClick: handleParse,
          disabled: loading || !videoFile.trim(),
        }, loading ? t('解析中...') : t('开始解析')),
      ),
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

  const handleGenerate = useCallback(async () => {
    if (!videoFile.trim()) {
      setError(t('请输入视频文件路径'))
      return
    }

    setLoading(true)
    setError('')

    try {
      // 真实接口：抽帧 + 视觉模型，同步返回提示词（旧 /generate 已下线）
      const data = await apiCall<{ prompt?: string; frames?: number; duration?: number; error?: string }>(
        API_VPT, 'POST', '/video',
        { video: videoFile.trim(), frames: 6, target: 'general', lang: 'zh' },
      )
      if (data.prompt === undefined || data.prompt === '') throw new Error(t('后端没有返回提示词'))
      setCurrentTask({
        id: 'live',
        status: 'completed',
        message: t('已完成：{0} 帧 / {1}s', [data.frames ?? 0, Math.round(data.duration ?? 0)]),
        video_file: videoFile,
        prompt: data.prompt,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成失败'))
    } finally {
      setLoading(false)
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
          t('视频文件路径'),
          createElement('input', { type: 'text', value: videoFile, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setVideoFile(e.target.value), placeholder: '/path/to/video.mp4' }),
        ),
        createElement('button', {
          className: 'vpt-btn vpt-btn-primary',
          onClick: handleGenerate,
          disabled: loading || !videoFile.trim(),
        }, loading ? t('生成中...') : t('生成提示词')),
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
