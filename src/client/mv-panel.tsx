/**
 * MTV 生成面板
 * 功能：上传音乐/形象、启动生成、查看状态、确认阶段、预览成片
 */

import { React, useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { StudioSplit } from './split-layout.tsx'
import { FileField } from './file-field.tsx'
import { t } from './i18n.ts'

// ─── 类型定义 ──────────────────────────────────────────────────────────────

interface MvTask {
  task_id: string
  status: 'pending' | 'music' | 'design' | 'storyboard' | 'video' | 'completed' | 'failed' | 'stopped'
  message: string
  audio_file?: string
  avatar_file?: string
  lyrics?: string
  music_id?: string
  design_id?: string
  video_id?: string
  text_model: string
  image_model: string
  video_model: string
  created_at: number
  updated_at: number
}

// ─── API 调用 ──────────────────────────────────────────────────────────────

const API_BASE = '/agnes-studio/api/mv'

async function apiCall<T>(method: string, path: string, body?: unknown): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok || data?.error) throw new Error(data?.error || t('请求失败（HTTP {0}）', [resp.status]))
  return data as T
}

// ─── 组件 ──────────────────────────────────────────────────────────────────

export function MvPanel() {
  const [tasks, setTasks] = useState<MvTask[]>([])
  const [currentTask, setCurrentTask] = useState<MvTask | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 轮询生命周期：卸载 / 重新开始时清掉上一轮 setTimeout（模式同 bgvideo-panel）。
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

  // 表单状态
  const [audioFile, setAudioFile] = useState<File | null>(null)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [lyrics, setLyrics] = useState('')
  const [audioMode, setAudioMode] = useState<'upload' | 'doubao'>('upload')

  // 加载任务列表
  const loadTasks = useCallback(async () => {
    try {
      const data = await apiCall<{ tasks: MvTask[] }>('GET', '/tasks')
      setTasks(data.tasks)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载任务列表失败'))
    }
  }, [])

  useEffect(() => { loadTasks() }, [loadTasks])

  // 启动生成
  const handleStart = useCallback(async () => {
    if (!audioFile && !lyrics) {
      setError(t('请上传音乐或输入歌词'))
      return
    }

    setLoading(true)
    setError('')

    try {
      const data = await apiCall<{ task_id: string }>('POST', '/start', {
        audio_file: audioFile?.name || '',
        avatar_file: avatarFile?.name || '',
        lyrics,
      })

      // 轮询状态
      if (!alive.current) return
      stopPolling()
      const seq = pollSeq.current
      const pollStatus = async () => {
        if (!alive.current || seq !== pollSeq.current) return
        try {
          const statusData = await apiCall<{ task: MvTask }>('GET', `/status/${data.task_id}`)
          if (!alive.current || seq !== pollSeq.current) return
          setCurrentTask(statusData.task)
          if (statusData.task.status === 'completed') {
            setLoading(false)
            loadTasks()
          } else if (statusData.task.status === 'failed' || statusData.task.status === 'stopped') {
            setLoading(false)
            setError(statusData.task.message)
          } else {
            pollTimer.current = setTimeout(() => {
              pollTimer.current = null
              void pollStatus()
            }, 2000)
          }
        } catch (e) {
          if (!alive.current || seq !== pollSeq.current) return
          setLoading(false)
          setError(e instanceof Error ? e.message : t('查询状态失败'))
        }
      }
      void pollStatus()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('启动失败'))
      setLoading(false)
    }
  }, [audioFile, avatarFile, lyrics, loadTasks, stopPolling])

  // 确认阶段
  const handleConfirm = useCallback(async (stage: string) => {
    if (!currentTask) return
    try {
      await apiCall('POST', '/confirm', { task_id: currentTask.task_id, stage })
      const statusData = await apiCall<{ task: MvTask }>('GET', `/status/${currentTask.task_id}`)
      setCurrentTask(statusData.task)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('确认失败'))
    }
  }, [currentTask])

  // 停止任务
  const handleStop = useCallback(async () => {
    if (!currentTask) return
    try {
      stopPolling()
      await apiCall('POST', '/stop', { task_id: currentTask.task_id })
      setLoading(false)
      setCurrentTask(null)
      loadTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('停止失败'))
    }
  }, [currentTask, loadTasks, stopPolling])

  // 文件选择辅助
  const handleFileSelect = (setter: (f: File | null) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setter(e.target.files?.[0] || null)
  }

  const statusLabel = (status: string) => {
    switch (status) {
      case 'music': return t('谱曲中')
      case 'design': return t('设计中')
      case 'storyboard': return t('分镜中')
      case 'video': return t('生成中')
      case 'completed': return t('已完成')
      case 'failed': return t('失败')
      case 'stopped': return t('已停止')
      default: return t('待处理')
    }
  }

  return createElement(StudioSplit, {
    title: "MTV",
    desc: t("上传音乐 → 分镜 → 逐段出片 → 拼片挂原曲；左边看进度与成片，右边是参数。"),
    params: [
      error && createElement('div', { className: 'mv-error' }, error),
      createElement('div', { className: 'mv-section' },
      createElement('h4', null, t('上传素材')),
      createElement('div', { className: 'mv-form' },
      createElement('label', { className: 'mv-label' },
      t('音源模式'),
      createElement('select', { value: audioMode, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setAudioMode(e.target.value) },
      createElement('option', { value: 'upload' }, t('上传音乐')),
      createElement('option', { value: 'doubao' }, t('豆包谱曲')),
      ),
      ),
      audioMode === 'upload' && createElement('label', { className: 'mv-label' },
      t('音乐文件'),
      createElement(FileField, { accept: 'audio/*', onPick: (files: FileList) => setAudioFile(files[0] ?? null) }),
      ),
      audioFile && createElement('span', { className: 'mv-file' }, audioFile.name),
      createElement('label', { className: 'mv-label' },
      t('歌词'),
      createElement('textarea', {
      value: lyrics,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => setLyrics(e.target.value),
      placeholder: t('输入歌词...'),
      rows: 4,
      }),
      ),
      createElement('label', { className: 'mv-label' },
      t('形象照（可选）'),
      createElement(FileField, { accept: 'image/*', label: t('选择形象图'), emptyLabel: t('未选择形象图'), onPick: (files: FileList) => setAvatarFile(files[0] ?? null) }),
      ),
      avatarFile && createElement('span', { className: 'mv-file' }, avatarFile.name),
      ),
      ),
      createElement('div', { className: 'mv-actions' },
      createElement('button', {
      className: 'mv-btn mv-btn-primary',
      onClick: handleStart,
      disabled: loading || (!audioFile && !lyrics.trim()),
      }, loading ? t('处理中...') : t('开始生成 MTV')),
      currentTask && createElement('button', {
      className: 'mv-btn mv-btn-danger',
      onClick: handleStop,
      }, t('停止')),
      ),
      currentTask && createElement('div', { className: 'mv-section' },
      createElement('h4', null, t('阶段确认')),
      createElement('div', { className: 'mv-form' },
      currentTask.status === 'music' && createElement('button', {
      className: 'mv-btn mv-btn-secondary',
      onClick: () => handleConfirm('music'),
      }, t('确认谱曲完成')),
      currentTask.status === 'design' && createElement('button', {
      className: 'mv-btn mv-btn-secondary',
      onClick: () => handleConfirm('design'),
      }, t('确认设计完成')),
      currentTask.status === 'storyboard' && createElement('button', {
      className: 'mv-btn mv-btn-secondary',
      onClick: () => handleConfirm('storyboard'),
      }, t('确认分镜完成')),
      ),
      ),
    ],
    children: [
      currentTask && createElement('div', { className: 'mv-status' },
      createElement('div', { className: 'mv-status-header' },
      createElement('span', null, t('任务 {0}', [currentTask.task_id])),
      createElement('span', { className: `mv-badge mv-badge-${currentTask.status}` },
      statusLabel(currentTask.status)),
      ),
      createElement('p', null, currentTask.message),
      ),
      currentTask?.status === 'completed' && createElement('div', { className: 'mv-section' },
      createElement('h4', null, t('成片预览')),
      createElement('div', { className: 'mv-form' },
      createElement('video', { controls: true, className: 'mv-video' },
      createElement('source', { src: `/agnes-studio/api/mv/video/${currentTask.task_id}`, type: 'video/mp4' }),
      t('您的浏览器不支持视频播放')
      ),
      ),
      ),
      createElement('div', { className: 'mv-section' },
      createElement('h4', null, t('历史任务')),
      tasks.length === 0
      ? createElement('p', { className: 'mv-empty' }, t('暂无任务'))
      : createElement('div', { className: 'mv-task-list' },
      tasks.slice(0, 5).map(task =>
      createElement('div', {
      key: task.task_id,
      className: 'mv-task-item',
      onClick: () => setCurrentTask(task),
      },
      createElement('span', null, t('任务 {0}', [task.task_id])),
      createElement('span', { className: `mv-badge mv-badge-${task.status}` },
      statusLabel(task.status)),
      createElement('span', { className: 'mv-task-time' }, new Date(task.created_at).toLocaleString()),
      )
      ),
      ),
      ),
    ],
  })
}
