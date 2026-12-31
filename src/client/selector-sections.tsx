/**
 * 右侧面板的三个选择器片段：模型 / 尺寸 / 视频模式。
 *
 * 由 panel.tsx 内联的 renderModelSelector / renderSizeSelector /
 * renderVideoModeSelector 拆出（连同只服务于它们的四个候选值常量）。
 *
 * 设计约束：与 settings-tab 一致 —— **纯展示 + 回调**。
 * 组件不直接持有 StudioPanel 的 state；唯一保留在组件内的逻辑是「切换模型 →
 * 尺寸白名单联动」，因为那是这个控件自身的交互语义，不属于业务编排。
 */
import { createElement } from './react-shim.ts'
import { getImageSizeOptions, randomSeed, seedRangeFor, type SeedMode } from './studio.ts'
import { t } from './i18n.ts'

/** 图片宽高比候选。 */
export const IMAGE_RATIOS = ['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9']

/** 视频时长候选（秒）。 */
export const VIDEO_DURATIONS = ['4', '5', '6', '7', '8', '10', '12']

/** 视频分辨率候选。 */
export const VIDEO_RESOLUTIONS = ['720P', '1080P']

/** 视频宽高比候选。 */
export const VIDEO_ASPECT_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4']

/** 视频生成模式。 */
export type VideoMode = 'text' | 'keyframe' | 'reference'

/** 视频模式候选（顺序即界面顺序）。 */
const VIDEO_MODES = ['text', 'keyframe', 'reference'] as const

/**
 * 运镜 chips（T5）。
 *
 * `text` 是追加进提示词的那句正文（不带前导逗号 —— 提示词可能为空，
 * 由调用方决定怎么接），`label` 是按钮上的短字，五个正好一行。
 */
export const CAMERA_CHIPS: Array<{ label: string; text: string }> = [
  { label: '推近', text: '镜头缓慢推近' },
  { label: '拉远', text: '镜头缓缓拉远' },
  { label: '环绕', text: '镜头环绕主体运动' },
  { label: '手持', text: '手持跟拍，轻微晃动' },
  { label: '航拍', text: '航拍俯瞰视角' },
]

/** 模型选择器。 */
export interface ModelSelectorProps {
  /** 当前页签类型，决定标题文案与联动行为。 */
  kind: 'image' | 'video'
  /** 当前类型可用的模型表（id → 显示名）。 */
  models: Record<string, string>
  /** 当前选中的模型 id。 */
  value: string
  /** 当前图片尺寸，用于切换模型后校正到新白名单。 */
  imageSize: string
  onValueChange: (id: string) => void
  /** 仅 kind === 'image' 时调用。 */
  onSizesChange: (sizes: string[]) => void
  /** 仅 kind === 'image' 时调用。 */
  onImageSizeChange: (size: string) => void
}

/**
 * 模型下拉 + 免费/付费标记。
 * @param props - 数据与回调。
 */
export function ModelSelector(props: ModelSelectorProps): unknown {
  const { kind, models, value, imageSize, onValueChange, onSizesChange, onImageSizeChange } = props
  const displayName = models[value] || value
  const free = value.startsWith('agnes-')
  // 1.8.0 · 本地 ComfyUI 模型（comfyui:<checkpoint>）：标「本地 · 实验性」，不要误标成「付费」
  const local = value.startsWith('comfyui:')

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' },
      kind === 'image' ? t('图片模型') : t('视频模型'),
    ),
    createElement('select', {
      className: 'agnes-model-select',
      value,
      onChange: (e: Event) => {
        const val = (e.target as HTMLSelectElement).value
        onValueChange(val)
        if (kind === 'image') {
          const sizes = getImageSizeOptions(val)
          onSizesChange(sizes)
          if (sizes.length > 0 && !sizes.includes(imageSize)) onImageSizeChange(sizes[0])
        }
      },
    },
      ...Object.entries(models).map(([id, name]) =>
        createElement('option', { key: id, value: id }, t(name)),
      ),
    ),
    createElement('div', { className: 'agnes-model-info' },
      free
        ? createElement('span', { className: 'agnes-model-tag agnes-model-tag-free' }, t('免费'))
        : local
          ? createElement('span', { className: 'agnes-model-tag agnes-model-tag-free' }, t('本地 · 实验性'))
          : createElement('span', { className: 'agnes-model-tag' }, t('付费')),
      createElement('span', { style: { marginLeft: '6px', fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)' } }, displayName),
    ),
  )
}

/** 图片尺寸 + 宽高比选择器。 */
export interface SizeSelectorProps {
  /** 当前模型允许的尺寸白名单。 */
  sizes: string[]
  size: string
  onSizeChange: (size: string) => void
  ratio: string
  onRatioChange: (ratio: string) => void
}

/**
 * 尺寸宫格 + 宽高比宫格。
 * @param props - 数据与回调。
 */
export function SizeSelector(props: SizeSelectorProps): unknown {
  const { sizes, size, onSizeChange, ratio, onRatioChange } = props

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('尺寸')),
    createElement('div', { className: 'agnes-size-grid' },
      ...sizes.map(s =>
        createElement('button', {
          key: s,
          className: `agnes-size-btn ${size === s ? 'active' : ''}`,
          onClick: () => onSizeChange(s),
        }, s.replace('x', '×')),
      ),
    ),
    createElement('div', { className: 'agnes-section-title', style: { marginTop: '12px' } }, t('宽高比')),
    createElement('div', { className: 'agnes-ratio-grid' },
      ...IMAGE_RATIOS.map(r =>
        createElement('button', {
          key: r,
          className: `agnes-ratio-btn ${ratio === r ? 'active' : ''}`,
          onClick: () => onRatioChange(r),
        }, r),
      ),
    ),
  )
}

/** 视频生成模式 + 首尾帧 + 分辨率 / 宽高比 / 时长 / 运镜。 */
export interface VideoModeSelectorProps {
  mode: VideoMode
  onModeChange: (mode: VideoMode) => void
  firstFrame: string
  lastFrame: string
  onUploadFrame: (target: 'first' | 'last') => void
  resolution: string
  onResolutionChange: (value: string) => void
  aspectRatio: string
  onAspectRatioChange: (value: string) => void
  duration: string
  onDurationChange: (value: string) => void
  /** 非空 = 提交前校验没过（如首尾帧模式缺首帧），就地展示原因。 */
  blockReason?: string
  /** 运镜 chip：把一句镜头描述追加到提示词（调用方负责拼接与去重）。 */
  onAppendPrompt?: (text: string) => void
}

/** 三个小下拉统一的标签样式（原先内联重复了三次）。 */
const FIELD_LABEL_STYLE = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', marginBottom: '4px' }

/**
 * 视频模式选择器。
 * @param props - 数据与回调。
 */
export function VideoModeSelector(props: VideoModeSelectorProps): unknown {
  const {
    mode, onModeChange, firstFrame, lastFrame, onUploadFrame,
    resolution, onResolutionChange, aspectRatio, onAspectRatioChange,
    duration, onDurationChange, blockReason, onAppendPrompt,
  } = props

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('生成模式')),
    createElement('div', { className: 'agnes-mode-grid' },
      ...VIDEO_MODES.map(m =>
        createElement('button', {
          key: m,
          className: `agnes-mode-btn ${mode === m ? 'active' : ''}`,
          onClick: () => onModeChange(m),
        }, m === 'text' ? t('文生视频') : m === 'keyframe' ? t('首尾帧') : t('参考图')),
      ),
    ),
    mode === 'keyframe' ? createElement('div', { className: 'agnes-frame-upload' },
      createElement('div', {
        className: `agnes-frame-item ${firstFrame ? 'has-image' : ''}`,
        onClick: () => onUploadFrame('first'),
      },
        firstFrame
          ? createElement('img', { src: firstFrame, alt: t('首帧'), style: { width: '100%', height: '100%', objectFit: 'cover' } })
          : t('首帧'),
      ),
      createElement('div', {
        className: `agnes-frame-item ${lastFrame ? 'has-image' : ''}`,
        onClick: () => onUploadFrame('last'),
      },
        lastFrame
          ? createElement('img', { src: lastFrame, alt: t('尾帧'), style: { width: '100%', height: '100%', objectFit: 'cover' } })
          : t('尾帧（可选）'),
      ),
    ) : null,
    // 提交前校验（T2）：缺首帧就在这里说清楚，生成按钮同时被禁用
    blockReason ? createElement('div', { className: 'agnes-seed-warn' }, blockReason) : null,

    createElement('div', { style: { marginTop: '8px' } },
      createElement('div', { style: FIELD_LABEL_STYLE }, t('分辨率')),
      createElement('select', {
        className: 'agnes-select',
        value: resolution,
        onChange: (e: Event) => onResolutionChange((e.target as HTMLSelectElement).value),
      },
        ...VIDEO_RESOLUTIONS.map(r =>
          createElement('option', { key: r, value: r }, r),
        ),
      ),
    ),
    /*
     * 宽高比 / 时长从下拉改成 chips 行（T5）。
     *
     * 选值一共就 5 个和 7 个，藏在下拉里每改一次都要点两下；chips 一行铺开，
     * 当前值一眼可见。状态仍然直连 videoAspectRatio / videoDuration，
     * 数据结构没动。
     */
    createElement('div', { style: { marginTop: '8px' } },
      createElement('div', { style: FIELD_LABEL_STYLE }, t('宽高比')),
      createElement('div', { className: 'agnes-ratio-grid' },
        ...VIDEO_ASPECT_RATIOS.map(r =>
          createElement('button', {
            key: r,
            className: `agnes-ratio-btn ${aspectRatio === r ? 'active' : ''}`,
            onClick: () => onAspectRatioChange(r),
          }, r),
        ),
      ),
    ),
    createElement('div', { style: { marginTop: '8px' } },
      createElement('div', { style: FIELD_LABEL_STYLE }, t('时长 (秒)')),
      createElement('div', { className: 'agnes-ratio-grid' },
        ...VIDEO_DURATIONS.map(d =>
          createElement('button', {
            key: d,
            className: `agnes-ratio-btn ${duration === d ? 'active' : ''}`,
            onClick: () => onDurationChange(d),
          }, `${d}s`),
        ),
      ),
    ),
    // 运镜 chips（T5）：点一下把这句追加进提示词，不覆盖用户已经写好的正文
    createElement('div', { style: { marginTop: '8px' } },
      createElement('div', { style: FIELD_LABEL_STYLE }, t('运镜（点一下追加到提示词）')),
      createElement('div', { className: 'agnes-ratio-grid' },
        ...CAMERA_CHIPS.map(c =>
          createElement('button', {
            key: c.label,
            className: 'agnes-ratio-btn agnes-camera-chip',
            title: t('追加：{0}', [c.text]),
            onClick: () => { onAppendPrompt?.(c.text) },
          }, t(c.label)),
        ),
      ),
    ),
  )
}

// ─── 种子 / 批量 ────────────────────────────────────────────────────────────

/** 种子模式候选（顺序即界面顺序）。 */
const SEED_MODES: Array<{ id: SeedMode; label: string; hint: string }> = [
  { id: 'random', label: '随机', hint: '每次换一个种子，抽卡模式' },
  { id: 'fixed', label: '固定', hint: '复现同一种子；同参数下结果应一致' },
  { id: 'increment', label: '递增', hint: '批量出图时每张种子 +1，比随机更好比对' },
]

/** 种子控件。 */
export interface SeedSelectorProps {
  /** 当前模式。 */
  mode: SeedMode
  onModeChange: (mode: SeedMode) => void
  /** 当前种子；random 模式下可为 null。 */
  seed: number | null
  onSeedChange: (seed: number | null) => void
  /** 最近一次真正下发的种子，用于一键复用。 */
  lastSeed: number | null
  /** 本批张数；固定种子 + 多张会出一模一样的图，要提前说。 */
  batch: number
  /** 当前模型 id —— 种子范围按厂商不同，控件据此限制可填值。 */
  model: string
}

/**
 * 种子控件：模式 + 数值 + 复用上次种子。
 *
 * 社区前端（InvokeAI）把这套做全了，并且有一个关键细节值得抄：**固定种子 + 张数>1
 * 时，界面直接提示「Identical results」并给一个「改用递增」按钮** —— 把用户的
 * 错误挡在点提交之前，而不是等 4 张一样的图出来再让他猜。
 * @param props - 数据与回调。
 */
export function SeedSelector(props: SeedSelectorProps): unknown {
  const { mode, onModeChange, seed, onSeedChange, lastSeed, batch, model } = props
  const identical = mode === 'fixed' && batch > 1
  // 范围随模型走：Agnes 实测只收 -1~999，硬编码一个大数会换来 400
  const range = seedRangeFor(model)
  const overRange = seed !== null && (seed < range.min || seed > range.max)

  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('种子')),
    createElement('div', { className: 'agnes-seed-modes' },
      ...SEED_MODES.map(m =>
        createElement('button', {
          key: m.id,
          className: `agnes-seed-mode ${mode === m.id ? 'active' : ''}`,
          title: t(m.hint),
          onClick: () => {
            onModeChange(m.id)
            // 从 random 切到 fixed/increment 时必须落一个具体值，否则「固定」无从固定
            if (m.id !== 'random' && seed === null) onSeedChange(lastSeed ?? randomSeed(model))
          },
        }, t(m.label)),
      ),
    ),
    createElement('div', { className: 'agnes-seed-row' },
      createElement('input', {
        className: 'agnes-seed-input',
        type: 'number',
        min: range.min,
        max: range.max,
        placeholder: mode === 'random' ? t('随机') : t('种子'),
        value: seed === null ? '' : String(seed),
        disabled: mode === 'random',
        onChange: (e: Event) => {
          const raw = (e.target as HTMLInputElement).value.trim()
          const value = Number(raw)
          onSeedChange(raw === '' || !Number.isFinite(value) ? null : Math.trunc(value))
        },
        // 越界不让提交，但不静默改值：原样保留，靠下面的提示说明为什么不能用
        'aria-invalid': overRange ? 'true' : undefined
      }),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        title: t('换一个随机种子（会切到「固定」，否则下一次又随机掉了）'),
        onClick: () => {
          onModeChange('fixed')
          onSeedChange(randomSeed(model))
        },
      }, '🎲'),
      lastSeed !== null ? createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        title: t('复用上一次真正发出去的种子'),
        onClick: () => {
          onModeChange('fixed')
          onSeedChange(lastSeed)
        },
      }, t('上次 {0}', [lastSeed])) : null,
    ),
    identical ? createElement('div', { className: 'agnes-seed-warn' },
      createElement('span', null, t('固定种子 + {0} 张会出一模一样的图', [batch])),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        onClick: () => onModeChange('increment'),
      }, t('改用递增')),
    ) : null,
    overRange
      ? createElement('div', { className: 'agnes-seed-warn' },
          t('种子需在 {0} ~ {1} 之间（{2}），当前值发出去会被厂商拒绝。', [range.min, range.max, range.note]),
          // 直接给一个合法值，比让用户自己算更快
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            onClick: () => onSeedChange(randomSeed(model)),
          }, t('换个合法种子')),
        )
      : null,
    createElement('div', { className: 'agnes-hint' },
      t('厂商未必回显种子，固定种子只保证我们发出去的是同一个值。{0}', [` ${range.note}`])),
  )
}

/** 批量张数候选。 */
export const BATCH_OPTIONS = [1, 2, 4]

/** 批量张数选择。 */
export interface BatchSelectorProps {
  /** 当前张数。 */
  batch: number
  onBatchChange: (n: number) => void
}

/**
 * 批量出图张数。
 *
 * 串行而不是并发：宿主对图片只有 3 次退避重试，一次打 4 个请求很容易一起撞在
 * 厂商限流上，四张全失败比慢 20 秒难受得多。
 * @param props - 数据与回调。
 */
export function BatchSelector(props: BatchSelectorProps): unknown {
  const { batch, onBatchChange } = props
  return createElement('div', { className: 'agnes-section' },
    createElement('div', { className: 'agnes-section-title' }, t('本批张数')),
    createElement('div', { className: 'agnes-batch-row' },
      ...BATCH_OPTIONS.map(n =>
        createElement('button', {
          key: n,
          className: `agnes-batch-btn ${batch === n ? 'active' : ''}`,
          onClick: () => onBatchChange(n),
        }, t('{0} 张', [n])),
      ),
    ),
    batch > 1
      ? createElement('div', { className: 'agnes-hint' }, t('{0} 张串行生成，总耗时约为单张的 {1} 倍。', [batch, batch]))
      : null,
  )
}
