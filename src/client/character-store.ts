/**
 * 1.7.0 · 角色卡（客户端轻量 store）。
 *
 * 角色卡页与生图 / 生视频页的「角色卡」选择器共用同一份列表：页里新建 / 编辑 /
 * 删除后，另一个页签不用刷新就能看到。数据真实来源是宿主 `/agnes-studio/api/characters`
 * （落盘在 dataRoot/characters.json）。
 */

const API = '/agnes-studio/api/characters'

export interface CharacterCard {
  id: string
  name: string
  prompt: string
  refImages: string[]
  tags: string[]
  createdAt: number
  updatedAt: number
}

export interface CharacterInput {
  id?: string
  name: string
  prompt: string
  refImages: string[]
  tags: string[]
}

let list: CharacterCard[] = []
let loaded = false
let inflight: Promise<CharacterCard[]> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const fn of [...listeners]) {
    try { fn() } catch (error) { console.warn('[dsh-agnes-studio] character listener failed:', error) }
  }
}

/** 当前缓存的角色列表（同步读，供初始 state 用）。 */
export function getCharacters(): CharacterCard[] {
  return list
}

/** 订阅角色列表变化；返回退订函数。 */
export function subscribeCharacters(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

async function failText(resp: Response): Promise<string> {
  try {
    const data = await resp.json() as { error?: string }
    if (typeof data.error === 'string' && data.error !== '') return data.error
  } catch { /* ignore */ }
  return `请求失败（HTTP ${resp.status}）`
}

/** 从宿主拉一次最新列表；并发调用共用同一个请求。 */
export function refreshCharacters(): Promise<CharacterCard[]> {
  if (inflight !== null) return inflight
  inflight = (async () => {
    try {
      const resp = await fetch(API, { credentials: 'same-origin' })
      if (!resp.ok) throw new Error(await failText(resp))
      const data = await resp.json() as { characters?: CharacterCard[] }
      list = Array.isArray(data.characters) ? data.characters : []
      loaded = true
      notify()
      return list
    } finally {
      inflight = null
    }
  })()
  return inflight
}

/** 首次使用时拉一次（已加载过就不重复打接口）。 */
export function ensureCharactersLoaded(): void {
  if (loaded || inflight !== null) return
  void refreshCharacters().catch(() => { /* 接口失败不阻塞生图页；使用时会有提示 */ })
}

/** 新建或更新一张角色卡。 */
export async function saveCharacter(input: CharacterInput): Promise<CharacterCard> {
  const resp = await fetch(API, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!resp.ok) throw new Error(await failText(resp))
  const data = await resp.json() as { character?: CharacterCard }
  if (data.character === undefined) throw new Error('角色保存失败：宿主没有返回角色数据')
  await refreshCharacters()
  return data.character
}

/** 删除一张角色卡。 */
export async function removeCharacter(id: string): Promise<void> {
  const resp = await fetch(`${API}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  })
  if (!resp.ok) throw new Error(await failText(resp))
  await refreshCharacters()
}
