/**
 * 短剧工作台的渲染件：常量、格式化工具，以及 8 个纯渲染函数。
 *
 * 由 drama-panel.tsx 上半部原样切出。这些函数本来就是**模块级自由函数**（不在
 * DramaPanel 内），只接收 task / opts 参数并返回元素，因此切分不改动任何一行
 * 逻辑，只需补 export。
 *
 * 留在 drama-panel.tsx 的只有 DramaPanelProps 与主组件（状态、轮询、确认动作）。
 */
import { createElement } from './react-shim.ts'
import { t } from './i18n.ts'
import {
  type DramaTask, type DramaShot, type VideoResult, type VideoVersion, type ReviewStatus,
  type ReworkReason, type DramaPreflightReport,
  type SpecItem, type NormalizeResult, type DeliveryResult,
  type CropApiResult, type InterpolateResult, type SuperResProbeResult, type SuperResolveResult,
  PUBLISH_PLATFORM_OPTIONS,
  REWORK_REASONS, versionsOf, reviewStatusOf, previewVersion, versionMediaUrl,
  reviewCounts, ledgerTotals,
} from './drama.ts'
import { downloadViaFileActions } from './file-actions'
import { ShotReviewBox, CommentExportButton } from './drama-comments.tsx'
import { ShotAudioPanel } from './drama-audio-ui.tsx'
import { ExchangePanel, JianyingPanel, ReconPanel } from './drama-delivery-ui.tsx'

/**
 * 下载链接按钮：外观沿用原 `.agds-link` 文本链接样式（button 重置浏览器默认），
 * 点击走官方 fileActions.save（无服务/失败时 helper 内回退 anchor 下载）。
 */
function downloadLink(url: string, name: string, label: string): unknown {
  return createElement('button', {
    type: 'button',
    className: 'agds-link',
    style: { background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: 'pointer' },
    onClick: () => { void downloadViaFileActions(url, name) },
  }, label)
}

export const TEXT_MODELS: { value: string; label: string }[] = [
  { value: 'agnes-3.0-flash', label: 'Agnes 3.0 Flash (免费)' },
]

export const IMAGE_MODELS_DEFAULT: { value: string; label: string }[] = [
  { value: 'agnes-image-2.5-flash', label: 'Image 2.5 Flash (免费)' },
]

export const VIDEO_MODELS_DEFAULT: { value: string; label: string }[] = [
  { value: 'agnes-video-2.5-flash', label: 'Video 2.5 Flash (免费)' },
]

export const DURATION_OPTIONS = [3, 5, 8, 10]

/**
 * 可选的 MiMo 音色。
 *
 * 【为什么不把 anchor 的整张表搬过来】音色表属于配音引擎，短剧这边只是复用它；
 * 两处各维护一份就会出现「短剧里能选、数字人里没有」的幽灵音色。这里只列
 * `mimo_default` 加两把常用音色，其余交给宿主原样透传。
 */
export const MIMO_VOICES: { value: string; label: string }[] = [
  { value: 'mimo_default', label: '默认音色' },
  { value: 'mimo_female_1', label: '女声 · 温柔' },
  { value: 'mimo_male_1', label: '男声 · 沉稳' },
]

/** Pipeline step definitions with their associated status values. */
const STEPS: { key: string; label: string; statuses: string[] }[] = [
  { key: 'story', label: '故事梗概', statuses: ['step1', 'paused_story'] },
  { key: 'script', label: '剧本', statuses: ['paused_script'] },
  { key: 'storyboard', label: '分镜', statuses: ['step2'] },
  { key: 'assets', label: '素材', statuses: ['step3', 'paused_assets'] },
  { key: 'video', label: '视频', statuses: ['step4', 'paused_video', 'merging'] },
]

/** Terminal statuses that stop polling. */
export const TERMINAL = new Set(['completed', 'failed', 'stopped'])

/** Human-readable status labels. */
export const STATUS_LABELS: Record<string, string> = {
  started: '启动中',
  step1: '生成故事梗概…',
  paused_story: '故事梗概待确认',
  paused_script: '剧本待确认',
  step2: '生成分镜…',
  step3: '生成素材…',
  paused_assets: '素材待确认',
  step4: '生成视频…',
  paused_video: '视频生成中',
  merging: '合成中…',
  completed: '完成',
  failed: '失败',
  stopped: '已停止',
}

/** Asset category labels. */
const ASSET_CATEGORIES: Record<string, string> = {
  characters: '角色',
  scenes: '场景',
  props: '道具',
}
export function formatTime(ts: number): string {
  try {
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  } catch {
    return '--'
  }
}

export function getStepIndex(task: DramaTask): number {
  const byStatus = STEPS.findIndex((s) => s.statuses.includes(task.status))
  if (byStatus >= 0) return byStatus

  // 下面这几种状态都不在 STEPS 的 statuses 里，原先 findIndex 会返回 -1 ——
  // 于是 isActive(idx === -1) 与 isDone(idx < -1) **双双恒为假**，任务**完成**时
  // 步骤条反而显示成「一步都没走完」。
  if (task.status === 'completed') return STEPS.length   // 全部标成已完成

  // engine 在推进过程中会把 step 写成 'step1' / 'step2'（这些值在 STEPS 里有），
  // 拿它兜一层：'generating' 时也能定位到当前步。
  const byStep = STEPS.findIndex((s) => s.statuses.includes(task.step))
  if (byStep >= 0) return byStep

  return 0   // started / pending / failed / stopped：退回第一步，至少不误导
}

// ─── 制片台账的格式化 / 标签 ────────────────────────────────────────────────

/** 审核状态中文标签 */
export const REVIEW_LABELS: Record<ReviewStatus, string> = {
  pending: '待审',
  approved: '已通过',
  rework: '需重做',
  skipped: '已跳过',
}

/** 秒 → 「1 分 05 秒」/「42.3 秒」 */
export function formatDuration(seconds: number): string {
  const s = Number(seconds) || 0
  if (s <= 0) return '—'
  if (s < 60) return t('{0} 秒', [s.toFixed(1)])
  const m = Math.floor(s / 60)
  const rest = Math.round(s - m * 60)
  return t('{0} 分 {1} 秒', [m, String(rest).padStart(2, '0')])
}

/** 毫秒 → 「48 分钟」/「3 分 20 秒」/「—」 */
export function formatElapsed(ms: number): string {
  const total = Math.round((Number(ms) || 0) / 1000)
  if (total <= 0) return '—'
  if (total < 60) return t('{0} 秒', [total])
  const m = Math.floor(total / 60)
  const rest = total - m * 60
  return rest > 0 ? t('{0} 分 {1} 秒', [m, rest]) : t('{0} 分钟', [m])
}

/**
 * 成本文案。
 *
 * 单价为 0 时显示「未设单价」而不是 ¥0.00：0 是「不估算」，不是「免费」，
 * 显示成 0 会让人以为生成不要钱。
 */
export function formatCost(estCost: number, priced: boolean): string {
  if (!priced) return t('未设单价（不估算）')
  return t('估算 ¥{0}', [(Number(estCost) || 0).toFixed(2)])
}

/** 审核徽标（颜色只走 class，深浅色主题在 31 层统一定义）。 */
function reviewBadge(status: ReviewStatus, reason?: ReworkReason) {
  return createElement(
    'span',
    { className: 'agdr-badge agdr-badge-' + status },
    t(REVIEW_LABELS[status]) + (status === 'rework' && reason ? `（${t(reason)}）` : ''),
  )
}

export function getTaskPreview(task: DramaTask): string {
  const p = task.prompt || ''
  return p.length > 36 ? p.slice(0, 36) + '…' : p
}

export function buildModelOptions(
  record: Record<string, string>,
  defaults: { value: string; label: string }[],
): { value: string; label: string }[] {
  const entries = Object.entries(record)
  if (entries.length === 0) return defaults.map((d) => ({ ...d, label: t(d.label) }))
  return entries.map(([value, label]) => ({ value, label: t(label) }))
}

// ─── Sub-components ───────────────────────────────────────────────────────

/** 5-step vertical progress indicator. */
export function renderProgressSteps(task: DramaTask) {
  const currentIdx = getStepIndex(task)

  return createElement(
    'div',
    { className: 'agnes-steps' },
    ...STEPS.map((step, idx) => {
      const isActive = idx === currentIdx
      const isDone = idx < currentIdx
      const cls =
        'agnes-step' + (isActive ? ' active' : '') + (isDone ? ' done' : '')
      return createElement(
        'div',
        { key: step.key, className: cls },
        createElement(
          'div',
          { className: 'agnes-step-icon' },
          isDone ? '✓' : String(idx + 1),
        ),
        createElement('span', null, t(step.label)),
      )
    }),
  )
}

/** Status bar message area. */
export function renderStatusMessage(task: DramaTask) {
  const rawLabel = STATUS_LABELS[task.status] || task.status
  const label = t(rawLabel)
  const isActive = !TERMINAL.has(task.status)

  return createElement(
    'div',
    {
      style: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '8px 12px',
        borderRadius: '8px',
        background: isActive
          ? 'rgba(108,92,231,0.08)'
          : task.status === 'completed'
            ? 'rgba(0,206,201,0.08)'
            : 'rgba(255,107,107,0.08)',
        fontSize: '13px',
      },
    },
    createElement('span', null, label),
    task.message && task.message !== rawLabel
      ? createElement(
          'span',
          {
            style: {
              color: 'var(--ag-text-3, #6e80a3)',
              fontSize: '12px',
            },
          },
          ' — ' + task.message,
        )
      : null,
    isActive
      ? createElement('span', {
          style: {
            width: '8px',
            height: '8px',
            borderRadius: '50%',
            background: '#fdcb6e',
          },
        })
      : null,
  )
}

/** Story / script editor (textarea + action buttons). */
export function renderTextEditor(opts: {
  task: DramaTask
  field: 'story' | 'script'
  editContent: string
  onEditChange: (v: string) => void
  onConfirm: (field: 'story' | 'script', content: string) => void
  onRegenerate: (step: 'story' | 'script') => void
}) {
  const { task, field, editContent, onEditChange, onConfirm, onRegenerate } = opts
  const title = field === 'story' ? t('故事梗概') : t('剧本')
  const content = editContent || (field === 'story' ? task.story : task.script) || ''

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, title),
    createElement('textarea', {
      className: 'agnes-textarea',
      value: content,
      onChange: (e: Event) => onEditChange((e.target as HTMLTextAreaElement).value),
      rows: 10,
      style: { minHeight: '200px', fontFamily: 'monospace', fontSize: '13px', lineHeight: '1.6' },
    }),
    createElement(
      'div',
      { style: { display: 'flex', gap: '8px', marginTop: '8px', flexWrap: 'wrap' } },
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-primary',
          onClick: () => onConfirm(field, editContent || content),
        },
        t('确认并继续'),
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-secondary',
          onClick: () => onConfirm(field, editContent || content),
        },
        t('保存编辑'),
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-ghost',
          onClick: () => {
            onEditChange('')
            onRegenerate(field)
          },
        },
        t('重新生成'),
      ),
    ),
  )
}

/** Read-only text display for completed steps. */
export function renderReadOnlySection(opts: {
  title: string
  content: string
}) {
  const { title, content } = opts
  if (!content) return null

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, title),
    createElement(
      'div',
      {
        style: {
          padding: '12px',
          borderRadius: '8px',
          background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
          fontSize: '13px',
          lineHeight: '1.6',
          whiteSpace: 'pre-wrap',
          maxHeight: '300px',
          overflowY: 'auto',
        },
      },
      content,
    ),
  )
}

/** Asset cards grouped by category. */
export function renderAssets(task: DramaTask, opts?: AssetRenderOptions) {
  const assets = task.assets || []
  if (assets.length === 0) {
    return createElement(
      'div',
      { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('素材')),
      createElement(
        'div',
        { style: { color: 'var(--ag-text-3, #6e80a3)', fontSize: '13px', padding: '12px 0' } },
        t('素材生成中…'),
      ),
    )
  }

  const busy = opts?.generating ?? null

  return createElement(
    'div',
    null,
    ...Object.entries(ASSET_CATEGORIES).map(([cat, label]) => {
      const items = assets.filter((a) => a.category === cat)
      if (items.length === 0) return null
      // 组内序号 → 全局序号：按钮回调要的是 task.assets 的下标
      const indexOf = (asset: (typeof assets)[number]) => assets.indexOf(asset)
      return createElement(
        'div',
        { key: cat, className: 'agnes-section' },
        createElement('div', { className: 'agnes-section-title' }, t(label)),
        createElement(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
              gap: '8px',
            },
          },
          ...items.map((asset) => {
            const idx = indexOf(asset)
            const generating = busy === idx
            const img = opts?.images[idx] || asset.image_url || ''
            return createElement(
              'div',
              {
                key: idx,
                className: 'agnes-custom-model-item',
                style: {
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  padding: '10px',
                },
              },
              img
                ? createElement('img', {
                    src: img,
                    style: {
                      width: '100%',
                      borderRadius: '8px',
                      marginBottom: '6px',
                      aspectRatio: '1',
                      objectFit: 'cover',
                    },
                  })
                : createElement(
                    'div',
                    {
                      style: {
                        width: '100%',
                        aspectRatio: '1',
                        borderRadius: '8px',
                        marginBottom: '6px',
                        background: 'linear-gradient(135deg, rgba(108,92,231,0.1), rgba(162,155,254,0.05))',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '24px',
                      },
                    },
                    asset.status === 'generating' ? '⏳' : '🎨',
                  ),
              createElement(
                'div',
                { className: 'agnes-custom-model-name' },
                asset.name,
                asset.approved
                  ? createElement('span', { className: 'agdr-badge agdr-badge-approved', style: { marginLeft: '6px' } }, t('已通过'))
                  : null,
              ),
              createElement(
                'div',
                { className: 'agnes-custom-model-meta' },
                (asset.desc || '').slice(0, 50) +
                  (asset.desc && asset.desc.length > 50 ? '…' : ''),
              ),
              createElement(
                'div',
                { style: { marginTop: '4px' } },
                asset.status === 'pending'
                  ? createElement('span', { className: 'agnes-badge agnes-badge-generating' }, t('待生成'))
                  : asset.status === 'done'
                    ? createElement('span', { className: 'agnes-badge agnes-badge-free' }, t('完成'))
                    : asset.status === 'error'
                      ? createElement('span', { className: 'agnes-badge agnes-badge-error' }, t('失败'))
                      : createElement('span', { className: 'agnes-badge agnes-badge-generating' }, t('生成中')),
              ),
              // 生成失败的原因要说出来：只有一个「失败」徽标时，用户不知道是
              // 提示词问题还是 Key 没配
              asset.error
                ? createElement('div', { className: 'agdr-error' }, asset.error)
                : null,
              opts
                ? createElement(
                    'div',
                    { className: 'agdr-actions', style: { marginTop: '6px' } },
                    createElement(
                      'button',
                      {
                        className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                        disabled: generating,
                        title: t('用这个素材的提示词生成/重生成一张图（会产生费用）'),
                        onClick: () => opts.onGenerateAsset(idx),
                      },
                      generating ? t('生成中…') : asset.status === 'done' ? t('重生成') : t('生成资产图'),
                    ),
                    createElement(
                      'button',
                      {
                        className: 'agnes-btn agnes-btn-sm ' + (asset.approved ? 'agnes-btn-ghost' : 'agnes-btn-primary'),
                        disabled: asset.status !== 'done',
                        title: asset.status !== 'done'
                          ? t('先生成出图片才能通过')
                          : asset.approved
                            ? t('取消通过：不再作为参考图')
                            : t('通过：生成视频时把这张图作为参考图'),
                        onClick: () => opts.onApproveAsset(idx, !asset.approved),
                      },
                      asset.approved ? t('取消通过') : t('✓ 通过'),
                    ),
                  )
                : null,
            )
          }),
        ),
      )
    }),
  )
}

/** 分镜卡片的交互回调（由 drama-panel 提供）。 */
export interface ShotRenderOptions {
  /** 生成 / 重做单镜（每次都会新增一个版本） */
  onGenerate: (shotIndex: number) => void
  onReview: (
    shotIndex: number,
    action: 'approve' | 'rework' | 'skip' | 'reset',
    reason?: ReworkReason,
    versionId?: string,
  ) => void
  /** 每镜当前预览的版本 id（本地视图状态，不写回 Host） */
  previews: Record<number, string>
  onPreview: (shotIndex: number, versionId: string) => void
  /** 视频单价（元/秒），0 = 不估算 */
  costPerSecond: number
  onCostPerSecondChange: (value: number) => void

  // ── P0-2 首尾帧接力 ──
  /** 抽帧：fromShotIndex 省略时抽本镜自己的帧。 */
  onExtractFrame: (shotIndex: number, at: 'first' | 'last', fromShotIndex?: number) => void
  /** 正在抽帧的镜头号（禁用按钮，避免连点重复抽）。 */
  extracting: number | null

  // ── 锁面 ──
  /** 锁未命中时强制生成（必须填原因，宿主会校验）。 */
  onForceGenerate: (shotIndex: number, reason: string) => void
  /** 强制生成原因草稿（由面板持有，避免用 window.prompt —— 宿主里可能被拦）。 */
  forceReasons: Record<number, string>
  onForceReasonChange: (shotIndex: number, value: string) => void

  // ── P1-4 / P1-5 ──
  /** 每镜命中的已通过资产名（参考图 chips）。 */
  shotRefs: Record<number, string[]>
  /** 每镜种子覆盖。 */
  onSeedChange: (shotIndex: number, seed: number | undefined) => void
  /** 单镜配音。 */
  onVoiceShot: (shotIndex: number) => void
  /** 正在配音的镜头号。 */
  voicing: number | null
  /** 1.4.0 · 逐镜设置/批注/对比保存后刷新任务。 */
  onRefresh?: () => Promise<void> | void
  /** 1.4.0 · 可读错误透传（显示在顶部错误条）。 */
  onError?: (msg: string) => void
}

/** 资产卡片的交互回调。 */
export interface AssetRenderOptions {
  onGenerateAsset: (assetIndex: number) => void
  onApproveAsset: (assetIndex: number, approve: boolean) => void
  /** 已加载的素材图（index → data URL）。 */
  images: Record<number, string>
  generating: number | null
}

/**
 * 分镜区顶部的汇总条。
 *
 * 第一行是审核进度，第二行是花钱进度：逐镜验收时这两组数字必须同时可见，
 * 否则「还差 5 镜」和「已经抽了 31 次」会各看各的，很容易在返工里超支。
 */
export function renderReviewSummary(
  task: DramaTask,
  opts: Pick<ShotRenderOptions, 'costPerSecond' | 'onCostPerSecondChange'>,
) {
  const counts = reviewCounts(task)
  const ledger = ledgerTotals(task, opts.costPerSecond)

  return createElement(
    'div',
    { className: 'agdr-summary' },
    createElement(
      'div',
      { className: 'agdr-summary-line' },
      createElement('span', { className: 'agdr-summary-strong' }, t('已通过 {0}/{1}', [counts.approved, counts.total])),
      createElement('span', null, t(' · 需重做 {0}', [counts.rework])),
      createElement('span', null, t(' · 待审 {0}', [counts.pending])),
      counts.skipped > 0 ? createElement('span', null, t(' · 跳过 {0}', [counts.skipped])) : null,
    ),
    createElement(
      'div',
      { className: 'agdr-summary-line' },
      createElement('span', null, t('抽卡 {0} 次', [ledger.attempts])),
      createElement('span', null, ` · ${formatCost(ledger.est_cost, ledger.priced)}`),
      createElement('span', null, t(' · 累计 {0}', [formatElapsed(ledger.elapsed_ms)])),
      createElement(
        'label',
        { className: 'agdr-price-wrap', title: t('视频单价（元/秒），只用于估算成本；填 0 表示不估算') },
        createElement('span', null, t('单价 ¥/秒')),
        createElement('input', {
          className: 'agnes-input agdr-price',
          type: 'number',
          min: 0,
          step: 0.01,
          value: String(opts.costPerSecond || 0),
          onChange: (e: Event) => {
            const v = Number((e.target as HTMLInputElement).value)
            opts.onCostPerSecondChange(isFinite(v) && v > 0 ? v : 0)
          },
        }),
      ),
    ),
  )
}

/** 版本条：v1 / v2 / v3；失败版本置灰不可点，通过版本打勾。 */
function renderVersionBar(task: DramaTask, vr: VideoResult, opts: ShotRenderOptions, selectedId?: string) {
  const versions = versionsOf(vr)
  if (versions.length === 0) return null

  return createElement(
    'div',
    { className: 'agdr-versions' },
    createElement('span', { className: 'agdr-versions-label' }, t('版本')),
    ...versions.map((v: VideoVersion) => {
      const active = v.id === selectedId
      const approved = v.id === vr.approved_version_id
      const failed = v.status === 'failed'
      return createElement(
        'button',
        {
          key: v.id,
          type: 'button',
          className:
            'agdr-version-chip' +
            (active ? ' active' : '') +
            (approved ? ' approved' : '') +
            (failed ? ' failed' : ''),
          // 失败版本没有文件，点开只会得到 404；原因放在 tooltip 里
          disabled: failed,
          title: failed
            ? (v.note || t('这一版生成失败'))
            : `${v.model || t('未知模型')} · ${formatDuration(v.duration)}${v.note ? ' · ' + v.note : ''}`,
          onClick: () => opts.onPreview(vr.shot_index, v.id),
        },
        v.id + (approved ? ' ✓' : failed ? ' ✕' : ''),
      )
    }),
  )
}

/**
 * 分镜列表：每镜一张卡片。
 *
 * 卡片同时承载三件事：版本（哪一版能看）、审核（过 / 退回 / 重做）、台账（花了多少）。
 * 验收时这三件事必须一起看，拆成三块就得来回滚。
 */
export function renderShots(task: DramaTask, opts: ShotRenderOptions) {
  const shots: DramaShot[] = task.shots || task.storyboard?.shots || []
  const videoResults: VideoResult[] = task.video_results || []

  if (shots.length === 0) {
    return createElement(
      'div',
      { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, t('分镜')),
      createElement(
        'div',
        { style: { color: 'var(--ag-text-3, #6e80a3)', fontSize: '13px', padding: '12px 0' } },
        t('分镜生成中…'),
      ),
    )
  }

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement(
      'div',
      { className: 'agnes-section-title' },
      t('分镜（{0} 个镜头）', [shots.length]),
    ),
    renderReviewSummary(task, opts),
    createElement(
      'div',
      { style: { display: 'flex', justifyContent: 'flex-end', margin: '2px 0 6px' } },
      createElement(CommentExportButton, { dramaId: task.drama_id }),
    ),
    ...shots.map((shot, idx) => {
      const vr = videoResults.find((v) => v.shot_index === shot.shot_index)
      const review = reviewStatusOf(vr)
      const versions = versionsOf(vr)
      // generating = 正在花钱：所有会再次提交的按钮都必须禁用（双击 = 双扣费）
      const busy = vr?.status === 'generating'
      const pv = previewVersion(vr, opts.previews[shot.shot_index])
      const canApprove = Boolean(pv && pv.status === 'completed' && !busy)
      const previewUrl = versionMediaUrl(task.drama_id, pv) || vr?.video_url || null

      // ── 首尾帧接力：上一镜必须有「已通过」的版本 ──
      const prev = idx > 0 ? shots[idx - 1] : undefined
      const prevVr = prev ? videoResults.find((v) => v.shot_index === prev.shot_index) : undefined
      const prevApproved = Boolean(
        prev && prevVr && prevVr.review_status === 'approved' && prevVr.approved_version_id,
      )
      const carryDisabled = !prev || !prevApproved || busy || opts.extracting !== null
      const carryTitle = !prev
        ? t('这是第一镜，没有上一镜可承接')
        : !prevApproved
          ? t('上一镜（镜头 {0}）还没有「已通过」的版本，不能承接它的末帧', [prev.shot_index])
          : busy
            ? t('这一镜正在生成，等它结束再接帧')
            : t('取镜头 {0} 已通过版本的末帧，设为本镜首帧', [prev.shot_index])

      // ── 连续性锁 ──
      const lockMiss = (task.lock_misses || []).find((m) => m.shot_index === shot.shot_index)
      // 未命中的锁面翻回 LOCK-xxx：创作者要拿 ID 去《视觉设定.md》里找那一行，
      // 甩一串英文名词短语给他等于没说
      const missedIds = (lockMiss?.faces || [])
        .map((f) => {
          const i = shot.lock_faces ? shot.lock_faces.indexOf(f) : -1
          return i >= 0 && shot.lock_ids && shot.lock_ids[i] ? shot.lock_ids[i] : f
        })
      const lockIds = missedIds.length > 0 ? missedIds : (lockMiss?.lock_ids || [])

      const refs = opts.shotRefs[shot.shot_index] || []

      return createElement(
        'div',
        {
          key: idx,
          className: 'agnes-custom-model-item agdr-shot',
          style: { flexDirection: 'column', alignItems: 'stretch', padding: '12px' },
          'data-agdr-shot': String(shot.shot_index),
        },
        // 头部：镜号 + 审核徽标 + 生成状态
        createElement(
          'div',
          { className: 'agdr-shot-head' },
          createElement(
            'span',
            { className: 'agdr-shot-title' },
            t('镜头 {0}', [shot.shot_index]),
            shot.shot_id
              ? createElement('span', { className: 'agdr-shot-id' }, shot.shot_id)
              : null,
          ),
          reviewBadge(review, vr?.rework_reason),
          busy
            ? createElement('span', { className: 'agnes-badge agnes-badge-generating' }, t('生成中'))
            : vr?.status === 'completed'
              ? createElement('span', { className: 'agnes-badge agnes-badge-free' }, t('已生成'))
              : vr?.status === 'failed'
                ? createElement('span', { className: 'agnes-badge agnes-badge-error' }, t('失败'))
                : createElement('span', { className: 'agnes-badge agnes-badge-generating' }, t('未生成')),
        ),
        // 版本条
        vr ? renderVersionBar(task, vr, opts, pv?.id) : null,
        // 分镜信息
        createElement(
          'div',
          { className: 'agdr-shot-desc' },
          (shot.scene_desc || '').slice(0, 100) +
            (shot.scene_desc && shot.scene_desc.length > 100 ? '…' : ''),
        ),
        shot.camera
          ? createElement(
              'div',
              { className: 'agdr-shot-meta' },
              shot.camera + (shot.camera_movement ? ' / ' + shot.camera_movement.intent : ''),
            )
          : null,
        shot.action ? createElement('div', { className: 'agdr-shot-meta' }, shot.action) : null,
        shot.source_scene
          ? createElement(
              'div',
              { className: 'agdr-shot-meta' },
              t('来源 {0}', [shot.source_scene]) +
                (shot.duration_sec ? ` · ${shot.duration_sec}s` : '') +
                (shot.start_state ? t(' · 起点：{0}', [shot.start_state]) : ''),
            )
          : null,
        shot.dialogue ? createElement('div', { className: 'agdr-shot-dialogue' }, shot.dialogue) : null,

        // ── 参考图 chips：让人一眼看见这一镜会带上哪些资产 ──
        refs.length > 0
          ? createElement(
              'div',
              { className: 'agdr-refs' },
              createElement('span', { className: 'agdr-refs-label' }, t('参考图')),
              ...refs.map((r) =>
                createElement('span', { key: r, className: 'agdr-ref-chip' }, r),
              ),
            )
          : null,

        // ── 连续性锁未命中：红字 + 强制生成 ──
        lockMiss
          ? createElement(
              'div',
              { className: 'agdr-lock-miss' },
              createElement(
                'div',
                null,
                lockIds.length > 0
                  ? lockIds.map((id) => t('锁未命中：{0}', [id])).join('；')
                  : t('锁未命中：{0}', [(lockMiss.faces || []).join('、')]),
              ),
              createElement(
                'div',
                { className: 'agdr-lock-miss-hint' },
                t('这一镜已有的成片没带上《视觉设定.md》的锁面。仍要出新片请强制生成并写明原因。'),
              ),
              createElement(
                'div',
                { style: { display: 'flex', gap: '6px', marginTop: '6px', alignItems: 'center' } },
                createElement('input', {
                  className: 'agnes-input agdr-force-reason',
                  value: opts.forceReasons[shot.shot_index] || '',
                  placeholder: t('强制生成原因（会记录在版本上）'),
                  onChange: (e: Event) =>
                    opts.onForceReasonChange(shot.shot_index, (e.target as HTMLInputElement).value),
                }),
                createElement(
                  'button',
                  {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-danger',
                    disabled: busy || !(opts.forceReasons[shot.shot_index] || '').trim(),
                    title: t('跳过锁校验出新片；原因会写进版本记录'),
                    onClick: () =>
                      opts.onForceGenerate(shot.shot_index, (opts.forceReasons[shot.shot_index] || '').trim()),
                  },
                  t('强制生成（记录原因）'),
                ),
              ),
            )
          : null,

        // ── 首尾帧接力 ──
        createElement(
          'div',
          { className: 'agdr-frames' },
          createElement(
            'span',
            { className: 'agdr-frame-state' },
            shot.first_frame ? t('首帧 ✓ {0}', [shot.first_frame]) : t('首帧 —'),
            ' · ',
            shot.last_frame ? t('尾帧 ✓ {0}', [shot.last_frame]) : t('尾帧 —'),
          ),
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: carryDisabled,
              title: carryTitle,
              onClick: () => prev && opts.onExtractFrame(shot.shot_index, 'last', prev.shot_index),
            },
            t('承接上一镜'),
          ),
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy || opts.extracting !== null || !previewUrl,
              title: previewUrl
                ? t('从本镜当前版本抽一帧存为尾帧（供下一镜承接）')
                : t('本镜还没有视频，抽不出尾帧'),
              onClick: () => opts.onExtractFrame(shot.shot_index, 'last'),
            },
            t('存本镜尾帧'),
          ),
        ),

        // 当前预览版本的视频
        previewUrl
          ? createElement('video', {
              src: previewUrl,
              controls: true,
              className: 'agdr-video',
              'data-agdr-video': String(shot.shot_index),
            })
          : null,

        // ── D6 批注 + 版本对比（挂播放器旁，按当前预览版本显示）──
        vr
          ? createElement(ShotReviewBox, {
              task,
              vr,
              preview: pv,
              onRefresh: opts.onRefresh,
            })
          : null,

        // ── 配音 / 种子 ──
        createElement(
          'div',
          { className: 'agdr-shot-tuning' },
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: opts.voicing === shot.shot_index || !String(shot.dialogue || '').trim(),
              title: String(shot.dialogue || '').trim()
                ? (shot.voice_id ? t('给这一镜配音（音色 {0}）', [shot.voice_id]) : t('给这一镜配音'))
                : t('本镜没有台词，无法配音'),
              onClick: () => opts.onVoiceShot(shot.shot_index),
            },
            opts.voicing === shot.shot_index
              ? t('配音中…')
              : shot.audio_file
                ? (shot.voice_id ? t('已配音 · {0}', [shot.voice_id]) : t('已配音'))
                : t('配音'),
          ),
          createElement(
            'label',
            { className: 'agdr-seed-wrap', title: t('留空 = 用任务的全局种子；全局也没设就是随机') },
            createElement('span', null, t('种子')),
            createElement('input', {
              className: 'agnes-input agdr-seed',
              type: 'number',
              value: shot.seed === undefined || shot.seed === null ? '' : String(shot.seed),
              placeholder: task.global_seed !== undefined ? String(task.global_seed) : t('随机'),
              onChange: (e: Event) => {
                const raw = (e.target as HTMLInputElement).value
                const v = Number(raw)
                opts.onSeedChange(shot.shot_index, raw.trim() === '' || !Number.isFinite(v) ? undefined : Math.trunc(v))
              },
            }),
          ),
        ),

        // ── C6 / A8 逐镜说话人 · 对白滤镜 · 音效 ──
        createElement(ShotAudioPanel, {
          dramaId: task.drama_id,
          shot,
          onRefresh: opts.onRefresh,
          onError: opts.onError,
        }),

        // 台账
        vr
          ? createElement(
              'div',
              { className: 'agdr-shot-ledger' },
              // 成本按「当前单价 × 计费秒数」现算：Host 侧 est_cost 可能按旧单价算过
              t('抽卡 {0} 次', [vr.attempts || versions.length]) + ' · ' + formatCost(
                (Number(vr.billed_seconds) || 0) * (opts.costPerSecond > 0 ? opts.costPerSecond : 0),
                opts.costPerSecond > 0,
              ) + ' · ' + t('耗时 {0}', [formatElapsed(vr.elapsed_ms)]) +
                (pv?.req_mode && pv.req_mode !== 'text' ? ' · ' + (pv.req_mode === 'keyframe' ? t('首尾帧模式') : t('参考图模式')) : ''),
            )
          : null,
        // 审核 + 重做
        createElement(
          'div',
          { className: 'agdr-actions' },
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
              disabled: !canApprove,
              title: canApprove ? t('把当前预览的这一版设为通过') : t('还没有可用的视频版本'),
              onClick: () => {
                if (vr) opts.onReview(shot.shot_index, 'approve', undefined, pv?.id)
              },
            },
            t('✓ 通过'),
          ),
          createElement(
            'select',
            {
              className: 'agnes-select agdr-reason',
              disabled: busy,
              value: review === 'rework' ? (vr?.rework_reason || '') : '',
              title: t('选择退回原因（选中即记录）'),
              onChange: (e: Event) => {
                const val = (e.target as HTMLSelectElement).value
                if (!val) return
                opts.onReview(shot.shot_index, 'rework', val as ReworkReason)
              },
            },
            createElement('option', { value: '' }, t('↺ 退回原因…')),
            ...REWORK_REASONS.map((r) => createElement('option', { key: r, value: r }, t(r))),
          ),
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: busy,
              title: busy ? t('这一镜正在生成，等它结束再重做') : t('再生成一个新版本（会产生费用）'),
              onClick: () => opts.onGenerate(shot.shot_index),
            },
            busy ? t('生成中…') : versions.length > 0 ? t('重做') : t('生成视频'),
          ),
          // 手滑点错「通过」时的退路，免得只能靠重做来重置
          review !== 'pending'
            ? createElement(
                'button',
                {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  disabled: busy,
                  title: t('撤销审核结论，回到待审'),
                  onClick: () => opts.onReview(shot.shot_index, 'reset'),
                },
                t('撤销审核'),
              )
            : null,
        ),
        vr?.error ? createElement('div', { className: 'agdr-error' }, vr.error) : null,
      )
    }),
  )
}

/**
 * 合成前检查报告（成片区展示）。
 *
 * 门禁的重点是「别静默跳过」：哪些镜号通过了、哪些没通过、哪些根本没视频，
 * 必须逐条列出来，而不是合成完才发现少了两镜。
 */
export function renderPreflightReport(
  report: DramaPreflightReport,
  opts: {
    includeUnreviewed: boolean
    merging: boolean
    onToggleIncludeUnreviewed: (value: boolean) => void
  },
) {
  const blocked = report.unapproved.length > 0 && !report.include_unreviewed
  const verdict = report.ok
    ? t('可以合成')
    : blocked
      ? t('被审核门禁拦住（先审核，或显式包含未审镜头）')
      : report.included_shots.length === 0
        ? t('没有可拼接的镜头')
        : t('暂不可合成')

  const row = (label: string, value: string, cls?: string) =>
    createElement(
      'div',
      { className: 'agdr-report-row' },
      createElement('span', { className: 'agdr-report-label' }, label),
      createElement('span', { className: cls || 'agdr-report-value' }, value),
    )

  return createElement(
    'div',
    { className: 'agdr-report' + (report.ok ? ' ok' : ' blocked') },
    createElement(
      'div',
      { className: 'agdr-report-head' },
      createElement('span', null, t('合成前检查')),
      createElement('span', { className: 'agdr-report-verdict' }, verdict),
    ),
    row(
      t('镜头'),
      t('{0} 镜 · 已通过 {1} · 未通过 {2} · 缺失 {3}', [report.total_shots, report.approved.length, report.unapproved.length, report.missing.length]),
    ),
    row(
      t('时长'),
      t('{0} / 目标 {1}', [formatDuration(report.total_duration), formatDuration(report.target_duration)]) +
        t('（将拼接 {0} 镜）', [report.included_shots.length]),
    ),
    row(
      t('视频文件'),
      report.all_have_video ? t('全部有视频文件') : t('缺 {0} 镜的视频文件', [report.missing.length]),
      report.all_have_video ? 'agdr-report-value good' : 'agdr-report-value warn',
    ),
    row(t('字幕'), t('字幕条数 {0}', [report.subtitle_count])),
    report.approved.length > 0
      ? row(t('已通过'), report.approved.map((a) => t('镜头 {0}', [a.shot_index])).join('、'))
      : null,
    report.unapproved.length > 0
      ? row(
          t('未通过'),
          report.unapproved.map((u) => t('镜头 {0}（{1}）', [u.shot_index, u.note])).join('、'),
          'agdr-report-value warn',
        )
      : null,
    report.missing.length > 0
      ? row(
          t('缺失'),
          report.missing.map((m) => t('镜头 {0}（{1}）', [m.shot_index, m.note])).join('、'),
          'agdr-report-value warn',
        )
      : null,
    // 锁未命中必须进合成前报告：它是「画面可能对不上」的唯一提前预警，
    // 合成完再发现就要整条重跑
    (report.lock_misses || []).length > 0
      ? row(
          t('连续性锁'),
          (report.lock_misses || [])
            .map(
              (l) =>
                t('镜头 {0}（{1}）', [l.shot_index, l.lock_ids.length > 0 ? l.lock_ids.join('、') : l.faces.join('、')]),
            )
            .join('、'),
          'agdr-report-value warn',
        )
      : null,
    createElement(
      'label',
      {
        className: 'agdr-toggle',
        title: t('默认关闭：成片只拼审核通过的镜头'),
      },
      createElement('input', {
        type: 'checkbox',
        checked: opts.includeUnreviewed,
        disabled: opts.merging,
        onChange: (e: Event) => opts.onToggleIncludeUnreviewed((e.target as HTMLInputElement).checked),
      }),
      createElement('span', null, t('包含未审镜头')),
      opts.includeUnreviewed
        ? createElement(
            'span',
            { className: 'agdr-risk' },
            t('⚠️ 已开启：未通过 / 需重做的镜头也会进成片，请自行承担风险'),
          )
        : createElement('span', { className: 'agdr-hint' }, t('（默认只拼接「已通过」的镜头）')),
    ),
  )
}

// ─── T2 出厂预检 2.0（规格 / 响度 / 画质缺陷）───────────────────────────────

/**
 * 规格检查表。
 *
 * **三态渲染**：`skipped` → 灰「跳过」（本机缺滤镜 / 成片没音轨，不是成片的
 * 错）；`ok` → 绿「通过」；否则红「不达标」。压成两态会把「这台机器没装
 * blackdetect」画成「你的片子有黑场」，那是最误导人的一种红。
 */
export function renderSpecTable(items: SpecItem[]) {
  const passed = items.filter((i) => !i.skipped && i.ok).length;
  const bad = items.filter((i) => !i.skipped && !i.ok).length;
  const skipped = items.filter((i) => Boolean(i.skipped)).length;
  // 行内样式是**结构兜底**（flex 排布与三态颜色）：样式层由 styles/35-delivery.ts
  // 负责注册，在 lead 注册之前这几行也必须可读 —— 四个 span 裸排会挤成一团。
  return createElement(
    'div',
    { className: 'agds-spec-table' },
    ...items.map((it) => {
      const state = it.skipped ? 'skip' : it.ok ? 'ok' : 'bad';
      const color = state === 'ok' ? '#2ecc71' : state === 'bad' ? '#ff6b6b' : '#8a8a9e';
      return createElement(
        'div',
        {
          key: it.name,
          className: `agds-spec-row ${state}`,
          style: { display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap', padding: '3px 0' },
        },
        createElement('span', { className: 'agds-spec-name', style: { minWidth: '76px', fontWeight: 600 } }, it.name),
        createElement('span', { className: 'agds-spec-value' }, it.value),
        createElement('span', { className: 'agds-spec-expected', style: { color: 'var(--ag-text-3, #6e80a3)' } }, t('目标 {0}', [it.expected])),
        createElement(
          'span',
          { className: 'agds-spec-badge', style: { marginLeft: 'auto', color, fontWeight: 600, whiteSpace: 'nowrap' } },
          it.skipped ? t('跳过') : it.ok ? t('通过') : t('不达标'),
        ),
        it.skipped
          ? createElement(
              'span',
              { className: 'agds-spec-why', style: { flexBasis: '100%', fontSize: '11px', color: '#8a8a9e' } },
              it.skipped,
            )
          : null,
      );
    }),
    createElement(
      'div',
      { className: 'agds-spec-summary', style: { marginTop: '6px', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
      t('{0} 项通过 · {1} 项不达标 · {2} 项跳过', [passed, bad, skipped]) +
        (skipped > 0 ? t('（跳过 = 本机缺检测能力或成片无音轨，不算不达标）') : ''),
    ),
  );
}

/** 归一化结果：做了什么、跳了什么、警告了什么，逐条列出来。 */
function renderNormalizeResult(r: NormalizeResult) {
  return createElement(
    'div',
    { className: 'agds-norm', style: { display: 'flex', flexDirection: 'column', gap: '3px', marginTop: '4px' } },
    createElement('div', { className: 'agds-norm-ok', style: { color: '#2ecc71', fontWeight: 600, fontSize: '12px' } }, t('✅ 已生成 {0}', [r.file || 'final-normalized.mp4'])),
    ...(r.applied || []).map((a, i) =>
      createElement('div', { key: `a${i}`, className: 'agds-norm-item', style: { fontSize: '11px', color: 'var(--ag-text-2, #2a3c5e)' } }, `· ${a}`),
    ),
    ...(r.skipped || []).map((s, i) =>
      createElement('div', { key: `s${i}`, className: 'agds-norm-item skip', style: { fontSize: '11px', color: '#8a8a9e' } }, t('· 跳过 {0}：{1}', [s.item, s.reason])),
    ),
    ...(r.warnings || []).map((w, i) =>
      createElement('div', { key: `w${i}`, className: 'agds-norm-item warn', style: { fontSize: '11px', color: '#e6a23c' } }, `⚠ ${w}`),
    ),
    createElement(
      'div',
      { className: 'agds-links', style: { display: 'flex', gap: '12px', marginTop: '6px', flexWrap: 'wrap' } },
      r.url
        ? downloadLink(r.url, r.file || 'final-normalized.mp4', t('下载归一化成片'))
        : null,
      r.report_url
        ? downloadLink(r.report_url, 'spec-report.json', t('下载 spec-report.json'))
        : null,
    ),
  );
}

/**
 * 出厂预检 2.0 面板：检测按钮 + 规格表 + 一键归一化（二次点击确认）。
 *
 * 归一化是**二次转码**（重编码画质），所以按钮走两态：第一次点只是进入
 * 「已武装」状态并提示，第二次点才真正调接口 —— 宿主侧还有 confirm:true
 * 的第二道闸，两道一起保证「没人确认就不会重编码」。
 */
export function renderSpecSection(opts: {
  report: SpecItem[] | null;
  file: string | null;
  busy: boolean;
  note: string;
  normalizing: boolean;
  armed: boolean;
  result: NormalizeResult | null;
  onRun: () => void;
  onNormalize: () => void;
  onCancel: () => void;
}) {
  return createElement(
    'div',
    { className: 'agds-panel', style: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '6px' } },
    createElement(
      'div',
      { className: 'agds-head', style: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'space-between' } },
      createElement('span', { className: 'agds-title', style: { fontSize: '13px', fontWeight: 600 } }, t('出厂预检 2.0（规格 / 响度 / 画质）')),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: opts.busy || opts.normalizing,
          onClick: opts.onRun,
        },
        opts.busy ? t('检测中…（需解码整条片）') : opts.report ? t('重新检测') : t('开始检测'),
      ),
    ),
    opts.file ? createElement('div', { className: 'agds-meta', style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } }, t('检测对象：{0}', [opts.file])) : null,
    opts.report
      ? renderSpecTable(opts.report)
      : createElement(
          'div',
          { className: 'agdr-hint' },
          t('检测会解码整条成片（分辨率 / 帧率 / 色彩 / 码率 / 响度 / 黑场 / 冻结），几秒到几十秒，只读不改文件。'),
        ),
    opts.note
      ? createElement('div', { className: 'agds-note', style: { fontSize: '11px', color: 'var(--ag-text-2, #2a3c5e)' } }, opts.note)
      : null,
    createElement(
      'div',
      { className: 'agds-actions', style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      createElement(
        'button',
        {
          className: 'agnes-btn ' + (opts.armed ? 'agnes-btn-danger' : 'agnes-btn-secondary'),
          disabled: opts.busy || opts.normalizing,
          title: t('把成片二次转码到 1080p / 30fps / bt709 limited / AAC 128k'),
          onClick: opts.onNormalize,
        },
        opts.normalizing
          ? t('归一化中…（重新编码，约 1-3 分钟）')
          : opts.armed
            ? t('⚠️ 再点一次：确认重新编码')
            : t('一键归一化（1080p/30fps/bt709）'),
      ),
      opts.armed && !opts.normalizing
        ? createElement('button', { className: 'agnes-btn agnes-btn-ghost', onClick: opts.onCancel }, t('取消'))
        : null,
      createElement('span', { className: 'agdr-hint' }, t('二次转码 → final-normalized.mp4 + spec-report.json')),
    ),
    opts.result ? renderNormalizeResult(opts.result) : null,
  );
}

// ─── T3 投稿包（封面 + 发布文案）────────────────────────────────────────────

/** 平台 id → 中文名（未知 id 原样显示，不吞信息）。 */
function platformName(id: string): string {
  const name = PUBLISH_PLATFORM_OPTIONS.find((p) => p.id === id)?.name
  return name ? t(name) : id
}

/**
 * 投稿包面板：一键生成 → 封面预览 + 文案 + 下载。
 *
 * 所有失败都以 warning 逐条呈现（封面缺字、文案降级…）—— 这一屏的规则是
 * **不许静默**：宁可多一条黄字，也不留一张没字的封面让人以为标题丢了。
 */
export function renderDeliverySection(opts: {
  delivery: DeliveryResult | null;
  busy: boolean;
  onGenerate: () => void;
  /** 1.3.0：勾选的投稿平台 id（默认全选；空数组时按钮禁用并提示）。 */
  platforms: string[];
  onTogglePlatform: (id: string) => void;
}) {
  const d = opts.delivery;
  const selected = opts.platforms || [];
  return createElement(
    'div',
    { className: 'agds-panel', style: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '6px' } },
    createElement(
      'div',
      { className: 'agds-head', style: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'space-between' } },
      createElement('span', { className: 'agds-title', style: { fontSize: '13px', fontWeight: 600 } }, t('投稿包（封面 + 发布文案）')),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
          disabled: opts.busy || selected.length === 0,
          onClick: opts.onGenerate,
          title: selected.length === 0
            ? t('至少选择一个投稿平台')
            : t('会调用图像模型生成 2 张封面、文本模型写文案（产生费用）'),
        },
        opts.busy ? t('生成中…（约 1 分钟）') : t('一键生成投稿包'),
      ),
    ),
    createElement(
      'div',
      { className: 'agdr-hint' },
      t('封面用 cover-engine 提示词链路生成 2 张（9:16 / 16:9），标题由 ffmpeg drawtext 后期叠字；') +
        t('文案走文本模型，模型不可用时自动降级为模板（分集名 + 剧本前 N 字），不阻塞。'),
    ),
    // 1.3.0：平台多选 —— 默认全选，生成时把所选 id 数组交给宿主；不选不让点，
    // 避免「空数组=宿主按全部生成」和界面显示不一致。
    createElement(
      'div',
      { className: 'agds-platforms', style: { display: 'flex', flexWrap: 'wrap', gap: '6px 10px', alignItems: 'center', fontSize: '11px' } },
      createElement(
        'span',
        { style: { color: 'var(--ag-text-3, #6e80a3)' } },
        t('投稿平台（已选 {0}/{1}）：', [selected.length, PUBLISH_PLATFORM_OPTIONS.length]),
      ),
      ...PUBLISH_PLATFORM_OPTIONS.map((p) =>
        createElement(
          'label',
          { key: p.id, style: { display: 'inline-flex', alignItems: 'center', gap: '3px', cursor: 'pointer' } },
          createElement('input', {
            type: 'checkbox',
            checked: selected.includes(p.id),
            onChange: () => { opts.onTogglePlatform(p.id) },
          }),
          t(p.name),
        ),
      ),
      selected.length === 0
        ? createElement('span', { style: { color: '#ff6b6b' } }, t('至少选一个平台'))
        : null,
    ),
    ...(d?.warnings || []).map((w, i) =>
      createElement(
        'div',
        { key: `w${i}`, className: 'agds-warn', style: { color: '#e6a23c', fontSize: '11px', lineHeight: '1.5' } },
        `⚠ ${w}`,
      ),
    ),
    d && d.covers && d.covers.length > 0
      ? createElement(
          'div',
          { className: 'agds-covers', style: { display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '8px' } },
          ...d.covers.map((c) =>
            createElement(
              'div',
              { key: c.name, className: 'agds-cover', style: { display: 'flex', flexDirection: 'column', gap: '4px', width: '168px' } },
              createElement('img', {
                src: c.url,
                alt: c.name,
                className: 'agds-cover-img',
                style: { width: '100%', borderRadius: '8px', background: '#000', display: 'block' },
              }),
              createElement(
                'div',
                { className: 'agds-cover-meta', style: { display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
                createElement('span', null, c.name),
                downloadLink(c.url, c.name, t('下载')),
              ),
              createElement(
                'div',
                { className: c.title_drawn ? 'agds-cover-flag' : 'agds-cover-flag warn', style: { fontSize: '11px', color: c.title_drawn ? '#2ecc71' : '#e6a23c' } },
                c.title_drawn ? t('标题已叠字') : t('标题未叠字（原因见上方 ⚠）'),
              ),
            ),
          ),
        )
      : null,
    d?.copy
      ? createElement(
          'div',
          { className: 'agds-copy', style: { marginTop: '10px', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--ag-line, rgba(32,74,150,0.15))', background: 'var(--ag-surface-2, rgba(255,255,255,0.55))' } },
          createElement(
            'div',
            { className: 'agds-copy-head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600 } },
            createElement(
              'span',
              null,
              t('发布文案（{0}）', [d.copy.source === 'model' ? t('文本模型') : t('模板降级')]),
            ),
            createElement(
              'span',
              { style: { display: 'inline-flex', gap: '10px', flexWrap: 'wrap' } },
              downloadLink(d.copy.url, d.copy.file, t('下载 publish-copy.txt')),
              d.copy_json?.url
                ? downloadLink(d.copy_json.url, d.copy_json.file || 'publish-copy.json', t('下载 publish-copy.json'))
                : null,
            ),
          ),
          createElement(
            'div',
            { className: 'agds-copy-label', style: { marginTop: '8px', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
            t('标题候选'),
          ),
          createElement(
            'ol',
            { className: 'agds-ol', style: { margin: '4px 0 0', paddingLeft: '18px', fontSize: '12px', lineHeight: '1.7' } },
            ...d.copy.titles.map((t, i) => createElement('li', { key: i }, t)),
          ),
          createElement(
            'div',
            { className: 'agds-copy-label', style: { marginTop: '8px', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
            t('简介'),
          ),
          createElement(
            'div',
            { className: 'agds-copy-summary', style: { marginTop: '2px', fontSize: '12px', lineHeight: '1.6', whiteSpace: 'pre-wrap' } },
            d.copy.summary || t('（空）'),
          ),
          createElement(
            'div',
            { className: 'agds-copy-label', style: { marginTop: '8px', fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)' } },
            t('话题标签'),
          ),
          createElement(
            'div',
            { className: 'agds-copy-tags', style: { marginTop: '2px', fontSize: '12px', color: '#2f6fed', lineHeight: '1.6' } },
            d.copy.hashtags.join(' ') || t('（空）'),
          ),
        )
      : null,
    // 1.3.0：分平台文案（勾选了哪些平台就显示哪些；数量 + 名称写清楚）
    d && Array.isArray(d.platforms) && d.platforms.length > 0
      ? createElement(
          'div',
          {
            className: 'agds-platform-copy',
            style: {
              marginTop: '10px', padding: '8px 10px', borderRadius: '8px',
              border: '1px solid var(--ag-line, rgba(32,74,150,0.15))',
              background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
            },
          },
          createElement(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600, flexWrap: 'wrap' } },
            createElement('span', null,
              t('分平台文案（{0} 个平台：{1}）', [d.platforms.length, d.platforms.map((p) => platformName(p.platform)).join('、')])),
          ),
          ...d.platforms.map((pc) =>
            createElement(
              'div',
              {
                key: pc.platform,
                style: { marginTop: '8px', paddingTop: '6px', borderTop: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' },
              },
              createElement('div', { style: { fontSize: '12px', fontWeight: 600 } },
                t('{0} · {1}', [platformName(pc.platform), pc.title || t('（无标题）')])),
              pc.description
                ? createElement('div', { style: { fontSize: '12px', lineHeight: '1.6', whiteSpace: 'pre-wrap' } }, pc.description)
                : null,
              pc.tags && pc.tags.length > 0
                ? createElement('div', { style: { fontSize: '12px', color: '#2f6fed', lineHeight: '1.6' } }, pc.tags.join(' '))
                : null,
              pc.notes && pc.notes.length > 0
                ? createElement('div', { style: { fontSize: '11px', color: '#e6a23c', lineHeight: '1.5' } }, pc.notes.join('；'))
                : null,
            ),
          ),
        )
      : null,
    d && (d.covers || []).length === 0 && !d.copy && d.ok === false
      ? createElement('div', { className: 'agds-warn' }, d.error || t('投稿包生成失败'))
      : null,
  );
}

// ─── 1.3.0 成片增强（一版多裁 / 插帧 60fps / 超分可选组件）──────────────────

/**
 * 成片增强操作区。
 *
 * 三条能力的诚实边界：
 *  - 一版多裁 / 插帧：真跑 ffmpeg，耗时较长，按钮必须有 busy 态与可读失败原因；
 *  - 超分：本机可选组件（realesrgan-ncnn-vulkan），探测不可用时按钮禁用并显示
 *    宿主给的原因；即使可用也只支持单张图片 —— 短剧成片是视频，点击会提示
 *    「不伪造视频超分」，而不是假装成功。
 */
export function renderPostSection(opts: {
  finalCut: { url: string; duration: number; shots: number } | null;
  cropBusy: boolean;
  cropResult: CropApiResult | null;
  onCrop: () => void;
  interpolating: boolean;
  interpolateResult: InterpolateResult | null;
  onInterpolate: () => void;
  superresProbe: SuperResProbeResult | null;
  superresBusy: boolean;
  superresResult: SuperResolveResult | null;
  onSuperresolve: () => void;
  error: string;
}) {
  const url = opts.finalCut?.url || '';
  const cropOutputs = opts.cropResult?.outputs || opts.cropResult?.report?.outputs || [];
  const probe = opts.superresProbe;
  const probeReady = probe !== null && probe.available === true;
  const probeText = probe === null
    ? t('正在探测本机超分组件…')
    : probeReady
      ? t('✅ 超分组件可用：{0}（可选组件，仅支持单张图片）', [probe.binary || probe.variant || 'realesrgan-ncnn-vulkan'])
      : t('⚪ 超分不可用（可选组件）：{0}', [probe.reason || probe.error || t('未检测到 realesrgan-ncnn-vulkan 或本机无 GPU')]);

  return createElement(
    'div',
    { className: 'agds-panel agds-post', style: { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '6px' } },
    createElement(
      'div',
      { className: 'agds-head', style: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'space-between' } },
      createElement('span', { className: 'agds-title', style: { fontSize: '13px', fontWeight: 600 } }, t('成片增强（一版多裁 / 插帧 60fps / 超分可选）')),
    ),
    createElement(
      'div',
      { className: 'agdr-hint' },
      t('一版多裁按 8 个平台规格输出 crop-<平台>.mp4 到成片同目录 crops/；插帧输出 final-60fps.mp4；') +
        t('超分是本机可选组件（不下载不安装），仅支持单张图片。'),
    ),
    createElement(
      'div',
      { className: 'agds-actions', style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: !url || opts.cropBusy,
          title: url ? t('把成片按抖音/快手/视频号/小红书/B站/YouTube/Shorts/方形 8 个规格裁剪或补边') : t('先合成成片，再做一版多裁'),
          onClick: opts.onCrop,
        },
        opts.cropBusy ? t('裁切中…（多平台转码）') : t('一版多裁（8 平台）'),
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: !url || opts.interpolating,
          title: url ? t('光流插帧到 60fps（minterpolate，计算较慢）') : t('先合成成片，再插帧 60fps'),
          onClick: opts.onInterpolate,
        },
        opts.interpolating ? t('插帧中…（光流计算，较慢）') : t('插帧 60fps'),
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: !url || opts.superresBusy || !probeReady,
          title: probeReady
            ? (url ? t('对图片成片超分放大 2 倍（当前成片是视频时会提示不支持）') : t('先合成成片'))
            : (probe?.reason || probe?.error || t('超分可选组件不可用')),
          onClick: opts.onSuperresolve,
        },
        opts.superresBusy ? t('超分中…') : t('超分 ×2（可选）'),
      ),
    ),
    createElement(
      'div',
      {
        className: probeReady ? 'agds-probe ok' : 'agds-probe',
        style: { fontSize: '11px', lineHeight: '1.5', color: probeReady ? '#2ecc71' : 'var(--ag-text-3, #6e80a3)' },
      },
      probeText,
    ),
    opts.error
      ? createElement('div', { className: 'agds-warn', style: { color: '#ff6b6b', fontSize: '11px', lineHeight: '1.5' } }, opts.error)
      : null,
    opts.cropResult
      ? createElement(
          'div',
          { className: 'agds-crops', style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px' } },
          createElement(
            'div',
            { style: { color: opts.cropResult.ok ? '#2ecc71' : '#ff6b6b', fontWeight: 600 } },
            opts.cropResult.ok
              ? t('一版多裁：{0} 个平台输出成功（{1}）', [cropOutputs.filter((o) => o.ok).length, opts.cropResult.report?.outDir || 'crops/'])
              : t('一版多裁失败：{0}', [opts.cropResult.error || t('未知原因')]),
          ),
          ...cropOutputs.map((o) =>
            createElement(
              'div',
              { key: `crop-${o.id}`, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
              createElement('span', null, `${o.ok ? '✅' : '❌'} ${o.name || o.id}${o.ok ? `（${o.width}×${o.height}${o.mode ? ` · ${o.mode}` : ''}）` : ''}`),
              o.ok && o.url ? downloadLink(o.url, o.file || `crop-${o.id}.mp4`, t('下载 {0}', [o.file || `crop-${o.id}.mp4`])) : null,
              !o.ok && o.error
                ? createElement('span', { style: { color: '#ff6b6b' } }, o.error)
                : null,
            ),
          ),
          ...(opts.cropResult.report?.warnings || []).map((w, i) =>
            createElement('div', { key: `cw${i}`, style: { color: '#e6a23c' } }, `⚠ ${w}`),
          ),
        )
      : null,
    opts.interpolateResult
      ? createElement(
          'div',
          { className: 'agds-interpolate', style: { fontSize: '11px', lineHeight: '1.5' } },
          opts.interpolateResult.ok
            ? createElement(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
                createElement('span', { style: { color: '#2ecc71', fontWeight: 600 } },
                  t('✅ 插帧完成 → {0}', [opts.interpolateResult.file || 'final-60fps.mp4']) +
                    (typeof opts.interpolateResult.outputFps === 'number'
                      ? t('（输出帧率 {0} fps）', [opts.interpolateResult.outputFps])
                      : t('（输出帧率未探测到）'))),
                opts.interpolateResult.url
                  ? downloadLink(opts.interpolateResult.url, opts.interpolateResult.file || 'final-60fps.mp4', t('下载插帧成片'))
                  : null,
              )
            : createElement('div', { style: { color: '#ff6b6b' } },
                t('插帧失败：{0}', [opts.interpolateResult.error || t('未知原因')])),
        )
      : null,
    opts.superresResult
      ? createElement(
          'div',
          { className: 'agds-superres', style: { fontSize: '11px', lineHeight: '1.5' } },
          opts.superresResult.ok
            ? createElement(
                'div',
                { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
                createElement('span', { style: { color: '#2ecc71', fontWeight: 600 } }, t('✅ 超分完成 → {0}', [opts.superresResult.file || t('超分图片')])),
                opts.superresResult.url
                  ? downloadLink(opts.superresResult.url, opts.superresResult.file || 'superres.png', t('下载超分图片'))
                  : null,
              )
            : createElement('div', { style: { color: '#ff6b6b' } },
                t('{0}：{1}', [opts.superresResult.unavailable ? t('超分组件不可用') : t('超分失败'), opts.superresResult.error || t('未知原因')])),
        )
      : null,
  );
}

/**
 * 成片区：按范围生成 → 合成前检查 → 合成成片（可烧字幕）→ 预览/下载。
 * 只在已经有分镜、且不在早期步骤时出现。
 */
export function renderFinalCut(
  task: DramaTask,
  opts: {
    merging: boolean
    finalCut: { url: string; duration: number; shots: number } | null
    notice: string
    preflight: DramaPreflightReport | null
    includeUnreviewed: boolean
    onToggleIncludeUnreviewed: (value: boolean) => void
    ffmpegMissing?: boolean
    ffmpegHint?: string
    onGenerateMissing: () => void
    onGenerateFailed: () => void
    onGenerateRework: () => void
    onMerge: (withSubtitles: boolean) => void
    // ── T2 出厂预检 2.0 / 一键归一化 ──
    specReport: SpecItem[] | null
    specFile: string | null
    specBusy: boolean
    specNote: string
    normalizing: boolean
    normalizeArmed: boolean
    normalizeResult: NormalizeResult | null
    onRunSpec: () => void
    onNormalize: () => void
    onCancelNormalize: () => void
    // ── T3 投稿包 ──
    delivery: DeliveryResult | null
    deliveryBusy: boolean
    onGenerateDelivery: () => void
    // ── 1.3.0 成片增强（一版多裁 / 插帧 60fps / 超分可选）──
    cropBusy: boolean
    cropResult: CropApiResult | null
    onCrop: () => void
    interpolating: boolean
    interpolateResult: InterpolateResult | null
    onInterpolate: () => void
    superresProbe: SuperResProbeResult | null
    superresBusy: boolean
    superresResult: SuperResolveResult | null
    onSuperresolve: () => void
    postError: string
    // ── 1.3.0 投稿平台多选 ──
    deliveryPlatforms: string[]
    onToggleDeliveryPlatform: (id: string) => void
  },
) {
  const results = task.video_results || []
  if (results.length === 0) return null

  const counts = reviewCounts(task)
  const done = results.filter((v) => v.status === 'completed').length
  const failed = results.filter((v) => v.status === 'failed').length
  const pending = results.filter((v) => v.status === 'pending').length
  const generating = results.some((v) => v.status === 'generating')
  const canMerge = !opts.merging && Boolean(opts.preflight && opts.preflight.ok)
  const notStarted = done === 0 && !generating

  return createElement(
    'div',
    { className: 'agnes-section' },
    // 高亮卡片：让"下一步做什么"一眼可见
    createElement(
      'div',
      { className: `agdp-next${notStarted ? ' primary' : ''}` },
      createElement(
        'div',
        { className: 'agdp-next-head' },
        createElement('span', { className: 'agdp-next-icon' }, notStarted ? '👉' : generating ? '⏳' : '✅'),
        createElement(
          'div',
          null,
          createElement(
            'div',
            { className: 'agdp-next-title' },
            notStarted
              ? t('下一步：生成镜头视频')
              : generating
                ? t('镜头生成中…')
                : pending > 0
                  ? t('还有 {0} 镜没生成', [pending])
                  : failed > 0
                    ? t('有 {0} 镜生成失败', [failed])
                    : counts.rework > 0
                      ? t('有 {0} 镜需要重做', [counts.rework])
                      : t('镜头已就绪，可以合成成片'),
          ),
          createElement(
            'div',
            { className: 'agdp-next-sub' },
            t('镜头进度：{0}/{1} 已生成', [done, results.length]) +
              t(' · 已通过 {0}/{1}', [counts.approved, counts.total]) +
              (failed > 0 ? t(' · {0} 个失败', [failed]) : '') +
              (generating ? t(' · 生成中…') : ''),
          ),
        ),
      ),

      opts.ffmpegMissing
        ? createElement(
            'div',
            { className: 'agdp-warn' },
            t('未检测到 ffmpeg，无法合成成片。') + (opts.ffmpegHint || t('请先安装 ffmpeg。')),
          )
        : null,

      // 批量按钮按「要补哪一批」拆开：已通过的镜头在三种范围里都会被引擎跳过
      createElement(
        'div',
        { className: 'agdp-next-actions' },
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-primary',
            disabled: generating || pending === 0,
            title: t('只生成从来没生成过的镜头'),
            onClick: opts.onGenerateMissing,
          },
          generating ? t('正在生成镜头…') : t('生成未生成{0}', [pending > 0 ? ` (${pending})` : '']),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            disabled: generating || failed === 0,
            title: t('只重跑生成失败的镜头'),
            onClick: opts.onGenerateFailed,
          },
          t('重跑失败{0}', [failed > 0 ? ` (${failed})` : '']),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            disabled: generating || counts.rework === 0,
            title: t('只重跑被退回的镜头'),
            onClick: opts.onGenerateRework,
          },
          t('重跑需重做{0}', [counts.rework > 0 ? ` (${counts.rework})` : '']),
        ),
      ),
      createElement(
        'div',
        { className: 'agdp-next-actions' },
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            disabled: !canMerge,
            title: canMerge ? t('只拼接「已通过」的镜头') : t('先看下方合成前检查报告'),
            onClick: () => opts.onMerge(false),
          },
          opts.merging ? t('合成中…') : t('合成成片'),
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-ghost',
            disabled: !canMerge,
            onClick: () => opts.onMerge(true),
          },
          opts.merging ? t('合成中…') : t('合成并烧字幕'),
        ),
      ),
    ),
    opts.preflight
      ? renderPreflightReport(opts.preflight, {
          includeUnreviewed: opts.includeUnreviewed,
          merging: opts.merging,
          onToggleIncludeUnreviewed: opts.onToggleIncludeUnreviewed,
        })
      : null,
    // T2：出厂预检 2.0 紧跟合成前检查 —— 门禁看「镜头齐不齐」，它看「成片合不合格」
    renderSpecSection({
      report: opts.specReport,
      file: opts.specFile,
      busy: opts.specBusy,
      note: opts.specNote,
      normalizing: opts.normalizing,
      armed: opts.normalizeArmed,
      result: opts.normalizeResult,
      onRun: opts.onRunSpec,
      onNormalize: opts.onNormalize,
      onCancel: opts.onCancelNormalize,
    }),
    opts.notice
      ? createElement(
          'div',
          { style: { marginTop: '8px', fontSize: '12px', color: '#2ecc71' } },
          opts.notice,
        )
      : null,
    opts.finalCut
      ? createElement(
          'div',
          { style: { marginTop: '12px' } },
          createElement('video', {
            src: opts.finalCut.url,
            controls: true,
            style: { width: '100%', borderRadius: '10px', background: '#000' },
          }),
          createElement(
            'div',
            { style: { display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px' } },
            createElement(
              'button',
              {
                className: 'agnes-btn agnes-btn-sm',
                style: { textDecoration: 'none' },
                title: t('下载短剧成片（走官方文件服务，无服务时回退浏览器下载）'),
                onClick: () => {
                  // 闭包里 TS 不再保留 opts.finalCut 的非空收窄，再判一次空
                  const finalUrl = opts.finalCut?.url
                  if (finalUrl) void downloadViaFileActions(finalUrl, `短剧成片-${task.drama_id}.mp4`)
                },
              },
              t('下载成片'),
            ),
            createElement(
              'span',
              { style: { fontSize: '11px', color: 'var(--ag-text-3, #8a8a9e)' } },
              t('{0} 镜 · {1} 秒', [opts.finalCut.shots, Number(opts.finalCut.duration || 0).toFixed(1)]),
            ),
          ),
        )
      : null,
    // 1.3.0：成片增强（一版多裁 / 插帧 / 超分可选）紧跟在成片预览之后
    renderPostSection({
      finalCut: opts.finalCut,
      cropBusy: opts.cropBusy,
      cropResult: opts.cropResult,
      onCrop: opts.onCrop,
      interpolating: opts.interpolating,
      interpolateResult: opts.interpolateResult,
      onInterpolate: opts.onInterpolate,
      superresProbe: opts.superresProbe,
      superresBusy: opts.superresBusy,
      superresResult: opts.superresResult,
      onSuperresolve: opts.onSuperresolve,
      error: opts.postError,
    }),
    // T3：投稿包放在最后 —— 它是「合成之后」的动作，顺序本身就是使用说明
    renderDeliverySection({
      delivery: opts.delivery,
      busy: opts.deliveryBusy,
      onGenerate: opts.onGenerateDelivery,
      platforms: opts.deliveryPlatforms,
      onTogglePlatform: opts.onToggleDeliveryPlatform,
    }),
    // 1.4.0 · E4 成片质检（只给建议）→ E3 可编辑工程导出 → D8 交换导出
    createElement(ReconPanel, { task }),
    createElement(JianyingPanel, { task }),
    createElement(ExchangePanel, { task }),
  )
}

/** Completed status view with summary. */
export function renderCompletedView(task: DramaTask) {
  const shots: DramaShot[] = task.shots || task.storyboard?.shots || []
  const videoResults: VideoResult[] = task.video_results || []
  const completedVideos = videoResults.filter((v) => v.status === 'completed')

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement(
      'div',
      {
        style: {
          padding: '16px',
          borderRadius: '10px',
          background: 'rgba(0,206,201,0.08)',
          border: '1px solid rgba(0,206,201,0.2)',
          textAlign: 'center',
        },
      },
      createElement('div', { style: { fontSize: '32px', marginBottom: '8px' } }, '🎉'),
      createElement(
        'div',
        { style: { fontSize: '16px', fontWeight: 600, marginBottom: '4px' } },
        t('短剧制作完成！'),
      ),
      createElement(
        'div',
        {
          style: {
            fontSize: '13px',
            color: 'var(--ag-text-3, #6e80a3)',
          },
        },
        t('{0} 个镜头 · {1} 个视频', [shots.length, completedVideos.length]),
      ),
    ),
    // Show all completed videos
    completedVideos.length > 0
      ? createElement(
          'div',
          { className: 'agnes-section', style: { marginTop: '12px' } },
          createElement('div', { className: 'agnes-section-title' }, t('视频预览')),
          ...completedVideos.map((vr) =>
            vr.video_url
              ? createElement(
                  'div',
                  { key: vr.shot_index, style: { marginBottom: '8px' } },
                  createElement(
                    'div',
                    {
                      style: {
                        fontSize: '12px',
                        fontWeight: 500,
                        marginBottom: '4px',
                        color: 'var(--ag-text-2, #2a3c5e)',
                      },
                    },
                    t('镜头 {0}', [vr.shot_index]),
                  ),
                  createElement('video', {
                    src: vr.video_url,
                    controls: true,
                    style: { width: '100%', borderRadius: '8px' },
                  }),
                )
              : null,
          ),
        )
      : null,
  )
}

// ─── Main Component ───────────────────────────────────────────────────────
