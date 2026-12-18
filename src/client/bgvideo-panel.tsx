/**
 * 背景视频面板 — 阶段 1-6：完整功能
 * 功能：上传素材、启动分幕、查看分幕结果、任务管理、风格截图、一键出方案、角色管理、分镜编辑、联系表、出片、验收
 */

import { React, useState, useEffect, useCallback, useRef, createElement } from './react-shim.ts'
import { StudioSplit } from './split-layout.tsx'
import { FileField } from './file-field.tsx'
import { t } from './i18n.ts'

// ─── 类型定义 ──────────────────────────────────────────────────────────────

interface BgVideoSegment {
  index: number
  start: number
  end: number
  text: string
  chars: string[]
}

interface BgVideoTask {
  task_id: string
  status: 'pending' | 'segmenting' | 'segmented' | 'generating' | 'completed' | 'failed' | 'stopped'
  message: string
  audio_file?: string
  lrc_file?: string
  script_file?: string
  refvideo_file?: string
  accompaniment_file?: string
  segments?: BgVideoSegment[]
  total?: number
  asr_model: string
  scene: string
  role: string
  voice: string
  frame_every_sec: number
  plan_only: boolean
  style_refs?: string[]
  style?: { prompt: string; negative: string }
  design_style?: string
  design?: Record<string, string>
  shots?: Array<{ index: number; desc: string; chars: string[]; camera?: string; movement?: string }>
  created_at: number
  updated_at: number
}

// ─── API 调用 ──────────────────────────────────────────────────────────────

const API_BASE = '/agnes-studio/api/bgvideo'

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

export function BgVideoPanel() {
  const [tasks, setTasks] = useState<BgVideoTask[]>([])
  const [currentTask, setCurrentTask] = useState<BgVideoTask | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 轮询生命周期：面板卸载或开始新一轮轮询时，必须停掉上一轮的 setTimeout，
  // 否则关掉面板后仍会每 2 秒打一次 /status（旧循环还会和新循环互相覆盖状态）。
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
  const [lrcFile, setLrcFile] = useState<File | null>(null)
  const [scriptFile, setScriptFile] = useState<File | null>(null)
  const [refVideoFile, setRefVideoFile] = useState<File | null>(null)
  const [accompanimentFile, setAccompanimentFile] = useState<File | null>(null)
  const [asrModel, setAsrModel] = useState('small')
  const [scene, setScene] = useState('')
  const [role, setRole] = useState('')
  const [voice, setVoice] = useState('xiaoxiao')
  const [frameEverySec, setFrameEverySec] = useState(2)
  const [planOnly, setPlanOnly] = useState(true)

  // 加载任务列表
  const loadTasks = useCallback(async () => {
    try {
      const data = await apiCall<{ tasks: BgVideoTask[] }>('GET', '/tasks')
      setTasks(data.tasks)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('加载任务列表失败'))
    }
  }, [])

  useEffect(() => { loadTasks() }, [loadTasks])

  // 启动分幕
  const handleStart = useCallback(async () => {
    if (!audioFile) {
      setError(t('请选择音频文件'))
      return
    }

    setLoading(true)
    setError('')

    try {
      // 阶段 1：直接传递文件名（实际上传由后续阶段实现）
      const data = await apiCall<{ task_id: string }>('POST', '/generate', {
        audio_file: audioFile.name,
        lrc_file: lrcFile?.name || '',
        script_file: scriptFile?.name || '',
        refvideo_file: refVideoFile?.name || '',
        accompaniment_file: accompanimentFile?.name || '',
        asr_model: asrModel,
        scene,
        role,
        voice,
        frame_every_sec: frameEverySec,
        plan_only: planOnly,
      })

      // 轮询状态
      if (!alive.current) return
      stopPolling()
      const seq = pollSeq.current
      const pollStatus = async () => {
        const statusData = await apiCall<{ task: BgVideoTask }>('GET', `/status?task_id=${data.task_id}`)
        if (!alive.current || seq !== pollSeq.current) return
        setCurrentTask(statusData.task)
        if (statusData.task.status === 'segmented' || statusData.task.status === 'completed') {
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
      }
      void pollStatus()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('启动失败'))
      setLoading(false)
    }
  }, [audioFile, lrcFile, scriptFile, refVideoFile, accompanimentFile, asrModel, scene, role, voice, frameEverySec, planOnly, loadTasks, stopPolling])

  // 停止任务
  const handleStop = useCallback(async () => {
    if (!currentTask) return
    try {
      await apiCall('POST', '/stop', { task_id: currentTask.task_id })
      setCurrentTask(null)
      loadTasks()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('停止失败'))
    }
  }, [currentTask, loadTasks])

  // 文件选择辅助
  const handleFileSelect = (setter: (f: File | null) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setter(e.target.files?.[0] || null)
  }

  // 风格截图上传
  const [styleFiles, setStyleFiles] = useState<File[]>([])
  const handleStyleUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    setStyleFiles(prev => [...prev, ...files])
  }, [])

  // 一键出方案
  const [generating, setGenerating] = useState(false)
  const handleGenerate = useCallback(async () => {
    if (!currentTask) {
      setError(t('请先创建任务'))
      return
    }
    setGenerating(true)
    setError('')
    try {
      // 上传风格截图
      for (const file of styleFiles) {
        await apiCall('POST', '/style_refs', { filename: file.name, content: '' })
      }
      // 提炼风格
      await apiCall('POST', '/style_refs/distill', { task_id: currentTask.task_id })
      // 获取风格
      await apiCall('GET', `/style?task_id=${currentTask.task_id}`)
      setError(t('风格提炼完成'))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成失败'))
    } finally {
      setGenerating(false)
    }
  }, [currentTask, styleFiles])

  // 角色管理（阶段 3）
  const [characters, setCharacters] = useState<Array<{ id: string; name: string; gender: string; appearance: string; anchor?: string; portrait?: string }>>([])
  const [charName, setCharName] = useState('')
  const [charGender, setCharGender] = useState('女')
  const [charAppearance, setCharAppearance] = useState('')

  const handleCreateCharacter = useCallback(async () => {
    if (!charName.trim()) {
      setError(t('请输入角色名称'))
      return
    }
    try {
      const data = await apiCall<{ character: { id: string; name: string; gender: string; appearance: string } }>('POST', '/characters/create', {
        name: charName,
        gender: charGender,
        appearance: charAppearance,
      })
      setCharacters(prev => [...prev, data.character])
      setCharName('')
      setCharAppearance('')
    } catch (e) {
      setError(e instanceof Error ? e.message : t('创建角色失败'))
    }
  }, [charName, charGender, charAppearance])

  const handleDeleteCharacter = useCallback(async (id: string) => {
    try {
      await apiCall('POST', '/characters/delete', { id })
      setCharacters(prev => prev.filter(c => c.id !== id))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('删除角色失败'))
    }
  }, [])

  const handleGenPortrait = useCallback(async (characterId: string) => {
    try {
      await apiCall('POST', '/character/portrait', { character_id: characterId })
      setCharacters(prev => prev.map(c => c.id === characterId ? { ...c, portrait: `portrait_${characterId}.png` } : c))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成定妆照失败'))
    }
  }, [])

  const handleAutoAnchor = useCallback(async (characterId: string) => {
    try {
      await apiCall('POST', '/anchor/auto', { character_id: characterId })
      setCharacters(prev => prev.map(c => c.id === characterId ? { ...c, anchor: `anchor_${characterId}.png` } : c))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('自动定锚失败'))
    }
  }, [])

  // 分镜编辑（阶段 4）
  const [writingShots, setWritingShots] = useState(false)
  const handleWriteShots = useCallback(async () => {
    if (!currentTask) return
    setWritingShots(true)
    try {
      await apiCall('POST', '/write_shots', { task_id: currentTask.task_id })
      const data = await apiCall<{ storyboard: Array<{ index: number; desc: string }> }>('GET', `/storyboard?task_id=${currentTask.task_id}`)
      setCurrentTask(prev => prev ? { ...prev, shots: data.storyboard } : null)
      setError(t('分镜生成完成'))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成分镜失败'))
    } finally {
      setWritingShots(false)
    }
  }, [currentTask])

  // 联系表（阶段 4）
  const [showContactSheet, setShowContactSheet] = useState(false)
  const [contactImages, setContactImages] = useState<string[]>([])
  const handleShowContactSheet = useCallback(async () => {
    if (!currentTask) return
    try {
      const data = await apiCall<{ images: string[] }>('GET', `/contact_sheet?task_id=${currentTask.task_id}`)
      setContactImages(data.images)
      setShowContactSheet(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('获取联系表失败'))
    }
  }, [currentTask])

  // 出片（阶段 5）
  const [generatingVideo, setGeneratingVideo] = useState(false)
  const handleGenerateVideo = useCallback(async () => {
    if (!currentTask) return
    setGeneratingVideo(true)
    setError('')
    try {
      await apiCall('POST', '/generate', { task_id: currentTask.task_id })
      // 轮询状态
      if (!alive.current) return
      stopPolling()
      const seq = pollSeq.current
      const pollStatus = async () => {
        const statusData = await apiCall<{ task: BgVideoTask }>('GET', `/status?task_id=${currentTask.task_id}`)
        if (!alive.current || seq !== pollSeq.current) return
        setCurrentTask(statusData.task)
        if (statusData.task.status === 'completed') {
          setGeneratingVideo(false)
          setError(t('生成完成'))
        } else if (statusData.task.status === 'failed' || statusData.task.status === 'stopped') {
          setGeneratingVideo(false)
          setError(statusData.task.message)
        } else {
          pollTimer.current = setTimeout(() => {
            pollTimer.current = null
            void pollStatus()
          }, 2000)
        }
      }
      void pollStatus()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('生成失败'))
      setGeneratingVideo(false)
    }
  }, [currentTask, stopPolling])

  // 验收（阶段 5）
  const [showPreview, setShowPreview] = useState(false)
  const handlePreview = useCallback(async () => {
    if (!currentTask) return
    setShowPreview(true)
  }, [currentTask])

  return createElement(StudioSplit, {
    title: t('背景视频'),
    desc: t('上传素材 → AI 分幕 → 写分镜 → 定妆 → 出片；左边看进度与结果，右边是每阶段的参数。'),
    params: [
      error && createElement('div', { className: 'bgvideo-error' }, error),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('上传素材')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('label', { className: 'bgvideo-label' },
      t('原声（必填）'),
      createElement(FileField, { accept: 'audio/*', onPick: (files: FileList) => setAudioFile(files[0] ?? null) }),
      ),
      audioFile && createElement('span', { className: 'bgvideo-file' }, audioFile.name),
      createElement('label', { className: 'bgvideo-label' },
      t('歌词（.lrc）'),
      createElement(FileField, { accept: '.lrc,.txt', onPick: (files: FileList) => setLrcFile(files[0] ?? null) }),
      ),
      lrcFile && createElement('span', { className: 'bgvideo-file' }, lrcFile.name),
      createElement('label', { className: 'bgvideo-label' },
      t('文稿（朗诵档）'),
      createElement(FileField, { accept: '.txt,.docx,.md', onPick: (files: FileList) => setScriptFile(files[0] ?? null) }),
      ),
      scriptFile && createElement('span', { className: 'bgvideo-file' }, scriptFile.name),
      createElement('label', { className: 'bgvideo-label' },
      t('参考片（可选）'),
      createElement(FileField, { accept: 'video/*', onPick: (files: FileList) => setRefVideoFile(files[0] ?? null) }),
      ),
      refVideoFile && createElement('span', { className: 'bgvideo-file' }, refVideoFile.name),
      createElement('label', { className: 'bgvideo-label' },
      t('伴奏（可选）'),
      createElement(FileField, { accept: 'audio/*', onPick: (files: FileList) => setAccompanimentFile(files[0] ?? null) }),
      ),
      accompanimentFile && createElement('span', { className: 'bgvideo-file' }, accompanimentFile.name),
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('风格截图（可选）')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('label', { className: 'bgvideo-label' },
      t('上传风格截图'),
      createElement(FileField, { accept: 'image/*', multiple: true, label: t('选择截图'), emptyLabel: t('未选择截图'), onPick: (files: FileList) => handleStyleUpload({ target: { files } } as unknown as { target: HTMLInputElement }) }),
      ),
      styleFiles.length > 0 && createElement('div', { className: 'bgvideo-style-list' },
      styleFiles.map((f, i) =>
      createElement('span', { key: i, className: 'bgvideo-file' }, f.name)
      )
      ),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-secondary',
      onClick: handleGenerate,
      disabled: generating || !currentTask,
      }, generating ? t('生成中...') : t('一键出方案')),
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('角色管理')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('label', { className: 'bgvideo-label' },
      t('角色名称'),
      createElement('input', { type: 'text', value: charName, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCharName(e.target.value), placeholder: t('如：林薇') }),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('性别'),
      createElement('select', { value: charGender, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setCharGender(e.target.value) },
      createElement('option', { value: '女' }, t('女')),
      createElement('option', { value: '男' }, t('男')),
      ),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('外观描述'),
      createElement('input', { type: 'text', value: charAppearance, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCharAppearance(e.target.value), placeholder: t('如：长发及腰、红色连衣裙') }),
      ),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-secondary',
      onClick: handleCreateCharacter,
      disabled: !charName.trim(),
      }, t('创建角色')),
      ),
      characters.length > 0 && createElement('div', { className: 'bgvideo-char-list' },
      characters.map(char =>
      createElement('div', { key: char.id, className: 'bgvideo-char-item' },
      createElement('div', { className: 'bgvideo-char-info' },
      createElement('span', { className: 'bgvideo-char-name' }, char.name),
      createElement('span', { className: 'bgvideo-char-gender' }, t(char.gender)),
      char.appearance && createElement('span', { className: 'bgvideo-char-appearance' }, char.appearance),
      ),
      createElement('div', { className: 'bgvideo-char-actions' },
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-small',
      onClick: () => handleGenPortrait(char.id),
      disabled: !currentTask,
      }, t('定妆照')),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-small',
      onClick: () => handleAutoAnchor(char.id),
      disabled: !currentTask,
      }, t('定锚')),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-small bgvideo-btn-danger',
      onClick: () => handleDeleteCharacter(char.id),
      }, '🗑'),
      ),
      char.anchor && createElement('span', { className: 'bgvideo-char-anchor' }, t('锚图：{0}', [char.anchor])),
      )
      )
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('分镜编辑')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-secondary',
      onClick: handleWriteShots,
      disabled: writingShots || !currentTask,
      }, writingShots ? t('生成中...') : t('生成分镜')),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-secondary',
      onClick: handleShowContactSheet,
      disabled: !currentTask,
      }, t('联系表')),
      ),
      currentTask?.shots && currentTask.shots.length > 0 && createElement('div', { className: 'bgvideo-shot-list' },
      currentTask.shots.slice(0, 10).map(shot =>
      createElement('div', { key: shot.index, className: 'bgvideo-shot-item' },
      createElement('span', { className: 'bgvideo-shot-index' }, `${shot.index}`),
      createElement('span', { className: 'bgvideo-shot-desc' }, shot.desc),
      shot.chars && shot.chars.length > 0 && createElement('span', { className: 'bgvideo-shot-chars' }, shot.chars.join('、')),
      )
      ),
      currentTask.shots.length > 10 && createElement('p', { className: 'bgvideo-more' }, t('... 共 {0} 幕', [currentTask.shots.length])),
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('出片 + 验收')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-primary',
      onClick: handleGenerateVideo,
      disabled: generatingVideo || !currentTask || currentTask.status === 'generating',
      }, generatingVideo ? t('生成中...') : t('开始出片')),
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-secondary',
      onClick: handlePreview,
      disabled: !currentTask || currentTask.status !== 'completed',
      }, t('预览成片')),
      ),
      currentTask?.status === 'generating' && createElement('div', { className: 'bgvideo-progress' },
      createElement('div', { className: 'bgvideo-progress-bar' }),
      createElement('p', null, currentTask.message),
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('配置')),
      createElement('div', { className: 'bgvideo-form' },
      createElement('label', { className: 'bgvideo-label' },
      t('ASR 模型'),
      createElement('select', { value: asrModel, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setAsrModel(e.target.value) },
      createElement('option', { value: 'small' }, t('Small（快速）')),
      createElement('option', { value: 'medium' }, t('Medium（平衡）')),
      createElement('option', { value: 'large' }, t('Large（精准）')),
      ),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('场景描述'),
      createElement('input', { type: 'text', value: scene, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setScene(e.target.value), placeholder: t('如：校园、都市、古风') }),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('角色描述'),
      createElement('input', { type: 'text', value: role, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setRole(e.target.value), placeholder: t('如：青春活泼的女生') }),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('语音音色'),
      createElement('select', { value: voice, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => setVoice(e.target.value) },
      createElement('option', { value: 'xiaoxiao' }, t('晓晓（女声）')),
      createElement('option', { value: 'yunxi' }, t('云希（男声）')),
      createElement('option', { value: 'yunyang' }, t('云扬（男声）')),
      ),
      ),
      createElement('label', { className: 'bgvideo-label' },
      t('抽帧间隔（秒）'),
      createElement('input', { type: 'number', value: frameEverySec, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setFrameEverySec(Number(e.target.value)), min: 1, max: 10 }),
      ),
      createElement('label', { className: 'bgvideo-label' },
      createElement('input', { type: 'checkbox', checked: planOnly, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setPlanOnly(e.target.checked) }),
      t(' 只分幕，不生成（零成本）'),
      ),
      ),
      ),
      createElement('div', { className: 'bgvideo-actions' },
      createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-primary',
      onClick: handleStart,
      disabled: loading || !audioFile,
      }, loading ? t('处理中...') : t('开始生成背景视频')),
      currentTask && createElement('button', {
      className: 'bgvideo-btn bgvideo-btn-danger',
      onClick: handleStop,
      }, t('停止')),
      ),
    ],
    children: [
      currentTask && createElement('div', { className: 'bgvideo-status' },
      createElement('div', { className: 'bgvideo-status-header' },
      createElement('span', null, t('任务 {0}', [currentTask.task_id])),
      createElement('span', { className: `bgvideo-badge bgvideo-badge-${currentTask.status}` },
      currentTask.status === 'segmenting' ? t('分幕中') :
      currentTask.status === 'segmented' ? t('分幕完成') :
      currentTask.status === 'generating' ? t('生成中') :
      currentTask.status === 'completed' ? t('已完成') :
      currentTask.status === 'failed' ? t('失败') : t('已停止')),
      ),
      createElement('p', null, currentTask.message),
      currentTask.total && createElement('p', null, t('共 {0} 幕', [currentTask.total])),
      ),
      showContactSheet && createElement('div', { className: 'bgvideo-modal' },
      createElement('div', { className: 'bgvideo-modal-content' },
      createElement('div', { className: 'bgvideo-modal-header' },
      createElement('h4', null, t('联系表')),
      createElement('button', {
      className: 'bgvideo-modal-close',
      onClick: () => setShowContactSheet(false),
      }, '✕'),
      ),
      createElement('div', { className: 'bgvideo-contact-grid' },
      contactImages.slice(0, 20).map((img, i) =>
      createElement('div', { key: i, className: 'bgvideo-contact-item' },
      createElement('img', { src: img, alt: `Shot ${i + 1}` }),
      createElement('span', null, `${i + 1}`),
      )
      ),
      ),
      ),
      ),
      showPreview && createElement('div', { className: 'bgvideo-modal' },
      createElement('div', { className: 'bgvideo-modal-content' },
      createElement('div', { className: 'bgvideo-modal-header' },
      createElement('h4', null, t('预览成片')),
      createElement('button', {
      className: 'bgvideo-modal-close',
      onClick: () => setShowPreview(false),
      }, '✕'),
      ),
      createElement('div', { className: 'bgvideo-preview' },
      currentTask?.status === 'completed'
      ? createElement('video', { controls: true, className: 'bgvideo-video' },
      createElement('source', { src: `/agnes-studio/api/bgvideo/reqfile?task_id=${currentTask.task_id}`, type: 'video/mp4' }),
      t('您的浏览器不支持视频播放')
      )
      : createElement('p', null, t('请先完成出片')),
      ),
      ),
      ),
      currentTask?.segments && createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('分幕结果（共 {0} 幕）', [currentTask.segments.length])),
      createElement('div', { className: 'bgvideo-segments' },
      currentTask.segments.map(seg =>
      createElement('div', { key: seg.index, className: 'bgvideo-segment' },
      createElement('div', { className: 'bgvideo-segment-header' },
      createElement('span', null, t('第 {0} 幕', [seg.index])),
      createElement('span', { className: 'bgvideo-segment-time' }, `${seg.start}s - ${seg.end}s`),
      ),
      createElement('p', { className: 'bgvideo-segment-text' }, seg.text),
      )
      ),
      ),
      ),
      createElement('div', { className: 'bgvideo-section' },
      createElement('h4', null, t('历史任务')),
      tasks.length === 0
      ? createElement('p', { className: 'bgvideo-empty' }, t('暂无任务'))
      : createElement('div', { className: 'bgvideo-task-list' },
      tasks.slice(0, 5).map(task =>
      createElement('div', {
      key: task.task_id,
      className: 'bgvideo-task-item',
      onClick: () => setCurrentTask(task),
      },
      createElement('span', null, t('任务 {0}', [task.task_id])),
      createElement('span', { className: `bgvideo-badge bgvideo-badge-${task.status}` },
      task.status === 'segmented' ? t('分幕完成') :
      task.status === 'generating' ? t('生成中') :
      task.status === 'completed' ? t('已完成') :
      task.status === 'failed' ? t('失败') : t('已停止')),
      createElement('span', { className: 'bgvideo-task-time' }, new Date(task.created_at).toLocaleString()),
      )
      ),
      ),
      ),
    ],
  })
}
