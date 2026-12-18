/**
 * 1.4.0 · 全局快捷键（`ctx.shortcuts`）：`studio.toggle` 打开/关闭影视工具。
 *
 * 六个设备 profile 都显式声明默认键位：
 *  - desktop 三个平台：Cmd/Ctrl + Alt + J；
 *  - web macOS / Windows：Mod + Alt + J（Web 允许的两修饰键组合）；
 *  - web Linux：Web/Linux 只接受 Mod+Slash、Mod+Shift+Comma、Mod+Shift+Period，
 *    Slash 被「快捷键速查」占用、Period 被 Inspector 占用，所以用 Mod+Shift+Comma。
 * 注册会校验全平台默认值并拒绝冲突；任何冲突/不支持都 catch 后跳过，绝不让
 * 插件 apply 失败（用户可在 DSH 快捷键设置里自行改键）。
 */
import { t } from './i18n.ts'

export interface StudioShortcutBinding {
  readonly code: string
  readonly modifiers: readonly string[]
}

/** 六个 profile 的默认绑定。 */
export function buildStudioShortcutDefaults(): Record<string, StudioShortcutBinding> {
  const desktop: StudioShortcutBinding = { code: 'KeyJ', modifiers: ['primary', 'alt'] }
  const webPrimary: StudioShortcutBinding = { code: 'KeyJ', modifiers: ['primary', 'alt'] }
  return {
    'desktop:macos': { ...desktop },
    'desktop:windows': { ...desktop },
    'desktop:linux': { ...desktop },
    'web:macos': { ...webPrimary },
    'web:windows': { ...webPrimary },
    'web:linux': { code: 'Comma', modifiers: ['primary', 'shift'] },
  }
}

/**
 * 向 `ctx.shortcuts` 注册 `studio.toggle`。
 * @param shortcuts - 官方 shortcuts 服务。
 * @param toggle - 切换面板显隐。
 * @returns 注销函数；服务缺失/冲突/不支持返回空操作（告警后跳过）。
 */
export function registerStudioShortcut(shortcuts: unknown, toggle: () => void): () => void {
  try {
    const service = shortcuts as { register?: (command: unknown) => unknown } | null | undefined
    if (service === null || service === undefined || typeof service.register !== 'function') return () => {}
    const dispose = service.register({
      id: 'studio.toggle',
      label: () => t('打开/关闭影视工具'),
      aliases: ['agnes studio'],
      defaults: buildStudioShortcutDefaults(),
      regions: ['page', 'editable', 'terminal'],
      modals: [],
      resolve: () => ({
        status: 'handled' as const,
        run: () => {
          try {
            if (typeof toggle === 'function') toggle()
          } catch (error) {
            console.warn('[dsh-agnes-studio] toggle from shortcut failed:', error)
          }
        },
      }),
    })
    return typeof dispose === 'function' ? dispose as () => void : () => {}
  } catch (error) {
    console.warn('[dsh-agnes-studio] studio shortcut skipped (conflict or unsupported default):', error)
    return () => {}
  }
}
