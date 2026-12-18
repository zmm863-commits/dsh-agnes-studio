/**
 * 设置页签 + 「添加自定义模型」弹窗。
 *
 * 由 panel.tsx 内联的 renderSettings / renderAddModelModal 拆出。
 *
 * 设计约束：**纯展示组件**。
 * 它不调用 addCustomModel / removeCustomModel，也不重建模型列表 —— 这些副作用
 * 由 panel 通过 onRemoveCustomModel / onConfirm 回调注入。这样设置页的外观可以
 * 独立修改，而不会牵动 StudioPanel 的业务逻辑；也避免了两处各自维护一份
 * 「自定义模型 → 模型列表」的同步代码。
 */
import { createElement, useEffect, useState } from './react-shim.ts'
import { AGNES_DOCS_URL, AGNES_PLATFORM_URL, PRODUCT_NAME } from './constants.ts'
import { vendorOf, type KeyStatus } from './studio.ts'
import { t, useI18n } from './i18n.ts'
import { useStorageEnvPath } from './panel-chrome.tsx'
import {
  getNotificationPermission,
  getNotificationSettings,
  requestNotificationPermission,
  setNotificationSettings,
  subscribeNotificationSettings,
  type NotificationPermissionState,
  type TaskNotificationSettings,
} from './notifications.ts'

/** 厂商凭据探测结果。 */
export interface VendorStatus {
  configured: boolean
  source: string | null
}

/** 设置页需要的全部数据与回调。 */
export interface SettingsTabProps {
  vendorStatus: Record<string, VendorStatus>
  checkingKey: boolean
  onRecheckKey: () => void
  guideOpen: boolean
  onToggleGuide: () => void
  keyStatus: KeyStatus

  // ── 模型清单（原「配置 → 模型」页已并入本页）────────────────────────
  textModels: Record<string, string>
  imageModels: Record<string, string>
  videoModels: Record<string, string>
  customModels: Array<{ id: string; name: string; type: string; base_url: string }>
  onOpenAddModel: () => void
  onRemoveCustomModel: (id: string) => void
}

/**
 * 平台明确提供免费额度的模型；免费指的是不额外计费，不代表不用配 Key ——
 * 每个厂商（含 Agnes）都要有自己申请并配置好的 API Key 才能调用。
 * 只列已经在代码里确认过的三个「推荐款」，不猜。
 */
const FREE_MODEL_IDS = new Set([
  'agnes-3.0-flash',
  'agnes-image-2.5-flash',
  'agnes-video-2.5-flash',
])

/** 自定义模型的命名约定（与 models-tab 保持一致）。 */
function isCustomName(name: string): boolean {
  return name.endsWith('(自定义)')
}

/** 添加自定义模型弹窗的表单草稿。 */
export interface NewModelDraft {
  id: string
  name: string
  type: 'text' | 'image' | 'video'
  base_url: string
  api_key: string
}

/** 弹窗的数据与回调。 */
export interface AddModelModalProps {
  open: boolean
  draft: NewModelDraft
  onDraftChange: (next: NewModelDraft) => void
  onClose: () => void
  onConfirm: () => void
}

/**
 * 1.4.0 · A10：「任务提醒」设置卡。
 *
 * 完成 / 失败开关、提示音开关、系统通知权限按钮；全部存 localStorage
 * （notifications.ts 的 NOTIFY_SETTINGS_KEY）。在设置页（panel.tsx）和
 * SettingsTab 里都挂这一张卡。
 */
export function TaskNotifyCard(): unknown {
  useI18n()
  const [settings, setSettings] = useState<TaskNotificationSettings>(() => getNotificationSettings())
  const [permission, setPermission] = useState<NotificationPermissionState>(() => getNotificationPermission())
  const [asking, setAsking] = useState(false)

  useEffect(() => subscribeNotificationSettings(() => setSettings(getNotificationSettings())), [])
  useEffect(() => {
    const refresh = (): void => { setPermission(getNotificationPermission()) }
    try {
      window.addEventListener('focus', refresh)
      document.addEventListener('visibilitychange', refresh)
      return () => {
        window.removeEventListener('focus', refresh)
        document.removeEventListener('visibilitychange', refresh)
      }
    } catch {
      return undefined
    }
  }, [])

  const update = (patch: Partial<TaskNotificationSettings>): void => {
    setSettings(setNotificationSettings(patch))
  }

  const toggleRow = (key: keyof TaskNotificationSettings, label: string, title: string): unknown =>
    createElement('label', { className: 'agnes-setting-row', style: { cursor: 'pointer' } },
      createElement('span', { className: 'agnes-setting-label' }, t(label)),
      createElement('input', {
        type: 'checkbox',
        checked: settings[key] === true,
        style: { width: '16px', height: '16px', accentColor: 'var(--ag-accent, #0891b2)', cursor: 'pointer' },
        'data-ag-notify-toggle': key,
        onChange: (event: Event) => {
          const checked = (event.target as HTMLInputElement).checked
          update({ [key]: checked } as Partial<TaskNotificationSettings>)
        },
      }),
      createElement('span', {
        style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.5' },
      }, t(title)),
    )

  const permissionLabel = permission === 'granted' ? t('已授权')
    : permission === 'denied' ? t('已拒绝')
      : permission === 'unsupported' ? t('浏览器不支持') : t('未请求')

  const askPermission = async (): Promise<void> => {
    if (asking || permission === 'granted' || permission === 'unsupported') return
    setAsking(true)
    try {
      const next = await requestNotificationPermission()
      setPermission(next)
    } finally {
      setAsking(false)
    }
  }

  return createElement('div', { className: 'agnes-setting-group', 'data-ag-task-notify': '' },
    createElement('div', { className: 'agnes-setting-group-title' }, t('任务提醒')),
    createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6', marginBottom: '8px' } },
      t('长任务在后台完成或失败时提醒：优先浏览器通知（需授权）；不可用或未授权时用标签页标题角标（✓ / ●）加提示音。同一任务只提醒一次，排队不提醒。'),
    ),
    toggleRow('onDone', '任务完成时提醒', '生图 / 生视频任务成功结束时提醒'),
    toggleRow('onFailed', '任务失败时提醒', '任务失败时提醒，方便及时重试'),
    toggleRow('sound', '提示音', '未使用系统通知时播放一段简短提示音'),
    createElement('div', { className: 'agnes-setting-row' },
      createElement('span', { className: 'agnes-setting-label' }, t('系统通知权限')),
      createElement('span', {
        className: permission === 'granted' ? 'agnes-badge agnes-badge-free' : permission === 'denied' ? 'agnes-badge agnes-badge-error' : 'agnes-badge',
      }, permissionLabel),
      permission !== 'granted' && permission !== 'unsupported'
        ? createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
            disabled: asking,
            onClick: () => { void askPermission() },
          }, asking ? t('请求中…') : t('请求通知权限'))
        : null,
    ),
    permission === 'unsupported'
      ? createElement('div', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6' } },
          t('当前浏览器不支持系统通知，将使用标题角标 + 提示音。'))
      : null,
    permission === 'denied'
      ? createElement('div', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6' } },
          t('系统通知已被拒绝：可在浏览器站点设置里重新允许；在此之前仍会使用标题角标 + 提示音。'))
      : null,
  )
}

/**
 * 设置页签：API Key 状态 / 配置指南 / 自定义模型 / 关于。
 * @param props - 数据与回调。
 */
export function SettingsTab(props: SettingsTabProps): unknown {
  useI18n()
  const envPath = useStorageEnvPath()
  const {
    vendorStatus, checkingKey, onRecheckKey, guideOpen, onToggleGuide,
    keyStatus, textModels, imageModels, videoModels,
    customModels, onOpenAddModel, onRemoveCustomModel,
  } = props

  const nText = Object.keys(textModels).length
  const nImage = Object.keys(imageModels).length
  const nVideo = Object.keys(videoModels).length
  const nAll = nText + nImage + nVideo

  /**
   * 一行一个模型：显示名 + 厂商 + 来源/计费。
   *
   * 「内置」= 插件内置的模型清单（免选型号，仍需你在 DSH 里配好对应厂商的 Key；
   * 2.5 与 3.0 同属 Agnes 平台，共用一个 Key）；「需 Key」= 其他厂商，要在对应
   * 平台申请后配置到 DSH；「自定义」= 你自己添加的模型。
   * 计费单独标：平台明确免费的标「免费」，其余标「按量」。
   */
  const modelRows = (models: Record<string, string>): unknown[] =>
    Object.entries(models).map(([id, name]) => {
      const custom = isCustomName(name)
      const builtin = id.startsWith('agnes')
      const free = FREE_MODEL_IDS.has(id)
      return createElement('div', { key: id, className: 'agnes-setting-row' },
        createElement('span', { className: 'agnes-setting-label' }, t(name)),
        createElement('span', { className: 'agnes-badge' }, t(vendorOf(id))),
        createElement('span', {
          className: builtin ? 'agnes-badge agnes-badge-free' : 'agnes-badge',
        }, custom ? t('自定义') : builtin ? t('内置') : t('需 Key')),
        custom
          ? null
          : createElement('span', {
              className: free ? 'agnes-badge agnes-badge-free' : 'agnes-badge',
            }, free ? t('免费') : t('按量')),
      )
    })

  return createElement('div', { className: 'agnes-settings' },
    createElement('div', { className: 'agnes-setting-group' },
      createElement('div', { className: 'agnes-setting-group-title' }, t('API Key 状态')),
      ...Object.entries(vendorStatus).map(([vendor, status]) =>
        createElement('div', { key: vendor, className: 'agnes-setting-row' },
          createElement('span', { className: 'agnes-setting-label' }, vendor.charAt(0).toUpperCase() + vendor.slice(1)),
          createElement('span', {
            className: status.configured ? 'agnes-badge agnes-badge-free' : 'agnes-badge agnes-badge-error',
          }, status.configured ? t('已配置') : t('未配置')),
        ),
      ),
      Object.keys(vendorStatus).length === 0
        ? createElement('div', { className: 'agnes-setting-row' },
            createElement('span', { className: 'agnes-setting-label', style: { color: 'var(--ag-text-3, #6e80a3)' } }, t('暂无厂商信息，点击下方按钮检测')),
          )
        : null,
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost agnes-btn-full',
        style: { marginTop: '8px' },
        disabled: checkingKey,
        onClick: onRecheckKey,
      }, checkingKey ? t('检测中…') : t('重新检测 Key')),
    ),

    createElement('div', { className: 'agnes-setting-group' },
      createElement('div', { className: 'agnes-setting-group-title' }, t('配置指南')),
      createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6', marginBottom: '8px' } },
        t('填入任一厂商的 API Key 即可（Agnes / DeepSeek / Qwen / 豆包 / MiniMax 等；插件包里不含任何 Key）；Ollama 免 Key；口播 TTS 另需 MIMO_API_KEY。Key 可在上方厂商密钥或 DSH 设置里配置，也可写进本机 '),
        createElement('code', null, envPath),
        t('（如 AGNES_API_KEY=sk-...）。Agnes 的图 / 视频有免费额度，其余厂商按量计费。'),
      ),
      createElement('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
        createElement('a', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          href: AGNES_PLATFORM_URL,
          target: '_blank',
          rel: 'noopener noreferrer',
        }, t('Agnes 平台')),
        createElement('a', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          href: AGNES_DOCS_URL,
          target: '_blank',
          rel: 'noopener noreferrer',
        }, t('文档')),
      ),
      createElement('div', { style: { marginTop: '8px' } },
        createElement('button', {
          className: 'agnes-btn agnes-btn-sm agnes-btn-ghost agnes-btn-full',
          onClick: onToggleGuide,
        }, guideOpen ? t('收起 Key 指引') : t('首次使用？如何获取 / 配置 Key')),
      ),
    ),

    createElement('div', { className: 'agnes-setting-group' },
      createElement('div', { className: 'agnes-setting-group-title' },
        t('可用模型（共 {0} 个）', [nAll + customModels.length])),
      createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6' } },
        t('文本 {0} 个 · 图像 {1} 个 · 视频 {2} 个', [nText, nImage, nVideo]) +
        (customModels.length > 0 ? t(' · 自定义 {0} 个', [customModels.length]) : ''),
      ),
      createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6', margin: '4px 0 10px' } },
        t('「内置」= 插件内置的模型清单（免选型号），仍需你在 DSH 里配好对应厂商的 Key（Agnes 2.5 与 3.0 同属 Agnes 平台，共用一个 Key）；「需 Key」= 需在对应厂商申请后配置到 DSH；「自定义」= 你自己添加的模型。计费另见「免费 / 按量」。'),
      ),

      createElement('div', { style: { fontWeight: 600, fontSize: '12px', margin: '8px 0 6px' } }, t('文本模型（{0}）', [nText])),
      ...modelRows(textModels),

      createElement('div', { style: { fontWeight: 600, fontSize: '12px', margin: '14px 0 6px' } }, t('图像模型（{0}）', [nImage])),
      ...modelRows(imageModels),

      createElement('div', { style: { fontWeight: 600, fontSize: '12px', margin: '14px 0 6px' } }, t('视频模型（{0}）', [nVideo])),
      ...modelRows(videoModels),
    ),

    createElement('div', { className: 'agnes-setting-group' },
      createElement('div', { className: 'agnes-setting-group-title' }, t('自定义模型（{0}）', [customModels.length])),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
        style: { marginBottom: '8px' },
        onClick: onOpenAddModel,
      }, t('+ 添加模型')),
      customModels.length > 0
        ? createElement('div', { className: 'agnes-custom-model-list' },
            ...customModels.map(model =>
              createElement('div', { key: model.id, className: 'agnes-custom-model-item' },
                createElement('div', { className: 'agnes-custom-model-info' },
                  createElement('div', { className: 'agnes-custom-model-name' }, model.name),
                  createElement('div', { className: 'agnes-custom-model-meta' }, `${model.type} · ${model.base_url}`),
                ),
                createElement('button', {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  onClick: () => onRemoveCustomModel(model.id),
                }, '🗑'),
              ),
            ),
          )
        : createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', padding: '8px 0' } },
            t('暂无自定义模型。添加后可在模型选择器里直接选用。'),
          ),
    ),

    createElement(TaskNotifyCard),

    createElement('div', { className: 'agnes-setting-group' },
      createElement('div', { className: 'agnes-setting-group-title' }, t('关于')),
      createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: '1.6' } },
        createElement('div', null, t('版本: {0}', [PRODUCT_NAME])),
        createElement('div', null, t('支持多家厂商图片/视频生成')),
        createElement('div', null, t('每个模型有独立的尺寸白名单')),
        createElement('div', null, t('可添加自定义 API 兼容模型')),
        createElement('div', { style: { marginTop: '6px' } },
          keyStatus === 'ready' ? t('Agnes API Key：已配置')
            : keyStatus === 'missing' ? t('Agnes API Key：未配置')
              : t('Agnes API Key：未检测'),
        ),
      ),
    ),
  )
}

/**
 * 「添加自定义模型」弹窗。未打开时返回 null。
 * @param props - 草稿、变更回调与提交/关闭回调。
 */
export function AddModelModal(props: AddModelModalProps): unknown {
  const { open, draft, onDraftChange, onClose, onConfirm } = props
  if (!open) return null

  return createElement('div', {
    className: 'agnes-modal-backdrop',
    onClick: onClose,
  }, createElement('div', {
    className: 'agnes-modal',
    onClick: (e: Event) => e.stopPropagation(),
  },
    createElement('div', { className: 'agnes-modal-header' },
      createElement('span', null, t('添加自定义模型')),
      createElement('button', {
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        onClick: onClose,
      }, '✕'),
    ),
    createElement('div', { className: 'agnes-modal-body' },
      createElement('div', { className: 'agnes-form-group' },
        createElement('label', { className: 'agnes-form-label' }, t('模型 ID')),
        createElement('input', {
          className: 'agnes-form-input',
          value: draft.id,
          onChange: (e: Event) => onDraftChange({ ...draft, id: (e.target as HTMLInputElement).value }),
          placeholder: t('如 custom-image-1'),
        }),
      ),
      createElement('div', { className: 'agnes-form-group' },
        createElement('label', { className: 'agnes-form-label' }, t('显示名称')),
        createElement('input', {
          className: 'agnes-form-input',
          value: draft.name,
          onChange: (e: Event) => onDraftChange({ ...draft, name: (e.target as HTMLInputElement).value }),
          placeholder: t('如 My Custom Image Model'),
        }),
      ),
      createElement('div', { className: 'agnes-form-group' },
        createElement('label', { className: 'agnes-form-label' }, t('类型')),
        createElement('select', {
          className: 'agnes-form-select',
          value: draft.type,
          onChange: (e: Event) => onDraftChange({ ...draft, type: (e.target as HTMLSelectElement).value as 'text' | 'image' | 'video' }),
        },
          createElement('option', { value: 'image' }, t('图片')),
          createElement('option', { value: 'video' }, t('视频')),
          createElement('option', { value: 'text' }, t('文本')),
        ),
      ),
      createElement('div', { className: 'agnes-form-group' },
        createElement('label', { className: 'agnes-form-label' }, t('接口地址（Base URL）')),
        createElement('input', {
          className: 'agnes-form-input',
          value: draft.base_url,
          onChange: (e: Event) => onDraftChange({ ...draft, base_url: (e.target as HTMLInputElement).value }),
          placeholder: 'https://api.example.com/v1',
        }),
      ),
      createElement('div', { className: 'agnes-form-group' },
        createElement('label', { className: 'agnes-form-label' }, t('API Key（可选）')),
        createElement('input', {
          className: 'agnes-form-input',
          value: draft.api_key,
          onChange: (e: Event) => onDraftChange({ ...draft, api_key: (e.target as HTMLInputElement).value }),
          placeholder: 'sk-...',
          type: 'password',
        }),
      ),
    ),
    createElement('div', { className: 'agnes-modal-footer' },
      createElement('button', {
        className: 'agnes-btn agnes-btn-secondary',
        onClick: onClose,
      }, t('取消')),
      createElement('button', {
        className: 'agnes-btn agnes-btn-primary',
        onClick: onConfirm,
      }, t('添加')),
    ),
  ))
}
