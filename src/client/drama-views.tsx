/**
 * 短剧工作台的四个视图：新建任务表单 / 任务列表 / 中间主区 / 右侧详情。
 *
 * 由 drama-panel.tsx 主组件内联的 renderNewTaskForm / renderTaskList / renderCenter /
 * renderRight 搬出。搬移方式：这四段原本是组件内的箭头函数，**靠闭包**读取
 * DramaPanel 的 state 与回调；搬出后改为接收汇总对象 `v`，函数体开头把它解构成
 * 与原来同名的局部变量 —— 因此**函数体一行未改**，只是取得变量的方式从闭包
 * 变成了参数。
 *
 * 变量用一个 DramaViewVars 汇总而不是逐个传参：35 个依赖里有相当一部分被两个以上
 * 视图共用，逐个列在调用处反而更难看出它们共享了什么。
 */
import { createElement } from './react-shim.ts'
import { t } from './i18n.ts'
import { iconSvg } from './icons.ts'
import {
  type DramaTask, type DramaPreflightReport, type ReworkReason, type DramaProjectCandidate,
  type SpecItem, type NormalizeResult, type DeliveryResult,
  type CropApiResult, type InterpolateResult, type SuperResProbeResult, type SuperResolveResult,
  createDrama, importScript, getDramaStatus, stopDrama, resumeDrama, confirmDrama,
  regenerateDrama, generateAllShotVideos, mergeDrama, pollDramaStatus, saveDramaTask, listDramaTasks,
  deleteDramaTask, importExchangeFile, scenesToScriptText,
} from './drama.ts'
import { VoiceStudioSection } from './drama-audio-ui.tsx'
import { ScriptExchangeImport } from './drama-delivery-ui.tsx'
import {
  TEXT_MODELS, IMAGE_MODELS_DEFAULT, VIDEO_MODELS_DEFAULT, DURATION_OPTIONS, TERMINAL, STATUS_LABELS,
  MIMO_VOICES,
  formatTime, getStepIndex, getTaskPreview, buildModelOptions,
  renderProgressSteps, renderStatusMessage, renderTextEditor, renderReadOnlySection,
  renderAssets, renderShots, renderFinalCut, renderCompletedView,
} from './drama-renderers.tsx'

/** 四个视图共享的组件内变量与回调（搬出前它们是闭包变量）。 */
export interface DramaViewVars {
  // ── 状态 ──
  currentTask: DramaTask | null
  taskList: DramaTask[]
  prompt: string
  textModel: string
  imageModel: string
  videoModel: string
  shotDuration: number
  loading: boolean
  error: string
  editContent: string
  selectedTaskId: string | null
  merging: boolean
  ffStatus: { available: boolean; hint: string } | null
  notice: string
  finalCut: { url: string; duration: number; shots: number } | null
  /** 合成前检查报告（Host 返回的结构化结果，带镜号清单） */
  preflight: DramaPreflightReport | null
  /** 视频单价（元/秒），0 = 不估算 */
  costPerSecond: number
  /** 「包含未审镜头」显式开关，默认关 */
  includeUnreviewed: boolean
  /** 每镜当前预览的版本 id（本地状态，不写回 Host） */
  previewVersions: Record<number, string>

  // ── P0-3 项目绑定 ──
  /** 可绑定项目候选（打开下拉时才拉一次）。 */
  projects: DramaProjectCandidate[]
  bindOpen: boolean
  bindBusy: boolean
  bindMessage: string
  onToggleProjects: () => void
  onBindProject: (root: string, dir: string) => void

  // ── P0-2 首尾帧 ──
  extracting: number | null
  onExtractFrame: (shotIndex: number, at: 'first' | 'last', fromShotIndex?: number) => void

  // ── 锁面 ──
  forceReasons: Record<number, string>
  onForceReasonChange: (shotIndex: number, value: string) => void
  onForceGenerate: (shotIndex: number, reason: string) => void

  // ── P1-4 资产图 ──
  assetImages: Record<number, string>
  assetGenerating: number | null
  onGenerateAsset: (assetIndex: number) => void
  onApproveAsset: (assetIndex: number, approve: boolean) => void
  shotRefs: Record<number, string[]>

  // ── P1-4 种子 ──
  globalSeed: number | undefined
  onGlobalSeedChange: (value: number | undefined) => void
  onSeedChange: (shotIndex: number, seed: number | undefined) => void

  // ── P1-5 配音 ──
  voicing: number | null
  voiceBusy: boolean
  voiceMap: Record<string, string>
  onVoiceMapChange: (speaker: string, voice: string) => void
  onVoiceShot: (shotIndex: number) => void
  onVoiceAll: () => void
  bgmVolume: number
  onBgmVolumeChange: (value: number) => void

  // ── T2 出厂预检 2.0 / 一键归一化 ──
  /** 规格检查结果（分辨率 / 帧率 / 色彩 / 响度 / 黑场 / 冻结）。 */
  specReport: SpecItem[] | null
  /** 本次检测的对象文件名（final.mp4 / final-subbed.mp4 / final-normalized.mp4）。 */
  specFile: string | null
  specBusy: boolean
  specNote: string
  normalizing: boolean
  /** 归一化按钮的「已武装」态：第一次点只提示，第二次点才真正转码。 */
  normalizeArmed: boolean
  normalizeResult: NormalizeResult | null
  onRunSpec: () => void | Promise<void>
  onNormalize: () => void | Promise<void>
  onCancelNormalize: () => void

  // ── T3 投稿包（封面 + 发布文案）──
  delivery: DeliveryResult | null
  deliveryBusy: boolean
  onGenerateDelivery: () => void | Promise<void>
  /** 1.3.0：投稿平台多选（默认全选；id 与宿主 PUBLISH_PLATFORMS 一致）。 */
  deliveryPlatforms: string[]
  onToggleDeliveryPlatform: (id: string) => void

  // ── 1.3.0 成片增强（一版多裁 / 插帧 60fps / 超分可选）──
  cropBusy: boolean
  cropResult: CropApiResult | null
  onCrop: () => void | Promise<void>
  interpolating: boolean
  interpolateResult: InterpolateResult | null
  onInterpolate: () => void | Promise<void>
  superresProbe: SuperResProbeResult | null
  superresBusy: boolean
  superresResult: SuperResolveResult | null
  onSuperresolve: () => void | Promise<void>
  /** 成片增强操作的错误（一版多裁 / 插帧 / 超分的可读失败原因）。 */
  postError: string

  // ── 状态写入 ──
  setPrompt: (value: string) => void
  setTextModel: (value: string) => void
  setImageModel: (value: string) => void
  setVideoModel: (value: string) => void
  setShotDuration: (value: number) => void
  setLoading: (value: boolean) => void
  setError: (value: string) => void
  setEditContent: (value: string) => void
  setTaskList: (tasks: DramaTask[]) => void
  setSelectedTaskId: (id: string | null) => void
  setIncludeUnreviewed: (value: boolean) => void
  setCostPerSecond: (value: number) => void

  // ── 1.4.0 · P8 任务刷新 / 提示透传 ──
  /** 子区域改动后重新拉一次任务（配音/曲库/字幕样式/批注/质检等）。 */
  onRefreshTask: () => Promise<void> | void
  onNotice: (msg: string) => void

  // ── 动作 ──
  handleStart: () => void | Promise<void>
  handleSelectTask: (dramaId: string) => void
  handleStop: () => void | Promise<void>
  handleResume: () => void | Promise<void>
  handleDeleteTask: (dramaId: string) => void
  handleConfirmField: (field: 'story' | 'script', content: string) => void | Promise<void>
  handleRegenerateStep: (step: 'story' | 'script') => void | Promise<void>
  handleConfirmVideoShot: (shotIndex: number) => void | Promise<void>
  /** 批量生成：missing = 生成未生成 / failed = 重跑失败 / rework = 重跑需重做 */
  handleGenerateBatch: (scope: 'missing' | 'failed' | 'rework') => void | Promise<void>
  /** 逐镜审核：通过 / 退回 / 跳过 / 重置 */
  handleReviewShot: (
    shotIndex: number,
    action: 'approve' | 'rework' | 'skip' | 'reset',
    reason?: ReworkReason,
    versionId?: string,
  ) => void | Promise<void>
  /** 切换某镜预览的版本 */
  handlePreviewVersion: (shotIndex: number, versionId: string) => void
  handleMerge: (withSubtitles: boolean) => void | Promise<void>

  // ── 派生值 ──
  imgOpts: ReturnType<typeof buildModelOptions>
  vidOpts: ReturnType<typeof buildModelOptions>
}

export function renderNewTaskForm(v: DramaViewVars): unknown {
  const { setTaskList, setSelectedTaskId, error, handleStart, imageModel, imgOpts, loading, prompt, setError, setImageModel, setLoading, setPrompt, setShotDuration, setTextModel, setVideoModel, shotDuration, textModel, vidOpts, videoModel } = v

  return (
    createElement(
      'div',
      {
        style: {
          padding: '12px 16px',
          borderBottom: '1px solid var(--ag-line, rgba(32,74,150,0.15))',
          background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
        },
      },
      createElement(
        'div',
        { className: 'agnes-section-title', style: { marginBottom: '8px' } },
        t('新建短剧'),
      ),
      createElement('textarea', {
        className: 'agnes-textarea',
        value: prompt,
        onChange: (e: Event) => setPrompt((e.target as HTMLTextAreaElement).value),
        placeholder:
          t('描述你想创作的短剧内容…\n例如：一个关于失忆侦探在雨夜城市中寻找真相的悬疑故事'),
        rows: 3,
        style: { minHeight: '64px', fontSize: '13px', marginBottom: '8px' },
      }),
      createElement(
        'div',
        { className: 'agnes-input-row' },
        createElement(
          'div',
          null,
          createElement('label', {
            style: {
              fontSize: '11px',
              color: 'var(--ag-text-3, #6e80a3)',
              marginBottom: '2px',
              display: 'block',
            },
          }, t('文本模型')),
          createElement(
            'select',
            {
              className: 'agnes-select',
              value: textModel,
              onChange: (e: Event) => setTextModel((e.target as HTMLSelectElement).value),
            },
            ...TEXT_MODELS.map((m) =>
              createElement('option', { key: m.value, value: m.value }, t(m.label)),
            ),
          ),
        ),
        createElement(
          'div',
          null,
          createElement('label', {
            style: {
              fontSize: '11px',
              color: 'var(--ag-text-3, #6e80a3)',
              marginBottom: '2px',
              display: 'block',
            },
          }, t('图像模型')),
          createElement(
            'select',
            {
              className: 'agnes-select',
              value: imageModel,
              onChange: (e: Event) => setImageModel((e.target as HTMLSelectElement).value),
            },
            ...imgOpts.map((m) =>
              createElement('option', { key: m.value, value: m.value }, t(m.label)),
            ),
          ),
        ),
        createElement(
          'div',
          null,
          createElement('label', {
            style: {
              fontSize: '11px',
              color: 'var(--ag-text-3, #6e80a3)',
              marginBottom: '2px',
              display: 'block',
            },
          }, t('视频模型')),
          createElement(
            'select',
            {
              className: 'agnes-select',
              value: videoModel,
              onChange: (e: Event) => setVideoModel((e.target as HTMLSelectElement).value),
            },
            ...vidOpts.map((m) =>
              createElement('option', { key: m.value, value: m.value }, t(m.label)),
            ),
          ),
        ),
      ),
      createElement(
        'div',
        { style: { display: 'flex', alignItems: 'flex-end', gap: '8px' } },
        createElement(
          'div',
          null,
          createElement('label', {
            style: {
              fontSize: '11px',
              color: 'var(--ag-text-3, #6e80a3)',
              marginBottom: '2px',
              display: 'block',
            },
          }, t('每镜头时长(秒)')),
          createElement(
            'select',
            {
              className: 'agnes-select',
              value: String(shotDuration),
              onChange: (e: Event) =>
                setShotDuration(Number((e.target as HTMLSelectElement).value)),
              style: { width: '80px' },
            },
            ...DURATION_OPTIONS.map((d) =>
              createElement('option', { key: d, value: String(d) }, d + 's'),
            ),
          ),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-primary',
            onClick: handleStart,
            disabled: loading || !prompt.trim(),
            style: { flex: 1 },
          },
          loading ? t('启动中…') : t('开始创作'),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            onClick: () => {
              const input = document.createElement('input')
              input.type = 'file'
              input.accept = '.txt,.md,.markdown,.json'
              input.onchange = async (e: Event) => {
                const file = (e.target as HTMLInputElement).files?.[0]
                if (!file) return
                const reader = new FileReader()
                reader.onload = async (ev) => {
                  const content = ev.target?.result as string
                  if (!content) return
                  setLoading(true); setError('')
                  try {
                    const { drama_id } = await importScript({
                      script: content,
                      prompt: file.name.replace(/\.[^.]+$/, ''),
                      text_model: textModel,
                      image_model: imageModel,
                      video_model: videoModel,
                      shot_duration: shotDuration,
                    })
                    const stopPoll = pollDramaStatus(drama_id, (task) => {
                      saveDramaTask(task)
                      if (['completed', 'failed', 'stopped'].includes(task.status)) {
                        stopPoll(); void listDramaTasks().then(setTaskList)
                      }
                    }, 3000)
                    void listDramaTasks().then(setTaskList)
                    setSelectedTaskId(drama_id)
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('导入失败'))
                  } finally { setLoading(false) }
                }
                reader.readAsText(file)
              }
              input.click()
            },
            disabled: loading,
          },
          t('导入剧本'),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            onClick: () => {
              const input = document.createElement('input')
              input.type = 'file'
              input.accept = '.fountain,.fdx,.xml,.txt'
              input.onchange = async (e: Event) => {
                const file = (e.target as HTMLInputElement).files?.[0]
                if (!file) return
                const reader = new FileReader()
                reader.onload = async (ev) => {
                  const raw = String(ev.target?.result ?? '')
                  if (!raw) return
                  setLoading(true); setError('')
                  try {
                    const lower = file.name.toLowerCase()
                    const format: 'fountain' | 'fdx' = (lower.endsWith('.fdx') || lower.endsWith('.xml') || /<FinalDraft/i.test(raw.slice(0, 500))) ? 'fdx' : 'fountain'
                    const parsed = await importExchangeFile(format, raw)
                    if (!parsed.ok) { setError(parsed.error || t('导入失败')); return }
                    const script = scenesToScriptText(parsed.scenes)
                    if (!script.trim()) { setError(t('导入结果没有可用的剧本内容')); return }
                    const { drama_id } = await importScript({
                      script,
                      prompt: parsed.title || file.name.replace(/\.[^.]+$/, ''),
                      text_model: textModel,
                      image_model: imageModel,
                      video_model: videoModel,
                      shot_duration: shotDuration,
                    })
                    const stopPoll = pollDramaStatus(drama_id, (task) => {
                      saveDramaTask(task)
                      if (['completed', 'failed', 'stopped'].includes(task.status)) {
                        stopPoll(); void listDramaTasks().then(setTaskList)
                      }
                    }, 3000)
                    void listDramaTasks().then(setTaskList)
                    setSelectedTaskId(drama_id)
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('导入失败'))
                  } finally { setLoading(false) }
                }
                reader.readAsText(file)
              }
              input.click()
            },
            disabled: loading,
            title: t('读取 Fountain 剧本或 Final Draft FDX，直接进入短剧流水线'),
          },
          t('导入 Fountain/FDX'),
        ),
        error
        ? createElement(
            'div',
            {
              style: {
                marginTop: '8px',
                padding: '6px 10px',
                borderRadius: '6px',
                background: 'rgba(255,107,107,0.12)',
                color: '#ff6b6b',
                fontSize: '12px',
              },
            },
            '' + error,
          )
        : null,
    ))
  )
}

export function renderTaskList(v: DramaViewVars): unknown {
  const { handleDeleteTask, handleSelectTask, selectedTaskId, taskList } = v

  return (
    createElement(
      'div',
      { className: 'agnes-left' },
      createElement('div', { className: 'agnes-left-header' }, t('任务列表')),
      createElement(
        'div',
        { className: 'agnes-left-content' },
        taskList.length === 0
          ? createElement(
              'div',
              {
                style: {
                  textAlign: 'center',
                  padding: '20px 12px',
                  fontSize: '12px',
                  color: 'var(--ag-text-3, #6e80a3)',
                },
              },
              t('暂无任务'),
              createElement('br'),
              t('在上方输入短剧创意开始创作'),
            )
          : taskList.map((task) => {
              const isActive = selectedTaskId === task.drama_id
              const statusIcon = TERMINAL.has(task.status)
                ? task.status === 'completed'
                  ? '✅'
                  : task.status === 'failed'
                    ? '❌'
                    : '⏹'
                : '🔄'

              return createElement(
                'div',
                {
                  key: task.drama_id,
                  className: 'agnes-scene-item' + (isActive ? ' active' : ''),
                  onClick: () => handleSelectTask(task.drama_id),
                },
                createElement('div', { className: 'agnes-scene-num' }, statusIcon),
                createElement(
                  'div',
                  { className: 'agnes-scene-info' },
                  createElement('div', { className: 'agnes-scene-name' }, getTaskPreview(task)),
                  createElement(
                    'div',
                    {
                      className: 'agnes-scene-status' + (TERMINAL.has(task.status) ? ' done' : ' generating'),
                    },
                    t(STATUS_LABELS[task.status] || task.status),
                  ),
                  createElement(
                    'div',
                    {
                      style: {
                        fontSize: '10px',
                        color: 'var(--ag-text-3, #6e80a3)',
                        marginTop: '2px',
                      },
                    },
                    formatTime(task.created_at),
                  ),
                ),
                createElement(
                  'button',
                  {
                    style: {
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--ag-text-3, #6e80a3)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      padding: '2px 4px',
                      borderRadius: '4px',
                      opacity: isActive ? 1 : 0.5,
                    },
                    title: t('删除任务'),
                    onClick: (e: Event) => {
                      e.stopPropagation()
                      handleDeleteTask(task.drama_id)
                    },
                  },
                  '✕',
                ),
              )
            }),
      ),
    )
  )
}

/**
 * 项目绑定条。
 *
 * 【为什么放在所有内容最前面】绑定之后「创作文档是真相」——分镜、提示词、画幅
 * 全部改由项目目录里的 Markdown 决定。这条不显眼，用户就会以为上面那些还是
 * 插件自己生成的东西。
 */
export function renderProjectBind(v: DramaViewVars): unknown {
  const { currentTask, projects, bindOpen, bindBusy, bindMessage, onToggleProjects, onBindProject } = v
  if (!currentTask) return null

  const bound = Boolean(currentTask.project_dir)
  const hint = bindOpen && projects.length === 0 && !bindBusy
    ? t('没找到含《分镜.md》或 short-drama.json 的目录。分镜还没写的话，先在短剧项目里用 $short-drama-storyboard 生成。')
    : ''

  return createElement(
    'div',
    { className: 'agdp-bind' },
    createElement(
      'div',
      { className: 'agdp-bind-head' },
      createElement('span', { className: 'agdp-bind-label' }, t('创作项目')),
      createElement(
        'span',
        { className: bound ? 'agdp-bind-value bound' : 'agdp-bind-value' },
        bound
          ? `${currentTask.project_dir}${currentTask.aspect_ratio ? ` · ${currentTask.aspect_ratio}` : ''}`
          : t('未绑定（当前分镜是插件自己生成的临时方案）'),
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm ' + (bindOpen ? 'agnes-btn-ghost' : 'agnes-btn-secondary'),
          onClick: onToggleProjects,
          disabled: bindBusy,
        },
        bindBusy ? t('处理中…') : bindOpen ? t('收起') : bound ? t('更换项目') : t('绑定项目'),
      ),
    ),
    bound
      ? createElement(
          'div',
          { className: 'agdp-bind-hint' },
          t('已绑定：提示词、画幅与连续性锁都以项目目录里的五份 Markdown 为准，插件不再改写它们。'),
        )
      : null,
    bindOpen
      ? createElement(
          'div',
          { className: 'agdp-bind-list' },
          projects.length === 0 && !bindBusy
            ? createElement('div', { className: 'agdp-bind-hint' }, hint)
            : projects.map((p) =>
                createElement(
                  'div',
                  { key: `${p.root}::${p.dir}`, className: 'agdp-bind-item' },
                  createElement(
                    'div',
                    { className: 'agdp-bind-item-main' },
                    createElement('span', { className: 'agdp-bind-item-name' }, p.name),
                    createElement(
                      'span',
                      { className: 'agdp-bind-item-meta' },
                      p.dir + (p.aspect_ratio ? ` · ${p.aspect_ratio}` : ''),
                    ),
                  ),
                  createElement(
                    'button',
                    {
                      className: 'agnes-btn agnes-btn-sm ' + (p.has_storyboard ? 'agnes-btn-primary' : 'agnes-btn-ghost'),
                      disabled: bindBusy || !p.has_storyboard,
                      title: p.has_storyboard
                        ? t('用 {0}/分镜.md 覆盖本任务的分镜', [p.dir])
                        : t('这个目录没有《分镜.md》，先用 $short-drama-storyboard 生成'),
                      onClick: () => onBindProject(p.root, p.dir),
                    },
                    p.has_storyboard ? t('绑定') : t('缺分镜.md'),
                  ),
                ),
              ),
        )
      : null,
    bindMessage
      ? createElement(
          'div',
          { className: bindMessage.startsWith('⚠') || bindMessage.startsWith('❌') ? 'agdr-error' : 'agdp-bind-hint' },
          bindMessage,
        )
      : null,
  )
}

/**
 * 配音区：角色声线档案 / 引擎试听 / 语言字幕 / BGM 混音 / 配音先行 / 全片配音。
 *
 * 【为什么按「角色」而不是按「镜头」配】声纹要跨镜一致：同一角色在第 3 镜和
 * 第 17 镜换了音色，观众立刻听得出。所以映射的键是说话人，镜头只是取值。
 * 1.4.0 起声音相关的表单与弹窗都收在 `drama-audio-ui.tsx` 的
 * `VoiceStudioSection` 里，这里只负责挂载。
 */
export function renderVoiceSection(v: DramaViewVars): unknown {
  const { currentTask, voiceBusy, onVoiceAll } = v
  if (!currentTask) return null
  const shots = currentTask.shots || currentTask.storyboard?.shots || []
  if (shots.length === 0) return null

  return createElement(VoiceStudioSection, {
    task: currentTask,
    voiceBusy,
    onVoiceAll,
    onRefresh: v.onRefreshTask,
    onError: v.setError,
    onNotice: v.onNotice,
  })
}

export function renderCenter(v: DramaViewVars): unknown {
  const {
    currentTask, editContent, ffStatus, finalCut, handleConfirmField, handleConfirmVideoShot,
    handleGenerateBatch, handleMerge, handleRegenerateStep, handleResume, handleStop, merging, notice, error,
    setEditContent, setError, preflight, includeUnreviewed, costPerSecond, previewVersions,
    setIncludeUnreviewed, setCostPerSecond, handlePreviewVersion, handleReviewShot,
    // T2 出厂预检 / 归一化，T3 投稿包
    specReport, specFile, specBusy, specNote, normalizing, normalizeArmed, normalizeResult,
    onRunSpec, onNormalize, onCancelNormalize,
    delivery, deliveryBusy, onGenerateDelivery,
    deliveryPlatforms, onToggleDeliveryPlatform,
    // 1.3.0 成片增强
    cropBusy, cropResult, onCrop, interpolating, interpolateResult, onInterpolate,
    superresProbe, superresBusy, superresResult, onSuperresolve, postError,
  } = v

    if (!currentTask) {
      return createElement(
        'div',
        { className: 'agnes-center' },
        createElement(
          'div',
          { className: 'agnes-empty' },
          createElement('div', { className: 'agnes-empty-icon', dangerouslySetInnerHTML: { __html: iconSvg('storyboard', 22) } }),
          createElement('div', { className: 'agnes-empty-title' }, t('短剧创作工作台')),
          createElement(
            'div',
            { className: 'agnes-empty-desc' },
            t('输入创意描述，AI 将自动生成故事梗概 → 剧本 → 分镜 → 素材 → 视频的完整短剧流水线。'),
          ),
        ),
      )
    }

    const task = currentTask
    const stepIdx = getStepIndex(task)

    return createElement(
      'div',
      { className: 'agnes-center' },
      renderProgressSteps(task),
      renderStatusMessage(task),
      // 审核 / 门禁 / 合成失败的错误原来只有「新建任务」表单里显示，
      // 选中任务后点了没反应什么也看不到 —— 这里补一条可见的错误条。
      error ? createElement('div', { className: 'agdr-error agdr-error-banner' }, error) : null,
      createElement(
        'div',
        { style: { flex: 1, overflowY: 'auto', padding: '12px 16px' } },
        // 项目绑定条：绑定之后创作文档才是真相，所以它必须在所有内容之前
        renderProjectBind(v),
        // Story editor
        task.status === 'paused_story'
          ? renderTextEditor({ task, field: 'story', editContent, onEditChange: setEditContent, onConfirm: handleConfirmField, onRegenerate: handleRegenerateStep })
          : null,
        // Script editor
        task.status === 'paused_script'
          ? createElement(ScriptExchangeImport, { key: task.drama_id, dramaId: task.drama_id, onFill: setEditContent, onError: setError })
          : null,
        task.status === 'paused_script'
          ? renderTextEditor({ task, field: 'script', editContent, onEditChange: setEditContent, onConfirm: handleConfirmField, onRegenerate: handleRegenerateStep })
          : null,
        // Completed view
        task.status === 'completed' ? renderCompletedView(task) : null,
        // Read-only story
        task.story && task.status !== 'paused_story'
          ? renderReadOnlySection({ title: t('故事梗概'), content: task.edited_story || task.story })
          : null,
        // Read-only script
        task.script && task.status !== 'paused_script' && stepIdx >= 1
          ? renderReadOnlySection({ title: t('剧本'), content: task.edited_script || task.script })
          : null,
        // Shots（逐镜：版本条 + 审核按钮 + 台账）
        stepIdx >= 2 && task.status !== 'paused_story' && task.status !== 'paused_script'
          ? renderShots(task, {
              onGenerate: handleConfirmVideoShot,
              onReview: handleReviewShot,
              previews: previewVersions,
              onPreview: handlePreviewVersion,
              costPerSecond,
              onCostPerSecondChange: setCostPerSecond,
              onExtractFrame: v.onExtractFrame,
              extracting: v.extracting,
              onForceGenerate: v.onForceGenerate,
              forceReasons: v.forceReasons,
              onForceReasonChange: v.onForceReasonChange,
              shotRefs: v.shotRefs,
              onSeedChange: v.onSeedChange,
              onVoiceShot: v.onVoiceShot,
              voicing: v.voicing,
              onRefresh: v.onRefreshTask,
              onError: setError,
            })
          : null,
        // Assets
        stepIdx >= 3 && task.status !== 'paused_story' && task.status !== 'paused_script'
          ? renderAssets(task, {
              onGenerateAsset: v.onGenerateAsset,
              onApproveAsset: v.onApproveAsset,
              images: v.assetImages,
              generating: v.assetGenerating,
            })
          : null,
        // Voice（配音设置 + 全片配音）
        stepIdx >= 3 && task.status !== 'paused_story' && task.status !== 'paused_script'
          ? renderVoiceSection(v)
          : null,
        // Final cut (合成门禁 + 合成前检查报告 + 出厂预检 2.0 + 投稿包)
        renderFinalCut(task, {
          merging, finalCut, notice, preflight, includeUnreviewed,
          ffmpegMissing: ffStatus ? !ffStatus.available : false,
          ffmpegHint: ffStatus?.hint,
          onToggleIncludeUnreviewed: setIncludeUnreviewed,
          onGenerateMissing: () => handleGenerateBatch('missing'),
          onGenerateFailed: () => handleGenerateBatch('failed'),
          onGenerateRework: () => handleGenerateBatch('rework'),
          onMerge: handleMerge,
          specReport, specFile, specBusy, specNote,
          normalizing, normalizeArmed, normalizeResult,
          onRunSpec, onNormalize, onCancelNormalize,
          delivery, deliveryBusy, onGenerateDelivery,
          deliveryPlatforms, onToggleDeliveryPlatform,
          cropBusy, cropResult, onCrop, interpolating, interpolateResult, onInterpolate,
          superresProbe, superresBusy, superresResult, onSuperresolve, postError,
        }),
      ),
      // Action bar
      createElement(
        'div',
        { className: 'agnes-action-bar' },
        task.status === 'stopped'
          ? createElement('button', { className: 'agnes-btn agnes-btn-primary', onClick: handleResume }, t('恢复'))
          : null,
        !TERMINAL.has(task.status) && task.status !== 'stopped'
          ? createElement('button', { className: 'agnes-btn agnes-btn-danger', onClick: handleStop }, t('停止'))
          : null,
        task.status === 'failed'
          ? createElement('button', { className: 'agnes-btn agnes-btn-primary', onClick: handleResume }, t('重试'))
          : null,
        createElement(
          'div',
          { style: { marginLeft: 'auto', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
          t('文本: {0} · 图像: {1} · 视频: {2}', [task.text_model, task.image_model, task.video_model]),
        ),
      ),
    )
}

/**
 * 右侧参数列。
 *
 * @param v - 视图变量。
 * @param leading - 插在参数列最前面的节点（新建任务表单走这里，让「展示区 | 参数区」
 *   与生图 / 生视频页保持同一套骨架，而不是在最上面横着摊一条全宽表单）。
 */
export function renderRight(v: DramaViewVars, leading?: unknown): unknown {
  const { currentTask, imageModel, imgOpts, prompt, setImageModel, setShotDuration, setTextModel, setVideoModel, shotDuration, textModel, vidOpts, videoModel } = v

    if (!currentTask) {
      // 新建表单已经在参数列最上面了，同一组模型选择再列一遍是纯重复
      if (leading !== undefined) {
        return createElement(
          'div',
          { className: 'agnes-right' },
          createElement('div', { className: 'agnes-right-scroll' }, leading),
        )
      }
      return createElement(
        'div',
        { className: 'agnes-right' },
        createElement(
          'div',
          { className: 'agnes-right-scroll' },
          leading ?? null,
          createElement(
            'div',
            { className: 'agnes-section' },
            createElement('div', { className: 'agnes-section-title' }, t('创作设置')),
            createElement(
              'div',
              { className: 'agnes-form-group' },
              createElement('label', { className: 'agnes-form-label' }, t('文本模型')),
              createElement(
                'select',
                { className: 'agnes-form-select', value: textModel, onChange: (e: Event) => setTextModel((e.target as HTMLSelectElement).value) },
                ...TEXT_MODELS.map((m) => createElement('option', { key: m.value, value: m.value }, t(m.label))),
              ),
            ),
            createElement(
              'div',
              { className: 'agnes-form-group' },
              createElement('label', { className: 'agnes-form-label' }, t('图像模型')),
              createElement(
                'select',
                { className: 'agnes-form-select', value: imageModel, onChange: (e: Event) => setImageModel((e.target as HTMLSelectElement).value) },
                ...imgOpts.map((m) => createElement('option', { key: m.value, value: m.value }, t(m.label))),
              ),
            ),
            createElement(
              'div',
              { className: 'agnes-form-group' },
              createElement('label', { className: 'agnes-form-label' }, t('视频模型')),
              createElement(
                'select',
                { className: 'agnes-form-select', value: videoModel, onChange: (e: Event) => setVideoModel((e.target as HTMLSelectElement).value) },
                ...vidOpts.map((m) => createElement('option', { key: m.value, value: m.value }, t(m.label))),
              ),
            ),
            createElement(
              'div',
              { className: 'agnes-form-group' },
              createElement('label', { className: 'agnes-form-label' }, t('每镜头时长')),
              createElement(
                'div',
                { className: 'agnes-size-grid' },
                ...DURATION_OPTIONS.map((d) =>
                  createElement(
                    'button',
                    { key: d, className: 'agnes-size-btn' + (shotDuration === d ? ' active' : ''), onClick: () => setShotDuration(d) },
                    d + 's',
                  ),
                ),
              ),
            ),
          ),
          createElement('div', { className: 'agnes-divider' }),
          createElement(
            'div',
            { className: 'agnes-section' },
            createElement('div', { className: 'agnes-section-title' }, t('使用提示')),
            createElement(
              'div',
              { style: { fontSize: '12px', lineHeight: '1.6', color: 'var(--ag-text-2, #2a3c5e)' } },
              t('• 描述越详细，生成效果越好'),
              createElement('br'),
              t('• 可在每步暂停时编辑内容'),
              createElement('br'),
              t('• 分镜和视频可逐个生成'),
              createElement('br'),
              t('• 历史任务自动保存在本地'),
            ),
          ),
        ),
      )
    }

    const task = currentTask
    const stepIdx = getStepIndex(task)

    return createElement(
      'div',
      { className: 'agnes-right' },
      createElement(
        'div',
        { className: 'agnes-right-scroll' },
        createElement(
          'div',
          { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('任务信息')),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('状态')),
            createElement('span', { className: 'agnes-setting-value' }, t(STATUS_LABELS[task.status] || task.status)),
          ),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('创建时间')),
            createElement('span', { className: 'agnes-setting-value' }, formatTime(task.created_at)),
          ),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('镜头时长')),
            createElement('span', { className: 'agnes-setting-value' }, task.shot_duration + 's'),
          ),
          // 全局种子：留空 = 随机。写进版本快照，重跑默认沿用同一张「底牌」
          createElement(
            'div',
            { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('全局种子')),
            createElement('input', {
              className: 'agnes-input agdr-seed',
              type: 'number',
              value: v.globalSeed === undefined || v.globalSeed === null ? '' : String(v.globalSeed),
              placeholder: t('随机'),
              title: t('留空 = 每次随机；填了以后每次生成都用同一个种子（每镜可用分镜卡上的「种子」覆盖）'),
              onChange: (e: Event) => {
                const raw = (e.target as HTMLInputElement).value
                const n = Number(raw)
                v.onGlobalSeedChange(raw.trim() === '' || !Number.isFinite(n) ? undefined : Math.trunc(n))
              },
            }),
          ),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('进度')),
            createElement('span', { className: 'agnes-setting-value' }, (stepIdx + 1) + ' / 5'),
          ),
        ),
        createElement('div', { className: 'agnes-divider' }),
        createElement(
          'div',
          { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('生成详情')),
          task.storyboard?.shots
            ? createElement('div', { className: 'agnes-setting-row' },
                createElement('span', { className: 'agnes-setting-label' }, t('分镜数')),
                createElement('span', { className: 'agnes-setting-value' }, String(task.storyboard.shots.length)),
              )
            : null,
          task.assets
            ? createElement('div', { className: 'agnes-setting-row' },
                createElement('span', { className: 'agnes-setting-label' }, t('素材数')),
                createElement('span', { className: 'agnes-setting-value' }, String(task.assets.length)),
              )
            : null,
          task.video_results
            ? createElement('div', { className: 'agnes-setting-row' },
                createElement('span', { className: 'agnes-setting-label' }, t('视频数')),
                createElement('span', { className: 'agnes-setting-value' },
                  task.video_results.filter((v) => v.status === 'completed').length + ' / ' + (task.storyboard?.shots?.length || task.video_results.length),
                ),
              )
            : null,
          createElement(
            'div',
            { className: 'agnes-form-group', style: { marginTop: '8px' } },
            createElement('label', { className: 'agnes-form-label' }, t('创作提示')),
            createElement(
              'div',
              {
                style: {
                  padding: '8px',
                  borderRadius: '6px',
                  background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
                  fontSize: '12px',
                  lineHeight: '1.5',
                  color: 'var(--ag-text-2, #2a3c5e)',
                  maxHeight: '120px',
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                },
              },
              task.prompt,
            ),
          ),
        ),
        createElement('div', { className: 'agnes-divider' }),
        createElement(
          'div',
          { className: 'agnes-section' },
          createElement('div', { className: 'agnes-section-title' }, t('模型配置')),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('文本')),
            createElement('span', { className: 'agnes-setting-value', style: { fontSize: '11px' } }, task.text_model),
          ),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('图像')),
            createElement('span', { className: 'agnes-setting-value', style: { fontSize: '11px' } }, task.image_model),
          ),
          createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label' }, t('视频')),
            createElement('span', { className: 'agnes-setting-value', style: { fontSize: '11px' } }, task.video_model),
          ),
        ),
      ),
    )
}
