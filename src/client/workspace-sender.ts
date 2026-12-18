/**
 * 1.4.0 · 「无会话可发」出口：用官方 `uiWorkspace.startSession` 新建/打开一个
 * 空白会话并把提示词放进草稿（`whenDraftExists: 'append'`）。
 *
 * 背景：面板是全局浮层，可以在没有任何会话时打开；此时面板桥（panel-bridge）
 * 拿不到会话作用域的 sender。panel.tsx 会退到这里：由官方工作区导航创建或
 * 复用空白会话，再把文字作为草稿带进去，用户确认后自己发送。
 *
 * 服务缺失 / 调用失败一律返回 false（绝不抛）：面板按钮据此显示「无法新建会话」，
 * 而不是让整个面板崩掉。
 */

interface WorkspaceStarterLike {
  startSession?: (
    workspaceId?: unknown,
    options?: { prompt?: string; whenDraftExists?: 'keep' | 'replace' | 'append' },
  ) => void
}

let starter: WorkspaceStarterLike | undefined

/**
 * 注入官方 `uiWorkspace` 服务（由 client/index.ts 在 `ctx.inject(['uiWorkspace'])`
 * 就绪后调用）。
 * @param workspace - `uiWorkspace` 服务；传 undefined 清除。
 * @returns 清理函数：只在当前绑定的还是这次传入的服务时才清除（作用域重建安全）。
 */
export function setWorkspaceStarter(workspace: unknown): () => void {
  const next = workspace as WorkspaceStarterLike | undefined
  if (next === undefined || next === null) {
    starter = undefined
    return () => {}
  }
  if (typeof next !== 'object' || typeof next.startSession !== 'function') return () => {}
  starter = next
  return () => {
    if (starter === next) starter = undefined
  }
}

/** 当前是否已经接上工作区发送通道（供面板显示/诊断）。 */
export function hasWorkspaceStarter(): boolean {
  return starter !== undefined && typeof starter.startSession === 'function'
}

/**
 * 在没有会话 sender 时，把提示词放进新会话 / 空白会话的草稿。
 * @param text - 提示词正文；空白文本直接返回 false。
 * @returns 成功发起会话导航返回 true；服务缺失、文本为空或调用抛错返回 false。
 */
export async function startSessionWithPrompt(text: string): Promise<boolean> {
  if (typeof text !== 'string' || text.trim() === '') return false
  const workspace = starter
  if (workspace === undefined || typeof workspace.startSession !== 'function') return false
  try {
    workspace.startSession(undefined, { prompt: text, whenDraftExists: 'append' })
    return true
  } catch (error) {
    console.warn('[dsh-agnes-studio] uiWorkspace.startSession failed; prompt not delivered:', error)
    return false
  }
}
