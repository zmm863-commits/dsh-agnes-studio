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
import {
  type DramaTask, type DramaShot, type VideoResult, type VideoVersion, type ReviewStatus,
  type ReworkReason, type DramaPreflightReport,
  REWORK_REASONS, versionsOf, reviewStatusOf, previewVersion, versionMediaUrl,
  reviewCounts, ledgerTotals,
} from './drama.ts'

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
  if (s < 60) return s.toFixed(1) + ' 秒'
  const m = Math.floor(s / 60)
  const rest = Math.round(s - m * 60)
  return `${m} 分 ${String(rest).padStart(2, '0')} 秒`
}

/** 毫秒 → 「48 分钟」/「3 分 20 秒」/「—」 */
export function formatElapsed(ms: number): string {
  const total = Math.round((Number(ms) || 0) / 1000)
  if (total <= 0) return '—'
  if (total < 60) return `${total} 秒`
  const m = Math.floor(total / 60)
  const rest = total - m * 60
  return rest > 0 ? `${m} 分 ${rest} 秒` : `${m} 分钟`
}

/**
 * 成本文案。
 *
 * 单价为 0 时显示「未设单价」而不是 ¥0.00：0 是「不估算」，不是「免费」，
 * 显示成 0 会让人以为生成不要钱。
 */
export function formatCost(estCost: number, priced: boolean): string {
  if (!priced) return '未设单价（不估算）'
  return '估算 ¥' + (Number(estCost) || 0).toFixed(2)
}

/** 审核徽标（颜色只走 class，深浅色主题在 31 层统一定义）。 */
function reviewBadge(status: ReviewStatus, reason?: ReworkReason) {
  return createElement(
    'span',
    { className: 'agdr-badge agdr-badge-' + status },
    REVIEW_LABELS[status] + (status === 'rework' && reason ? `（${reason}）` : ''),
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
  if (entries.length === 0) return defaults
  return entries.map(([value, label]) => ({ value, label }))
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
        createElement('span', null, step.label),
      )
    }),
  )
}

/** Status bar message area. */
export function renderStatusMessage(task: DramaTask) {
  const label = STATUS_LABELS[task.status] || task.status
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
    task.message && task.message !== label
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
  const title = field === 'story' ? '故事梗概' : '剧本'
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
        '确认并继续',
      ),
      createElement(
        'button',
        {
          className: 'agnes-btn agnes-btn-secondary',
          onClick: () => onConfirm(field, editContent || content),
        },
        '保存编辑',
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
        '重新生成',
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
export function renderAssets(task: DramaTask) {
  const assets = task.assets || []
  if (assets.length === 0) {
    return createElement(
      'div',
      { className: 'agnes-section' },
      createElement('div', { className: 'agnes-section-title' }, '素材'),
      createElement(
        'div',
        { style: { color: 'var(--ag-text-3, #6e80a3)', fontSize: '13px', padding: '12px 0' } },
        '素材生成中…',
      ),
    )
  }

  return createElement(
    'div',
    null,
    ...Object.entries(ASSET_CATEGORIES).map(([cat, label]) => {
      const items = assets.filter((a) => a.category === cat)
      if (items.length === 0) return null
      return createElement(
        'div',
        { key: cat, className: 'agnes-section' },
        createElement('div', { className: 'agnes-section-title' }, label),
        createElement(
          'div',
          {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
              gap: '8px',
            },
          },
          ...items.map((asset, idx) =>
            createElement(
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
              asset.image_url
                ? createElement('img', {
                    src: asset.image_url,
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
                  ? createElement('span', { className: 'agnes-badge agnes-badge-generating' }, '待生成')
                  : asset.status === 'done'
                    ? createElement('span', { className: 'agnes-badge agnes-badge-free' }, '完成')
                    : asset.status === 'error'
                      ? createElement('span', { className: 'agnes-badge agnes-badge-error' }, '失败')
                      : createElement('span', { className: 'agnes-badge agnes-badge-generating' }, '生成中'),
              ),
            ),
          ),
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
      createElement('span', { className: 'agdr-summary-strong' }, `已通过 ${counts.approved}/${counts.total}`),
      createElement('span', null, ` · 需重做 ${counts.rework}`),
      createElement('span', null, ` · 待审 ${counts.pending}`),
      counts.skipped > 0 ? createElement('span', null, ` · 跳过 ${counts.skipped}`) : null,
    ),
    createElement(
      'div',
      { className: 'agdr-summary-line' },
      createElement('span', null, `抽卡 ${ledger.attempts} 次`),
      createElement('span', null, ` · ${formatCost(ledger.est_cost, ledger.priced)}`),
      createElement('span', null, ` · 累计 ${formatElapsed(ledger.elapsed_ms)}`),
      createElement(
        'label',
        { className: 'agdr-price-wrap', title: '视频单价（元/秒），只用于估算成本；填 0 表示不估算' },
        createElement('span', null, '单价 ¥/秒'),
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
    createElement('span', { className: 'agdr-versions-label' }, '版本'),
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
            ? (v.note || '这一版生成失败')
            : `${v.model || '未知模型'} · ${formatDuration(v.duration)}${v.note ? ' · ' + v.note : ''}`,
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
      createElement('div', { className: 'agnes-section-title' }, '分镜'),
      createElement(
        'div',
        { style: { color: 'var(--ag-text-3, #6e80a3)', fontSize: '13px', padding: '12px 0' } },
        '分镜生成中…',
      ),
    )
  }

  return createElement(
    'div',
    { className: 'agnes-section' },
    createElement(
      'div',
      { className: 'agnes-section-title' },
      '分镜 (' + shots.length + ' 个镜头)',
    ),
    renderReviewSummary(task, opts),
    ...shots.map((shot, idx) => {
      const vr = videoResults.find((v) => v.shot_index === shot.shot_index)
      const review = reviewStatusOf(vr)
      const versions = versionsOf(vr)
      // generating = 正在花钱：所有会再次提交的按钮都必须禁用（双击 = 双扣费）
      const busy = vr?.status === 'generating'
      const pv = previewVersion(vr, opts.previews[shot.shot_index])
      const canApprove = Boolean(pv && pv.status === 'completed' && !busy)
      const previewUrl = versionMediaUrl(task.drama_id, pv) || vr?.video_url || null

      return createElement(
        'div',
        {
          key: idx,
          className: 'agnes-custom-model-item agdr-shot',
          style: { flexDirection: 'column', alignItems: 'stretch', padding: '12px' },
        },
        // 头部：镜号 + 审核徽标 + 生成状态
        createElement(
          'div',
          { className: 'agdr-shot-head' },
          createElement('span', { className: 'agdr-shot-title' }, '镜头 ' + shot.shot_index),
          reviewBadge(review, vr?.rework_reason),
          busy
            ? createElement('span', { className: 'agnes-badge agnes-badge-generating' }, '生成中')
            : vr?.status === 'completed'
              ? createElement('span', { className: 'agnes-badge agnes-badge-free' }, '已生成')
              : vr?.status === 'failed'
                ? createElement('span', { className: 'agnes-badge agnes-badge-error' }, '失败')
                : createElement('span', { className: 'agnes-badge agnes-badge-generating' }, '未生成'),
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
        shot.dialogue ? createElement('div', { className: 'agdr-shot-dialogue' }, shot.dialogue) : null,
        // 当前预览版本的视频
        previewUrl
          ? createElement('video', { src: previewUrl, controls: true, className: 'agdr-video' })
          : null,
        // 台账
        vr
          ? createElement(
              'div',
              { className: 'agdr-shot-ledger' },
              // 成本按「当前单价 × 计费秒数」现算：Host 侧 est_cost 可能按旧单价算过
              `抽卡 ${vr.attempts || versions.length} 次 · ${formatCost(
                (Number(vr.billed_seconds) || 0) * (opts.costPerSecond > 0 ? opts.costPerSecond : 0),
                opts.costPerSecond > 0,
              )} · 耗时 ${formatElapsed(vr.elapsed_ms)}`,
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
              title: canApprove ? '把当前预览的这一版设为通过' : '还没有可用的视频版本',
              onClick: () => {
                if (vr) opts.onReview(shot.shot_index, 'approve', undefined, pv?.id)
              },
            },
            '✓ 通过',
          ),
          createElement(
            'select',
            {
              className: 'agnes-select agdr-reason',
              disabled: busy,
              value: review === 'rework' ? (vr?.rework_reason || '') : '',
              title: '选择退回原因（选中即记录）',
              onChange: (e: Event) => {
                const val = (e.target as HTMLSelectElement).value
                if (!val) return
                opts.onReview(shot.shot_index, 'rework', val as ReworkReason)
              },
            },
            createElement('option', { value: '' }, '↺ 退回原因…'),
            ...REWORK_REASONS.map((r) => createElement('option', { key: r, value: r }, r)),
          ),
          createElement(
            'button',
            {
              className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
              disabled: busy,
              title: busy ? '这一镜正在生成，等它结束再重做' : '再生成一个新版本（会产生费用）',
              onClick: () => opts.onGenerate(shot.shot_index),
            },
            busy ? '生成中…' : versions.length > 0 ? '重做' : '生成视频',
          ),
          // 手滑点错「通过」时的退路，免得只能靠重做来重置
          review !== 'pending'
            ? createElement(
                'button',
                {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  disabled: busy,
                  title: '撤销审核结论，回到待审',
                  onClick: () => opts.onReview(shot.shot_index, 'reset'),
                },
                '撤销审核',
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
    ? '可以合成'
    : blocked
      ? '被审核门禁拦住（先审核，或显式包含未审镜头）'
      : report.included_shots.length === 0
        ? '没有可拼接的镜头'
        : '暂不可合成'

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
      createElement('span', null, '合成前检查'),
      createElement('span', { className: 'agdr-report-verdict' }, verdict),
    ),
    row(
      '镜头',
      `${report.total_shots} 镜 · 已通过 ${report.approved.length} · 未通过 ${report.unapproved.length} · 缺失 ${report.missing.length}`,
    ),
    row(
      '时长',
      `${formatDuration(report.total_duration)} / 目标 ${formatDuration(report.target_duration)}` +
        `（将拼接 ${report.included_shots.length} 镜）`,
    ),
    row(
      '视频文件',
      report.all_have_video ? '全部有视频文件' : `缺 ${report.missing.length} 镜的视频文件`,
      report.all_have_video ? 'agdr-report-value good' : 'agdr-report-value warn',
    ),
    row('字幕', `字幕条数 ${report.subtitle_count}`),
    report.approved.length > 0
      ? row('已通过', report.approved.map((a) => `镜头 ${a.shot_index}`).join('、'))
      : null,
    report.unapproved.length > 0
      ? row(
          '未通过',
          report.unapproved.map((u) => `镜头 ${u.shot_index}（${u.note}）`).join('、'),
          'agdr-report-value warn',
        )
      : null,
    report.missing.length > 0
      ? row(
          '缺失',
          report.missing.map((m) => `镜头 ${m.shot_index}（${m.note}）`).join('、'),
          'agdr-report-value warn',
        )
      : null,
    createElement(
      'label',
      {
        className: 'agdr-toggle',
        title: '默认关闭：成片只拼审核通过的镜头',
      },
      createElement('input', {
        type: 'checkbox',
        checked: opts.includeUnreviewed,
        disabled: opts.merging,
        onChange: (e: Event) => opts.onToggleIncludeUnreviewed((e.target as HTMLInputElement).checked),
      }),
      createElement('span', null, '包含未审镜头'),
      opts.includeUnreviewed
        ? createElement(
            'span',
            { className: 'agdr-risk' },
            '⚠️ 已开启：未通过 / 需重做的镜头也会进成片，请自行承担风险',
          )
        : createElement('span', { className: 'agdr-hint' }, '（默认只拼接「已通过」的镜头）'),
    ),
  )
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
              ? '下一步：生成镜头视频'
              : generating
                ? '镜头生成中…'
                : pending > 0
                  ? `还有 ${pending} 镜没生成`
                  : failed > 0
                    ? `有 ${failed} 镜生成失败`
                    : counts.rework > 0
                      ? `有 ${counts.rework} 镜需要重做`
                      : '镜头已就绪，可以合成成片',
          ),
          createElement(
            'div',
            { className: 'agdp-next-sub' },
            `镜头进度：${done}/${results.length} 已生成` +
              ` · 已通过 ${counts.approved}/${counts.total}` +
              (failed > 0 ? ` · ${failed} 个失败` : '') +
              (generating ? ' · 生成中…' : ''),
          ),
        ),
      ),

      opts.ffmpegMissing
        ? createElement(
            'div',
            { className: 'agdp-warn' },
            '未检测到 ffmpeg，无法合成成片。' + (opts.ffmpegHint || '请先安装 ffmpeg。'),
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
            title: '只生成从来没生成过的镜头',
            onClick: opts.onGenerateMissing,
          },
          generating ? '正在生成镜头…' : `生成未生成${pending > 0 ? ` (${pending})` : ''}`,
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            disabled: generating || failed === 0,
            title: '只重跑生成失败的镜头',
            onClick: opts.onGenerateFailed,
          },
          `重跑失败${failed > 0 ? ` (${failed})` : ''}`,
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-secondary',
            disabled: generating || counts.rework === 0,
            title: '只重跑被退回的镜头',
            onClick: opts.onGenerateRework,
          },
          `重跑需重做${counts.rework > 0 ? ` (${counts.rework})` : ''}`,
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
            title: canMerge ? '只拼接「已通过」的镜头' : '先看下方合成前检查报告',
            onClick: () => opts.onMerge(false),
          },
          opts.merging ? '合成中…' : '合成成片',
        ),
        createElement(
          'button',
          {
            className: 'agnes-btn agnes-btn-ghost',
            disabled: !canMerge,
            onClick: () => opts.onMerge(true),
          },
          opts.merging ? '合成中…' : '合成并烧字幕',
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
              'a',
              {
                className: 'agnes-btn agnes-btn-sm',
                href: opts.finalCut.url,
                download: `短剧成片-${task.drama_id}.mp4`,
                style: { textDecoration: 'none' },
              },
              '下载成片',
            ),
            createElement(
              'span',
              { style: { fontSize: '11px', color: 'var(--ag-text-3, #8a8a9e)' } },
              `${opts.finalCut.shots} 镜 · ${Number(opts.finalCut.duration || 0).toFixed(1)} 秒`,
            ),
          ),
        )
      : null,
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
        '短剧制作完成！',
      ),
      createElement(
        'div',
        {
          style: {
            fontSize: '13px',
            color: 'var(--ag-text-3, #6e80a3)',
          },
        },
        shots.length + ' 个镜头 · ' + completedVideos.length + ' 个视频',
      ),
    ),
    // Show all completed videos
    completedVideos.length > 0
      ? createElement(
          'div',
          { className: 'agnes-section', style: { marginTop: '12px' } },
          createElement('div', { className: 'agnes-section-title' }, '视频预览'),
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
                    '镜头 ' + vr.shot_index,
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

