/**
 * dsh-agnes-studio host half — multi-vendor edition.
 *
 * Registers JSON-RPC proxy endpoints so the client-side panel can call
 * Agnes AI / DeepSeek / Qwen / Doubao / MiniMax / Ollama APIs without
 * exposing any API key to the browser. Also announces the plugin to
 * agents via a system-prompt section.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-credentials'
import { handleDramaRoute, rehydrateDramas, resolveDramaMedia, type DramaHost } from './drama-engine.js'
import { applySameOriginCors, checkOutboundUrl, containedPath, isSafeId, safeBasename } from './http-guard.js'
import { handleAnchorRoute, rehydrateAnchors, resolveAnchorMedia, type AnchorHost } from './anchor-engine.js'
import { handleBgVideoRoute, rehydrateBgVideos, type BgVideoHost } from './bgvideo-engine.js'
import { handleMvRoute, rehydrateMvTasks, type MvHost } from './mv-engine.js'
import { handleNovelSplitRoute, handleDeaiRoute, rehydrateNovelSplit, type NovelSplitHost } from './novel-split-engine.js'
import { handleToolboxRoute, rehydrateToolbox, type ToolboxHost } from './toolbox-engine.js'
import { handleVideoparseRoute, handleVptRoute, rehydrateVideoparse, renderAnalysisReport, type VideoparseHost } from './videoparse-engine.js'
import { buildGifFromRels, buildGifFromVideo } from './gif-engine.js'
import { exportProjectEpub } from './epub-engine.js'
import { deleteCharacter, listCharacters, saveCharacter } from './character-store.js'
import { burnSubtitles, concatClips, composeReady, kenBurnsClip } from './video-compose.js'
import {
  brollIndexPath, downloadPexels, loadBrollIndex, matchBroll, removeBrollAsset, scanBroll, searchPexels,
} from './broll-engine.js'
import { alignLyrics, cuesToLrc, cuesToSrt } from './lyric-align.js'
import { acquireKey, describePool, poolSize, reportKeyResult } from './key-pool.js'
import { comfyCheckpoints, comfyGenerate, comfyModelsForPicker, comfyStatus, loadComfyConfig, saveComfyConfig } from './comfyui-engine.js'
import { findLocalPresetByModelId } from './localgen-presets.js'
import {
  cancelLocalGenJob, getLocalGenJob, getLocalGenState, installedLocalModelEntries, isLocalPresetInstalled,
  locateLocalComfyDir, parseLocalPlatform, readLocalGenLogs, startBootstrapJob, startInstallJob,
  startLocalComfy, startModelJob, stopLocalComfy, updateLocalGenConfig,
} from './localgen-engine.js'
import { runAnimate } from './animate-engine.js'
import { CAPABILITY_FALLBACK, CAPABILITY_LABEL, modelFor } from './model-defaults.js'
import { handleWechatRoute, handleLocalfilesRoute, rehydrateWechat, rehydrateLocalfiles, type WechatHost } from './wechat-engine.js'
import { COVER_STYLES, analyzeNovelFile, buildCoverPrompt } from './cover-engine.js'
import { handlePromptExpertRoute, generatePromptExpert, EXPERT_TYPES } from './prompt-expert-engine.js'
import {
  isAllowedStoryRoot, evaluateStoryRoot, listDshWorkspaces, detectCreativeProjects, listEntries, readText, writeText,
  createProject, safeJoin,
} from './ohstory-fs.js'

// 创作台路径白名单判定对外可见：smoke 测试要在非 Windows 上验证 Windows 规则。
export { isAllowedStoryRoot, evaluateStoryRoot, safeJoin }
import { anchorDir, dataRoot, ffmpegStatus, interpolateFps, probeSuperResolution, superResolve } from './ffmpeg.js'
import type { V14Host } from './v14-host.js'
import { handleStorageRoute } from './routes-storage.js'
import { handleAudioRoute } from './routes-audio.js'
import { handleMarketRoute } from './routes-market.js'
import { registerDramaAgentTools } from './drama-tools.js'
import { statSync, createReadStream, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve as resolvePath, sep } from 'node:path'
import { VENDOR_BASE_URLS, getVendorFromModel } from './vendors.js'
import {
  KNOWN_VENDORS, configFilePath, describeVendors, findCustomModel, loadModelConfig,
  normalizeCustomModel, probeEndpoint, resolveKeyWithConfig, saveModelConfig, vendorBaseUrl,
  type CustomModelConfig, type ModelConfigFile,
} from './model-config-engine.js'
import {
  ALLOWED_FRAME_COUNTS, buildImageMessages, buildVideoMessages, callVisionModel,
  extractFrames, materializeDataUrl, normalizeTarget, probeDuration,
} from './vpt-engine.js'
// agent 工具三件套与更新检查：都只依赖宿主已有的能力，见各自文件头的说明。
import { agentDir, listMediaIndex, registerAgentTools, saveAgentMedia, type AgentCallOptions, type AgentToolHost } from './agent-tools.js'
import { applyUpdate, describeUpdate, startUpdateCheck, stopUpdateCheck } from './update-check.js'
import { pickBest, scoreAesthetics, scoreImages } from './quality-engine.js'
import { renderCrops } from './crop-engine.js'
// 供冒烟脚本直接从构建产物驱动宿主侧能力（只做本插件自己模块的 re-export）。
export { registerAgentTools } from './agent-tools.js'
export { applyUpdate, checkForUpdate, currentVersion, describeUpdate, isNewerVersion } from './update-check.js'
// 1.3.0 W3：新引擎能力对外可见，供 smoke-ui13 从 lib/index.js 直接断言。
export { parseAestheticsResponse, pickBest, scoreAesthetics, scoreImage, scoreImages } from './quality-engine.js'
export { PLATFORM_PROFILES } from './crop-engine.js'
export { interpolateFps, probeSuperResolution, superResolve } from './ffmpeg.js'
// 官方「插件配置」卡片的 schema。schemastery 是 devDependency，tsdown 会把它打进
// bundle（自带一份，不依赖宿主版本），因此这里必须是**静态** import。
import z from '@deepseek-ai/schemastery'

// ═══════════════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════════════

/** Stable cordis plugin name. */
export const name = 'agnes-studio'

/** Required services. */
export const inject = ['webServer', 'systemPrompt', 'credentials']

/** Platform registration URL (Agnes) —— 提示词与客户端常量都以它为准。 */
const AGNES_PLATFORM_URL = 'https://platform.agnes-ai.cn'

/** Model-facing announcement. */
const AGNES_STUDIO_GUIDANCE =
  '本机已安装 dsh-agnes-studio 插件（泡泡猫的影视工具）：侧边栏「🎬 泡泡猫的影视工具」入口打开影视工具面板（内部即 Agnes 创意工作站）。' +
  '能力：文生图、图生图、多图合成、文生视频、图生视频、剧本导入（.txt/.md/.json）、故事板编排。' +
  '多厂商支持：面板现已支持 Agnes / DeepSeek / Qwen / 豆包(Doubao) / MiniMax / Ollama 六大厂商的文本、图像和视频模型，' +
  '代理端点自动按模型名路由到对应厂商 API。' +
  '限制：面板为全局浮层，不影响对话框；API Key 由宿主进程读取，浏览器不接触。' +
  `首次使用需要对应厂商的 API Key：Agnes 在 ${AGNES_PLATFORM_URL} 注册；` +
  '其他厂商各自的 Key 写入 .env（如 DEEPSEEK_API_KEY=sk-...）或在 DSH 设置里的模型页填入（同一个名字 DEEPSEEK_API_KEY）。' +
  'Ollama 无需 Key，需本地运行 11434 端口。' +
  '本插件同时附带 Oh Story 的创作技能与工具（原 @oh-story/dsh 不再是独立插件行），共 37 个技能——' +
  '短剧 11 个（short-drama 及其 develop/write/assets/image-prompts/storyboard/video-prompts/produce/edit/review/novel-analyze）、' +
  '网文 13 个（story 及其 long/short 拆文与写作、封面、去 AI 味、导入、审查、扫榜）、' +
  '视频解说 6 个（video-understanding/script/cut/voiceover/assemble/recap）、' +
  '小说改游戏 7 个（novel-to-game 及其 analyze/concept/world-design/art-direction/build/qa），' +
  '以及 oh_story_role、oh_story_production、oh_story_bundled_reference 三个工具。' +
  '注意：Oh Story 的图形工作台页签已从面板撤下（功能不完善），上述技能仍可正常使用；' +
  '短剧项目的创作真相是项目目录里 剧集/EPxxx 的五份 Markdown，直接编辑文件即可。' +
  '用户提到「泡泡猫的影视工具 / Agnes 创意站 / 创意工作站 / 生图 / 生视频 / agnes studio / 短剧插件 / short 插件 / oh-story / 短剧 / 漫剧 / 视频解说 / 小说改游戏」时即指本插件，可引导其从侧边栏入口打开；' +
  '短剧项目的创作真相仍是项目目录里 剧集/EPxxx 的五份 creator-first Markdown（剧本/视觉设定/分镜/图片提示词/视频提示词），由上述技能维护。' +
  '生成视频、短剧成片、封面或投稿包并落盘后，如果当前会话有 present 工具，请用它交付最重要的 1–4 个文件（路径用工具返回的绝对路径）；' +
  '图片已在对话里显示，无需重复 present。等最终文件完成后再调用，不要用它替代工具结果。'

const SECTION_ORDER = 310

// ═══════════════════════════════════════════════════════════════════════
// 官方「插件配置」卡片（T3）
//
// 【为什么】DSH 设置 → 插件 → 插件配置 是官方的凭据入口，用户在那里填的 Key
// 由 Host 校验、按 `role('secret')` 打码、走 credentials 落盘，比本插件自己在
// 面板里存一份更规范。
//
// 【怎么保证老用户不丢 Key —— 这是本段最重要的约束】
//   * **读取优先旧存储**：resolveApiKeyForVendor 的顺序是
//     面板旧存储(model-config.json) → 本卡片 → DSH 凭据 → 环境变量。
//     老用户的 Key 在旧存储里，永远不会因为卡片是空的而读不到。
//   * **双写**：卡片一有值就同步写进旧存储（mirrorCardIntoLegacy），于是两条
//     存储最终一致，任何一条单独被清掉都不会让 Key 消失。
//   * **绝不删除/清空旧存储**：卡片里是空值时直接跳过，不做任何删除动作。
//   * **迁移期不打扰用户**：界面上只说「两种方式都有效」，不出现「迁移」字样。
// ═══════════════════════════════════════════════════════════════════════

/**
 * 即时字段的读取面：`.get()` 拿当前值。
 *
 * 本地声明而不 `import type { Volatile } from '@deepseek-ai/cordis'`：本插件
 * 锁定的 cordis 4.0.2 还没把这个类型转发出来（DSH 自带的是 4.1.0），导入会直接
 * 报「没有导出成员」。运行时由 schemastery 的 `createVolatile` 造出真正的对象。
 */
interface VolatileField<T> { get(): T }

export interface Config {
  agnesApiKey: VolatileField<string | undefined>
  deepseekApiKey: VolatileField<string | undefined>
  qwenApiKey: VolatileField<string | undefined>
  doubaoApiKey: VolatileField<string | undefined>
  minimaxApiKey: VolatileField<string | undefined>
  ollamaBaseUrl: VolatileField<string | undefined>
}

/**
 * 卡片字段声明。
 *
 * `role('secret')` 让值**永远不进表单响应**（浏览器只看得到「已配置」），
 * `volatile()` 让字段成为可热更新的引用（改完不用重启 DSH）。
 */
export const Config = z.object({
  agnesApiKey: z.string().role('secret').volatile(),
  deepseekApiKey: z.string().role('secret').volatile(),
  qwenApiKey: z.string().role('secret').volatile(),
  doubaoApiKey: z.string().role('secret').volatile(),
  minimaxApiKey: z.string().role('secret').volatile(),
  ollamaBaseUrl: z.string().volatile(),
})

/** 当前卡片配置（apply 时写入）；插件未拿到 config 时保持 undefined。 */
let cardConfig: Config | undefined

/**
 * 读一个卡片字段，永远返回字符串（读不到 / 抛错都是空串）。
 *
 * 空串在双写与 Key 解析里都代表「用户没填」——**不等于「用户想清除」**，
 * 这是「绝不删除旧存储」这条约束能成立的前提。
 */
function readCardField(field: VolatileField<string | undefined> | undefined): string {
  try {
    const value = field?.get?.()
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    // 卡片还没装载、字段被 Host 判为非法、或 config根本没传进来
    return ''
  }
}

/** 卡片字段 → 厂商键（ollama 的 baseUrl 单独处理）。 */
const CARD_VENDOR_FIELDS: Array<[keyof Config, string]> = [
  ['agnesApiKey', 'agnes'],
  ['deepseekApiKey', 'deepseek'],
  ['qwenApiKey', 'qwen'],
  ['doubaoApiKey', 'doubao'],
  ['minimaxApiKey', 'minimax'],
]

/**
 * 双写的「卡片 → 旧存储」方向。
 *
 * 三件事必须同时成立，缺一个都会丢数据：
 *   1. 只在卡片**有值**时才写（空值跳过，绝不因此清掉旧存储）；
 *   2. 值相同就不写（避免每次事件都触发一次磁盘写）；
 *   3. 整个过程 try/catch —— 双写失败只影响「两处暂时不一致」，
 *      绝不能让读取或面板报错。
 */
function mirrorCardIntoLegacy(config: Config | undefined): void {
  if (config === undefined) return
  try {
    const file = loadModelConfig()
    let changed = false
    for (const [field, vendor] of CARD_VENDOR_FIELDS) {
      const value = readCardField(config[field])
      if (value === '') continue
      if (file.vendors[vendor]?.apiKey === value) continue
      file.vendors[vendor] = { ...(file.vendors[vendor] ?? {}), apiKey: value }
      changed = true
    }
    const ollamaUrl = readCardField(config.ollamaBaseUrl)
    if (ollamaUrl !== '' && file.vendors.ollama?.baseUrl !== ollamaUrl) {
      file.vendors.ollama = { ...(file.vendors.ollama ?? {}), baseUrl: ollamaUrl }
      changed = true
    }
    if (changed) saveModelConfig(file)
  } catch {
    // 双写失败不致命：读取链还有卡片、凭据、环境变量三层兜底
  }
}

/** 从卡片取某个厂商的 Key（读取链的第 0.5 层，见 resolveApiKeyForVendor）。 */
function readCardKey(vendor: string): string {
  if (cardConfig === undefined) return ''
  const entry = CARD_VENDOR_FIELDS.find(([, name]) => name === vendor)
  if (entry === undefined) return ''
  return readCardField(cardConfig[entry[0]])
}

/**
 * 旧存储（面板「设置 → 模型配置」写下的 model-config.json）里有没有这家的 Key。
 *
 * 只用于**展示层**的「模型能不能用」判断：getKeyStatus 刻意只看凭据与环境变量
 * （它的语义是「DSH 层面配了没」，冒烟测试也按这个语义写），而面板内配置的
 * Key 是否可用属于另一件事，所以在 /api/models 这一处单独补上。
 */
function hasLegacyKey(vendor: string): boolean {
  try {
    const key = loadModelConfig().vendors[vendor]?.apiKey
    return typeof key === 'string' && key !== ''
  } catch {
    return false
  }
}


// ═══════════════════════════════════════════════════════════════════════
// Vendor routing
// ═══════════════════════════════════════════════════════════════════════

/** Get vendor base URL, with optional custom override. */
function getVendorBaseUrl(vendor: string, customUrl?: string): string {
  if (customUrl) return customUrl
  return VENDOR_BASE_URLS[vendor] || VENDOR_BASE_URLS.agnes
}

/**
 * Join a vendor base URL with a client endpoint without duplicating or losing
 * the API version segment.
 *
 * The base URLs above already carry a version (`.../v1`, `.../api/v3`), while
 * clients also send fully-qualified endpoints (`/v1/images/generations`,
 * `/v2/video_generation`). Naive concatenation produced `.../v1/v1/...`, which
 * Agnes answered with 404 — every image/video call from the panel failed.
 *
 * Rules:
 *   base .../v1 + /v1/images/...   → .../v1/images/...   (version deduped)
 *   base .../v1 + /images/...      → .../v1/images/...
 *   base .../v1 + /v2/video_gen    → .../v2/video_gen    (endpoint version wins)
 *   base .../v1 + /agnesapi?...    → .../v1/agnesapi?...
 */
export function buildUpstreamUrl(baseUrl: string, endpoint: string): string {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  const ep = '/' + String(endpoint || '').replace(/^\/+/, '')
  const baseVersion = base.match(/\/(v\d+[a-z0-9]*)$/i)
  const endpointVersion = ep.match(/^\/(v\d+[a-z0-9]*)(\/|$)/i)
  if (baseVersion && endpointVersion) {
    // The endpoint states its own version: drop the base's version segment.
    return base.slice(0, base.length - baseVersion[0].length) + ep
  }
  return base + ep
}

/**
 * 安全地取一个可选服务。
 *
 * Cordis 里直接写 `ctx.llm` 会在没有声明 inject 的情况下抛
 * 「cannot get property "llm" without inject」—— 注意这**不是** undefined，
 * 而是异常。可选依赖一律走这里：先试 ctx.get()，再兜底属性访问，全程 try/catch。
 */
function optionalService(ctx: Context, name: string): unknown {
  const reader = ctx as unknown as { get?: (key: string) => unknown }
  if (typeof reader.get === 'function') {
    try {
      const value = reader.get(name)
      if (value !== undefined) return value
    } catch { /* 某些版本对未声明服务也会抛 */ }
  }
  try {
    return (ctx as unknown as Record<string, unknown>)[name]
  } catch {
    return undefined
  }
}

// ═══════════════════════════════════════════════════════════════════════
// API Key resolution
// ═══════════════════════════════════════════════════════════════════════

/**
 * Resolve the API key for a specific vendor.
 * Priority: vendor-specific credential → vendor-specific env → Agnes fallback → error.
 */
/** 记录每个厂商最近一次解析出来的 KEY（供 vendorFetch 上报冷却）。 */
const currentKeyByVendor = new Map<string, string>()

/**
 * 读一条凭据，返回可直接使用的 Key 字符串。
 *
 * 两个坑（issue #3）：
 * ① `credentials.resolve(ref)` 返回的是 `{ value, source }`，**不是字符串**。
 *    此前写的 `typeof resolved === 'string'` 恒为 false，凭据分支等于死代码，
 *    用户把 Key 存进凭据也永远读不到。
 * ② ref 名必须匹配 `/^[A-Za-z_][A-Za-z0-9_]*$/`，连字符不合法。此前拼的
 *    `agnes-api-key` 不但存不进去，写进 .credentials.yaml 还会让整份文件解析抛错。
 *    统一改用 `<VENDOR>_API_KEY`：它与环境变量同名，也与 DSH 设置页写凭据时
 *    用的名字一致（设置页把厂商名大写后接 _API_KEY），一个名字两处通用。
 */
async function readCredential(ctx: Context, ref: string): Promise<string | undefined> {
  try {
    const hit = (await ctx.credentials.resolve(ref)) as unknown
    // 旧宿主可能直接返回字符串，先兼容；返回形状变了也在这里兜住。
    if (typeof hit === 'string' && hit.length > 0) return hit
    const value = (hit as { value?: unknown } | undefined)?.value
    if (typeof value === 'string' && value.length > 0) return value
  } catch { /* 凭据服务没有这个名字，或宿主版本不支持 */ }
  return undefined
}

async function resolveApiKeyForVendor(ctx: Context, vendor: string, modelId = ''): Promise<string> {
  // 池子里有多把 KEY 时优先轮换（限流按账号算，多账号 ≈ 多倍并发）。
  try {
    const pooled = acquireKey(vendor)
    if (pooled.source === 'pool') {
      currentKeyByVendor.set(vendor, pooled.key)
      return pooled.key
    }
  } catch { /* 池子为空，继续走原来的解析链 */ }

  // Ollama doesn't need a key
  if (vendor === 'ollama') return 'ollama'

  // 0. 插件自己的模型配置（「设置 → 模型配置」里填的，或自定义模型自带的 Key）。
  //    放在最前面：用户刚在面板里填的 Key 必须立刻生效，不能等重启。
  //    ⚠ 顺序即契约（T3 双写）：**旧存储优先**。老用户的 Key 都在 model-config.json
  //    里，卡片是后来新增的一处来源，绝不能因为卡片存在就把旧存储挤掉。
  try {
    const resolved = await resolveKeyWithConfig(
      loadModelConfig(),
      vendor,
      modelId,
      // resolveKeyWithConfig 的顺序是「自定义模型 → 旧存储 → 这个回调 → 环境变量」，
      // 所以把卡片插在这里 = 旧存储之后、DSH 凭据之前，正好是第 0.5 层。
      async (key) => {
        const cardKey = readCardKey(vendor)
        if (cardKey !== '') return cardKey
        return readCredential(ctx, key)
      },
    )
    return resolved.key
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('API Key 未配置')) throw error
    // 配置读取/解析出问题不该挡住后面凭据与环境变量的正常路径
  }

  // 0.5 官方「插件配置」卡片（只有上一步因非「未配置」原因失败时才会走到这里）
  const cardKey = readCardKey(vendor)
  if (cardKey !== '') return cardKey

  // 1. 厂商自己的凭据（名字与下面的环境变量同名，见 readCredential 注释）
  const envKey = `${vendor.toUpperCase()}_API_KEY`
  const fromCredential = await readCredential(ctx, envKey)
  if (fromCredential !== undefined) return fromCredential

  // 2. 厂商自己的环境变量（.env 由 loadLayeredEnv 落进 process.env）
  const ambient = process.env[envKey]
  if (ambient !== undefined && ambient.length > 0) return ambient

  // NOTE: there is deliberately NO cross-vendor fallback to the Agnes key.
  // Each vendor has its own endpoint, so sending the Agnes key to DeepSeek/Qwen
  // just produces an opaque 401 far from the real cause. Fail here instead, with
  // the exact key name the user must configure.

  throw new Error(
    `${vendor} API Key 未配置：请在 DSH 设置里的模型页填入 ${envKey}，或在本机 .env 写入 ${envKey}=...。` +
    (vendor === 'agnes' ? ` Agnes Key 也可在 ${AGNES_PLATFORM_URL} 注册获取。` : ''),
  )
}

/**
 * Get key configuration status for all vendors (never exposes actual keys).
 */
async function getKeyStatus(ctx: Context): Promise<Record<string, { configured: boolean; source: string | null; envKey: string; credentialKey: string }>> {
  const vendors = ['agnes', 'deepseek', 'qwen', 'doubao', 'minimax', 'ollama']
  const status: Record<string, { configured: boolean; source: string | null; envKey: string; credentialKey: string }> = {}

  for (const vendor of vendors) {
    if (vendor === 'ollama') {
      status[vendor] = { configured: true, source: 'built-in', envKey: '', credentialKey: '' }
      continue
    }
    // 凭据与环境变量同名：设置页存的名字就是读的名字（issue #3）
    const envKey = `${vendor.toUpperCase()}_API_KEY`
    const fromCredential = await readCredential(ctx, envKey)
    if (fromCredential !== undefined) {
      status[vendor] = { configured: true, source: 'credentials', envKey, credentialKey: envKey }
      continue
    }
    // Check vendor-specific env
    const ambient = process.env[envKey]
    if (ambient !== undefined && ambient.length > 0) {
      status[vendor] = { configured: true, source: 'env', envKey, credentialKey: envKey }
      continue
    }
    // A vendor is configured ONLY by its own credential/env. Having an Agnes
    // key does not make DeepSeek usable — report it as unconfigured so the
    // panel tells the truth.
    status[vendor] = { configured: false, source: null, envKey, credentialKey: envKey }
  }
  return status
}

// ═══════════════════════════════════════════════════════════════════════
// Model options
// ═══════════════════════════════════════════════════════════════════════

const TEXT_MODEL_OPTIONS: Record<string, string> = {
  'agnes-3.0-flash': 'Agnes 3.0 Flash (推荐)',
  'agnes-2.5-flash': 'Agnes 2.5 Flash',
  'MiniMax-M3': 'MiniMax M3',
  'deepseek-v4-flash': 'DeepSeek V4 Flash',
  'deepseek-chat': 'DeepSeek Chat',
  'deepseek-reasoner': 'DeepSeek Reasoner',
  'qwen-turbo': 'Qwen Turbo',
  'qwen-plus': 'Qwen Plus',
}

const IMAGE_MODEL_OPTIONS: Record<string, string> = {
  'agnes-image-2.5-flash': 'Agnes Image 2.5 Flash (推荐)',
  'agnes-image-2.1-flash': 'Agnes Image 2.1 Flash',
  'agnes-image-2.0-flash': 'Agnes Image 2.0 Flash',
  'doubao-seedream-3-0': '豆包 Seedream 3.0',
  'minimax-image-01': 'MiniMax Image 01',
  'qwen-image-plus': 'Qwen Image Plus',
}

const VIDEO_MODEL_OPTIONS: Record<string, string> = {
  'agnes-video-2.5-flash': 'Agnes Video 2.5 Flash (推荐)',
  'agnes-video-2.5': 'Agnes Video 2.5',
  'MiniMax-H3': 'MiniMax H3',
  'agnes-video-v2.0': 'Agnes Video 2.0',
  'minimax-video-01': 'MiniMax Video 01',
  'doubao-seaweed-t2v': '豆包 Seaweed T2V',
  'doubao-seedance-2.5': '豆包 Seedance 2.5（原生音频）',
}

/** Supported image sizes per model prefix. */
const IMAGE_MODEL_SIZE_SUPPORTED: Record<string, string[]> = {
  'agnes-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
  'doubao-seedream': ['1024x1024', '864x1152', '1152x864', '1280x720', '720x1280'],
  'minimax-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
  'qwen-image': ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'],
}
const DEFAULT_IMAGE_SIZES = ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280']

function getImageSizeOptions(model: string): string[] {
  if (!model) return DEFAULT_IMAGE_SIZES
  const m = model.toLowerCase()
  for (const [prefix, sizes] of Object.entries(IMAGE_MODEL_SIZE_SUPPORTED)) {
    if (m.startsWith(prefix)) return [...sizes, ...DEFAULT_IMAGE_SIZES.filter(s => !sizes.includes(s))]
  }
  return DEFAULT_IMAGE_SIZES
}

// ═══════════════════════════════════════════════════════════════════════
// HTTP helpers
// ═══════════════════════════════════════════════════════════════════════

/** Read the full request body as a string. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Generic fetch with timeout and bounded retries.
 *
 * Agnes occasionally answers 5xx with "请求上游失败，请稍后重试" — a transient
 * upstream hiccup that succeeds on retry. Only clearly transient failures are
 * retried, and only when the caller says the call is safe to repeat:
 *   - network/abort errors (the request never produced a result)
 *   - 5xx / 429 for idempotent endpoints (e.g. image generation)
 * Video submission is deliberately NOT retried by default: a duplicate submit
 * would create a second task and burn quota.
 */
/**
 * 从请求 URL 反推厂商，并把结果回报给 KEY 池（用于冷却）。
 *
 * 只在 URL 能对应到已知厂商时才上报，识别不出来就静默跳过 —— 宁可少记一次，
 * 也不要记错厂商把正常 KEY 冻住。
 */
function reportPoolResult(url: string, status: number): void {
  try {
    const known = ['agnes', 'deepseek', 'qwen', 'doubao', 'minimax', 'mimo', 'ollama']
    const lower = url.toLowerCase()
    for (const vendor of known) {
      const host = VENDOR_BASE_URLS[vendor] ?? ''
      if (host !== '' && lower.includes(host.replace(/^https?:\/\//, ''))) {
        const entry = currentKeyByVendor.get(vendor)
        if (entry !== undefined) reportKeyResult(vendor, entry, status)
        return
      }
    }
  } catch { /* 观测失败不影响主流程 */ }
}

async function vendorFetch(
  url: string,
  opts: {
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
    retries?: number
  } = {},
): Promise<unknown> {
  const { timeoutMs = 120_000, retries = 0, ...fetchOpts } = opts
  const maxAttempts = Math.max(1, retries + 1)
  let lastError: Error = new Error('请求失败')

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const resp = await fetch(url, { ...fetchOpts, signal: controller.signal })
      if (resp.ok) {
        reportPoolResult(url, resp.status)
        return await resp.json()
      }

      reportPoolResult(url, resp.status)
      const text = await resp.text().catch(() => '')
      const err = new Error(`API ${resp.status}: ${text.slice(0, 500)}`)
      const transient = resp.status >= 500 || resp.status === 429
      lastError = err
      if (!transient || attempt === maxAttempts - 1) throw err
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e))
      lastError = err
      // Re-throw immediately when this is the final attempt.
      if (attempt === maxAttempts - 1) throw err
    } finally {
      clearTimeout(timer)
    }
    // Backoff: 1.2s, 2.4s, … keeps transient upstream hiccups recoverable.
    await new Promise(r => setTimeout(r, 1200 * Math.pow(2, attempt)))
  }
  throw lastError
}

// ═══════════════════════════════════════════════════════════════════════
// JSON helper
// ═══════════════════════════════════════════════════════════════════════

function jsonResponse(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function textResponse(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(text)
}

/**
 * T1 归档路由的硬超时（毫秒）。
 *
 * 8 秒是跨包契约里定死的值：归档是「生成成功后」的补充动作，宁可放弃这次归档
 * （前端回落到厂商 URL），也不能让面板的一次保存转圈 60 秒。
 */
const AGENT_SAVE_TIMEOUT_MS = 8_000

/**
 * T1 产物总览索引的硬超时（毫秒）。
 *
 * 扫描本身是同步 IO，超时**掐不断**已经开跑的遍历（事件循环被占着，定时器
 * 只能在扫描结束后才有机会跑）；这层 race 兜住的是「将来扫描一旦变慢/变成
 * 异步」的场景。真正限制成本的是 limit 封顶 1000 与 collect 的预算上限。
 */
const MEDIA_INDEX_TIMEOUT_MS = 8_000

/**
 * 给一个 promise 套硬超时：到点就按 `onTimeout` 的原因 reject。
 *
 * 【为什么连这个都要】T1 的归档路由要求「8 秒上限」，而底下的 `fetch` 自己也
 * 有超时；两层之间还隔着落盘写盘。只靠 fetch 的超时，一个卡在 writeFileSync
 * 上的请求照样能把响应拖死。
 *
 * 【为什么不产生 unhandled rejection】无论先超时还是先 settle，都会给原 promise
 * 挂上处理函数 —— 先超时后失败的那次 reject 落在已注册的 handler 上，被吞掉
 * 而不是变成未处理拒绝。
 */
function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms)
    promise.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

/**
 * Stream a local media file with HTTP Range support.
 * Ranges matter: without them the browser cannot seek in the generated video.
 */
function serveMediaFile(req: IncomingMessage, res: ServerResponse, file: string): void {
  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(file)
  } catch {
    textResponse(res, 404, 'media not found')
    return
  }
  if (!stat.isFile()) {
    textResponse(res, 404, 'media not found')
    return
  }
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
  const type = ext === '.mp4' ? 'video/mp4'
    : ext === '.webm' ? 'video/webm'
    : ext === '.wav' ? 'audio/wav'
    : ext === '.mp3' ? 'audio/mpeg'
    : ext === '.png' ? 'image/png'
    : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
    // T3 字幕交付物：给对 MIME，浏览器才肯当 `<track>` 读（WebVTT 尤其挑 text/vtt）
    : ext === '.vtt' ? 'text/vtt; charset=utf-8'
    : ext === '.srt' ? 'application/x-subrip; charset=utf-8'
    : ext === '.ass' || ext === '.ssa' ? 'text/x-ssa; charset=utf-8'
    // 1.2.0 交付物：spec-report.json / publish-copy.txt 要能在浏览器里直接打开看
    : ext === '.json' ? 'application/json; charset=utf-8'
    : ext === '.txt' ? 'text/plain; charset=utf-8'
    : 'application/octet-stream'

  const range = req.headers?.range
  if (typeof range === 'string') {
    const m = /bytes=(\d*)-(\d*)/.exec(range)
    if (m) {
      const start = m[1] === '' ? Math.max(0, stat.size - Number(m[2] || 0)) : Number(m[1])
      const end = m[2] === '' || m[1] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1)
      if (Number.isFinite(start) && start <= end && start < stat.size) {
        res.writeHead(206, {
          'content-type': type,
          'content-length': String(end - start + 1),
          'content-range': `bytes ${start}-${end}/${stat.size}`,
          'accept-ranges': 'bytes',
          'cache-control': 'no-cache',
        })
        createReadStream(file, { start, end }).pipe(res)
        return
      }
    }
  }

  res.writeHead(200, {
    'content-type': type,
    'content-length': String(stat.size),
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
  })
  createReadStream(file).pipe(res)
}

// ═══════════════════════════════════════════════════════════════════════
// 1.3.0 W3：本地媒体 ref 解析 / 反向 URL 映射
// ═══════════════════════════════════════════════════════════════════════

/**
 * 解析结果：客户端传进来的 ref 统一收敛成「已存在的绝对路径 + 可访问 URL」。
 *
 * 【为什么只认这两种形态】新接口（质量评分 / 一版多裁 / 插帧 / 超分）会把文件
 * 真的交给 ffmpeg 或视觉模型；如果接受任意本机绝对路径，等于把整个文件系统
 * 变成可读面。只接受：
 *   1) 本插件的媒体 URL `/agnes-studio/api/media/...`（可带 http://host 前缀）；
 *   2) 相对 dataRoot 的落盘路径 `agent/...`、`dramas/<id>/...`、`anchors/<id>/...`。
 * 所有路径都再过一遍 containedPath / resolveDramaMedia / resolveAnchorMedia，
 * 与媒体路由共用同一套防穿越规则。
 */
type LocalMediaKind = 'agent' | 'drama' | 'anchor'

interface ResolvedMediaRef {
  abs: string
  kind: LocalMediaKind
  /** drama / anchor 的 id；agent 为空串。 */
  id: string
  /** 所属根目录（agentDir / dramaDir(id) / anchorDir(id)）下的相对路径（POSIX 斜杠）。 */
  name: string
  /** 浏览器可直接打开的媒体 URL。 */
  url: string
}

type MediaRefOutcome =
  | { ok: true; ref: ResolvedMediaRef }
  | { ok: false; status: number; error: string }

const MEDIA_URL_PREFIX = '/agnes-studio/api/media/'

/** 编码一段相对路径（逐段 encodeURIComponent，保留 `/`）。 */
function encodeMediaPath(name: string): string {
  return name.split('/').filter(s => s !== '').map(encodeURIComponent).join('/')
}

/**
 * 绝对路径 → 媒体路由 URL（反向映射）。
 *
 * 规则与 `/agnes-studio/api/media/` 媒体路由保持一致：
 *   agent/**        → /agnes-studio/api/media/agent/<rel>
 *   dramas/<id>/**  → /agnes-studio/api/media/<id>/<rel>
 *   anchors/<id>/<file> → /agnes-studio/api/media/anchor/<id>/<file>
 * 其余目录（compose / covers / …）没有对应路由，返回空串 —— 不给 404 链接。
 */
function mediaUrlOfPath(absPath: string): string {
  const root = resolvePath(dataRoot())
  const target = resolvePath(absPath)
  const rel = relative(root, target).split(sep).join('/')
  if (rel === '' || rel === '..' || rel.startsWith('../') || rel.startsWith('/')) return ''
  const parts = rel.split('/')
  if (parts[0] === 'agent' && parts.length >= 2) {
    return `${MEDIA_URL_PREFIX}agent/${parts.slice(1).map(encodeURIComponent).join('/')}`
  }
  if (parts[0] === 'dramas' && parts.length >= 3) {
    return `${MEDIA_URL_PREFIX}${encodeURIComponent(parts[1]!)}/${parts.slice(2).map(encodeURIComponent).join('/')}`
  }
  // 口播媒体路由只放行单层文件名（resolveAnchorMedia 用 basename），子目录不生成链接
  if (parts[0] === 'anchors' && parts.length === 3) {
    return `${MEDIA_URL_PREFIX}anchor/${encodeURIComponent(parts[1]!)}/${encodeURIComponent(parts[2]!)}`
  }
  return ''
}

/**
 * 把客户端 ref 解析成本地文件；不满足条件返回可读的 400/404（不抛）。
 */
function resolveMediaRef(raw: unknown): MediaRefOutcome {
  const input = typeof raw === 'string' ? raw.trim() : ''
  if (input === '') {
    return { ok: false, status: 400, error: 'ref 为空：需要 /agnes-studio/api/media/... 或相对 dataRoot 的路径（如 agent/images/x.png）' }
  }
  let pathPart = input
  if (/^https?:\/\//i.test(input)) {
    try { pathPart = new URL(input).pathname } catch {
      return { ok: false, status: 400, error: `ref 不是合法 URL：${input.slice(0, 120)}` }
    }
  }
  let kind: LocalMediaKind | null = null
  let id = ''
  let name = ''
  // 媒体 URL 形态（兼容带 query/hash）
  if (pathPart.startsWith(MEDIA_URL_PREFIX)) {
    const rest = pathPart.slice(MEDIA_URL_PREFIX.length).replace(/[?#][\s\S]*$/, '')
    let segs: string[]
    try { segs = rest.split('/').map(decodeURIComponent) } catch {
      return { ok: false, status: 400, error: 'ref 的 URL 编码不合法' }
    }
    if (segs[0] === 'agent' && segs.length >= 2) {
      kind = 'agent'; name = segs.slice(1).join('/')
    } else if (segs[0] === 'anchor' && segs.length >= 3) {
      kind = 'anchor'; id = segs[1]!; name = segs.slice(2).join('/')
    } else if (segs[0] !== 'agent' && segs[0] !== 'anchor' && segs.length >= 2) {
      kind = 'drama'; id = segs[0]!; name = segs.slice(1).join('/')
    } else {
      return { ok: false, status: 400, error: `无法识别的媒体地址：${input.slice(0, 120)}` }
    }
  } else {
    // dataRoot 相对路径形态（不接收任意绝对路径）
    let decoded = pathPart
    try { decoded = decodeURIComponent(pathPart) } catch { /* 保留原样，交给后续校验拒绝 */ }
    decoded = decoded.replace(/\\/g, '/').replace(/^\.\//, '')
    if (decoded.startsWith('/') || /^[A-Za-z]:/.test(decoded)) {
      return { ok: false, status: 400, error: '只接受媒体 URL 或相对 dataRoot 的路径（如 agent/images/x.png），不接受任意绝对路径' }
    }
    const segs = decoded.split('/').filter(s => s !== '')
    if (segs[0] === 'agent' && segs.length >= 2) {
      kind = 'agent'; name = segs.slice(1).join('/')
    } else if (segs[0] === 'dramas' && segs.length >= 3) {
      kind = 'drama'; id = segs[1]!; name = segs.slice(2).join('/')
    } else if (segs[0] === 'anchors' && segs.length >= 3) {
      kind = 'anchor'; id = segs[1]!; name = segs.slice(2).join('/')
    } else {
      return {
        ok: false, status: 400,
        error: `无法识别的 ref：${input.slice(0, 120)}（需要 /agnes-studio/api/media/... 或 agent/...、dramas/<id>/... 相对路径）`,
      }
    }
  }
  // 逐段校验：与 containedPath 同口径，空段 / . / .. 一律拒绝
  const nameSegs = name.split('/')
  if (nameSegs.length === 0 || nameSegs.some(s => s === '' || s === '.' || s === '..')) {
    return { ok: false, status: 400, error: `ref 路径不合法：${input.slice(0, 120)}` }
  }
  let abs: string | null = null
  if (kind === 'agent') {
    abs = containedPath(agentDir(), ...nameSegs)
    if (abs !== null) {
      try { if (!statSync(abs).isFile()) abs = null } catch { abs = null }
    }
  } else if (kind === 'drama') {
    if (!isSafeId(id)) return { ok: false, status: 400, error: `短剧 id 不合法：${id}` }
    abs = resolveDramaMedia(id, name)
  } else if (kind === 'anchor') {
    if (!isSafeId(id)) return { ok: false, status: 400, error: `口播任务 id 不合法：${id}` }
    if (name !== safeBasename(name)) {
      return { ok: false, status: 400, error: '口播媒体只放行单层文件名（不支持子目录）' }
    }
    abs = resolveAnchorMedia(id, name)
  }
  if (abs === null) {
    return { ok: false, status: 404, error: `ref 对应的文件不存在：${input.slice(0, 160)}` }
  }
  const url = kind === 'agent'
    ? `${MEDIA_URL_PREFIX}agent/${encodeMediaPath(name)}`
    : kind === 'drama'
      ? `${MEDIA_URL_PREFIX}${encodeURIComponent(id)}/${encodeMediaPath(name)}`
      : `${MEDIA_URL_PREFIX}anchor/${encodeURIComponent(id)}/${encodeURIComponent(name)}`
  return { ok: true, ref: { abs, kind, id, name, url } }
}

/**
 * 把客户端给的参考图读成字节，供「本地 ComfyUI」上传（图生图底图）。
 * 支持 data:image/...;base64、本插件媒体 URL / 相对 dataRoot 路径、外网 http(s)。
 * 超过 25MB 拒绝，避免把超大图片塞给 ComfyUI 与宿主内存。
 */
async function readImageBytesForLocal(raw: string): Promise<{ data: Buffer; filename: string }> {
  const value = String(raw ?? '').trim()
  if (value === '') throw new Error('参考图为空')
  const dataUrl = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value)
  if (dataUrl !== null) {
    const ext = dataUrl[1]!.toLowerCase() === 'jpeg' ? 'jpg' : dataUrl[1]!.toLowerCase()
    const data = Buffer.from(dataUrl[2]!.replace(/\s+/g, ''), 'base64')
    if (data.length === 0) throw new Error('参考图是空的')
    if (data.length > 25 * 1024 * 1024) throw new Error('参考图超过 25MB，无法上传到 ComfyUI')
    return { data, filename: `agnes-ref-${Date.now().toString(36)}.${ext}` }
  }
  // 本插件媒体 URL 或 dataRoot 相对路径
  const local = resolveMediaRef(value)
  if (local.ok) {
    const data = readFileSync(local.ref.abs)
    if (data.length === 0) throw new Error('参考图文件是空的')
    if (data.length > 25 * 1024 * 1024) throw new Error('参考图超过 25MB，无法上传到 ComfyUI')
    const ext = extname(local.ref.name).toLowerCase()
    return { data, filename: `agnes-ref-${Date.now().toString(36)}${['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? ext : '.png'}` }
  }
  if (/^https?:\/\//i.test(value)) {
    const checked = checkOutboundUrl(value)
    if (!checked.ok) throw new Error(`参考图地址不可用：${checked.reason}`)
    const resp = await fetch(checked.url.toString(), { signal: AbortSignal.timeout(20_000) })
    if (!resp.ok) throw new Error(`下载参考图失败：HTTP ${resp.status}`)
    const data = Buffer.from(await resp.arrayBuffer())
    if (data.length === 0) throw new Error('参考图是空的')
    if (data.length > 25 * 1024 * 1024) throw new Error('参考图超过 25MB，无法上传到 ComfyUI')
    const ct = (resp.headers.get('content-type') ?? '').toLowerCase()
    const ext = ct.includes('jpeg') || ct.includes('jpg') ? '.jpg' : ct.includes('webp') ? '.webp' : '.png'
    return { data, filename: `agnes-ref-${Date.now().toString(36)}${ext}` }
  }
  throw new Error(local.error !== '' ? local.error : '无法读取参考图')
}

/** 解析「1024x1024」尺寸（兼容 × 号）；解析不了返回 null。 */
function parseComfySize(raw: unknown): { width: number; height: number } | null {
  const m = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(String(raw ?? '').trim())
  if (m === null) return null
  return { width: Number(m[1]), height: Number(m[2]) }
}

/** 从请求体里取 ref 列表（refs / urls / rels 任一，兼容客户端旧写法）。 */
function extractRefList(body: Record<string, unknown>): { ok: true; list: unknown[] } | { ok: false; error: string } {
  const raw = Array.isArray(body.refs) ? body.refs
    : Array.isArray(body.urls) ? body.urls
      : Array.isArray(body.rels) ? body.rels
        : null
  if (raw === null) return { ok: false, error: '缺少 refs（字符串数组；也兼容 urls / rels 字段）' }
  return { ok: true, list: raw }
}

/** 解析 JSON 请求体；空 body 当 {}，非法 JSON 返回可读错误。 */
function parseJsonBody(raw: string): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  if (raw.trim() === '') return { ok: true, body: {} }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '请求体必须是 JSON 对象' }
    }
    return { ok: true, body: parsed as Record<string, unknown> }
  } catch {
    return { ok: false, error: '请求体不是合法 JSON' }
  }
}

/** 视频扩展名集合：一版多裁 / 插帧只面向视频成片（超分另有图片白名单）。 */
const VIDEO_FILE_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.flv', '.ts', '.wmv'])

// ═══════════════════════════════════════════════════════════════════════
// 上游调用（面板代理与 agent 工具共用的唯一入口）
// ═══════════════════════════════════════════════════════════════════════

/**
 * 打一次厂商 API：解析 Key → 拼端点 → 带超时/重试请求。
 *
 * 抽出来的唯一理由是**让工具与面板走同一条路**：如果工具自己拼 URL、自己解析
 * Key，两边迟早会漂移成「面板能出图、工具报 404」这种最难查的问题。
 * 端点拼接（buildUpstreamUrl）、Key 池回报（reportPoolResult）与重试策略都
 * 没有改动，只是从 /api/proxy 里搬到了这里。
 */
async function callVendorApi(ctx: Context, opts: AgentCallOptions): Promise<unknown> {
  const { endpoint, params, method, vendor, model = '', timeoutMs, retries } = opts
  const config = loadModelConfig()
  const customModel = model !== '' ? findCustomModel(config, model) : undefined
  const apiKey = await resolveApiKeyForVendor(ctx, vendor, model)
  // 端点只由服务端配置决定：调用方（面板或工具）都不允许指定 baseUrl，
  // 否则本机任意一页都能让这里把真实 Key 以 Bearer 发到自己控制的地址。
  const baseUrl = customModel?.baseUrl ?? vendorBaseUrl(config, vendor)
  const url = buildUpstreamUrl(baseUrl, endpoint)
  const upstreamMethod = method === 'GET' ? 'GET' : 'POST'

  // Agnes 偶发 5xx「请求上游失败，请稍后重试」，重试一次就好；但**视频提交
  // 绝不重试**（重复提交 = 第二个任务 + 二次扣额度），生图可以（幂等）。
  const isImageGen = /\/images\/generations/.test(endpoint)
  const isVideoSubmit = /\/videos\/?$/.test(endpoint) && upstreamMethod === 'POST'
  const effectiveRetries = retries
    ?? (isVideoSubmit ? 0 : (isImageGen ? 3 : (upstreamMethod === 'GET' ? 2 : 0)))

  return vendorFetch(url, {
    method: upstreamMethod,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: upstreamMethod === 'GET' ? undefined : JSON.stringify(params ?? {}),
    timeoutMs: timeoutMs || 120_000,
    retries: effectiveRetries,
  })
}

// ═══════════════════════════════════════════════════════════════════════
// Plugin entry
// ═══════════════════════════════════════════════════════════════════════

/**
 * Mount the multi-vendor API proxy routes and agent announcement.
 *
 * @param ctx - 插件上下文。
 * @param config - 官方「插件配置」卡片的即时字段（见 Config 段）。离线冒烟会只传
 *                 ctx，所以这里必须容忍 undefined。
 */
export function apply(ctx: Context, config?: Config): void {
  // ── 官方「插件配置」卡片（T3）────────────────────────────────────────
  // 先记下来再做任何事：Key 解析（readCardKey）与双写（mirrorCardIntoLegacy）
  // 都读这个模块级引用。
  cardConfig = config
  // 启动时先把卡片里已有的值同步进旧存储一次 —— 这样「用户上次在卡片里填的 Key」
  // 即使本次没有任何编辑事件也会立刻可用（不依赖 loader 是否补发事件）。
  mirrorCardIntoLegacy(config)
  // 之后每次卡片编辑都再同步一次。事件名用字符串 + 宽松类型：
  // `loader/volatile-update` 由 cordis-plugin-loader 声明，而本插件没有把它列为
  // 依赖，直接写进 ctx.on 的泛型参数会报「无法赋给已知事件名」。
  try {
    const emitter = ctx as unknown as { on?: (event: string, listener: () => void) => unknown }
    emitter.on?.('loader/volatile-update', () => { mirrorCardIntoLegacy(cardConfig) })
  } catch {
    // 没有 loader 服务（精简 profile / 冒烟）时静默跳过：双写只是锦上添花
  }

  // ── 更新检查（T2）────────────────────────────────────────────────────
  // 首查延后 90s、全程不 await：启动路径上没有任何网络 I/O。
  ctx.effect(
    () => {
      startUpdateCheck(ctx)
      return () => stopUpdateCheck()
    },
    'dsh-agnes-studio: update check',
  )

  // ── agent 工具三件套（T1）────────────────────────────────────────────
  // tools 服务不在 inject 里：拿不到就一把工具都不注册，但**面板照常可用**。
  // （冒烟测试的桩 ctx 就没有 services，这里必须是软依赖。）
  const tools = optionalService(ctx, 'tools') as
    { register?: (definition: unknown) => () => void } | undefined
  const toolHost: AgentToolHost = {
    resolveKey: (vendor, modelId) => resolveApiKeyForVendor(ctx, vendor, modelId ?? ''),
    call: (options: AgentCallOptions) => callVendorApi(ctx, options),
  }
  registerAgentTools(ctx, tools, toolHost)

  // ── 1.4.0 E2：短剧 Agent 工具组（对话读写短剧项目，付费走审批）──────
  // 工具只需要 resolveKey / call / resolveCredential；视觉与语音调用只在 HTTP
  // 路由里用，这里放会抛可读错误的占位实现。
  {
    const toolV14Host: V14Host = {
      resolveKey: (vendor) => resolveApiKeyForVendor(ctx, vendor),
      call: async (vendor, endpoint, opts = {}) => {
        const apiKey = await resolveApiKeyForVendor(ctx, vendor)
        const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
        const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
        return vendorFetch(url, {
          method: upstreamMethod,
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
          timeoutMs: opts.timeoutMs || 120_000,
        })
      },
      resolveCredential: async (_name, envName) => {
        const fromCredential = await readCredential(ctx, envName)
        if (fromCredential !== undefined) return fromCredential
        const ambient = process.env[envName]
        if (ambient !== undefined && ambient.length > 0) return ambient
        throw new Error(`未配置 ${envName}：请在 DSH 设置里的模型页填入，或在本机 .env 写入 ${envName}=...。`)
      },
      callVision: async () => { throw new Error('视觉调用仅在 HTTP 路由中可用') },
      callSpeech: async () => { throw new Error('语音识别仅在 HTTP 路由中可用') },
    }
    registerDramaAgentTools(ctx, tools, toolV14Host)
  }

  // 本服务对外宣称的地址，用来判定「同源」。取不到就退回 localhost 判定。
  let selfOrigin = ''
  try { selfOrigin = String(ctx.webServer.getOrigin() || '') } catch { selfOrigin = '' }

  // ── Restore drama tasks from disk ───────────────────────────────
  rehydrateDramas()
  rehydrateAnchors()
  rehydrateBgVideos()
  rehydrateMvTasks()
  rehydrateNovelSplit()
  rehydrateToolbox()
  rehydrateVideoparse()
  rehydrateWechat()
  rehydrateLocalfiles()

  // ── API endpoints ────────────────────────────────────────────────
  ctx.effect(
    () => {
      const handler = async (req: IncomingMessage, res: ServerResponse) => {
        const method = req.method ?? 'GET'
        const reqUrl = new URL(req.url ?? '/', 'http://dsh.invalid')
        const path = reqUrl.pathname
        // 引擎内部用 url.searchParams 读 ?task_id= 等查询参数，
        // 因此这两个引擎必须收到「含 query」的路径（pathname 会丢掉它）。
        const pathWithQuery = reqUrl.pathname + reqUrl.search

        // CORS：只对同源页面放行（此前是 *，等于把本地接口对任意网页公开）
        const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : ''
        const corsOk = applySameOriginCors({
          origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
          host: hostHeader,
          'x-forwarded-proto': typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'] : undefined,
        }, res)
        if (!corsOk) {
          textResponse(res, 403, 'cross-origin request rejected')
          return
        }
        // DNS rebinding 防护：攻击者可以让自己的域名解析到 127.0.0.1，
        // 此时 Origin 与 Host 都是它自己的域名，同源检查会通过。
        // 所以还要求 Host 的主机名是本机回环，或与本服务宣称的地址一致。
        if (hostHeader !== '') {
          const hostName = hostHeader.replace(/:\d+$/, '').toLowerCase()
          const selfHost = (() => { try { return new URL(selfOrigin).hostname.toLowerCase() } catch { return '' } })()
          const loopback = hostName === '127.0.0.1' || hostName === 'localhost' || hostName === '[::1]' || hostName === '::1'
          if (!loopback && hostName !== selfHost) {
            textResponse(res, 403, 'unexpected host header')
            return
          }
        }

        if (method === 'OPTIONS') {
          res.writeHead(204)
          res.end()
          return
        }

        // ── VPT：图片 → 提示词 ─────────────────────────────────────────
        if (path === '/agnes-studio/api/vpt/image' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as {
              image?: string; target?: string; lang?: string; model?: string
            }
            if (!body.image) {
              jsonResponse(res, 400, { error: '缺少 image（base64 data URL）' })
              return
            }
            const model = body.model || 'agnes-2.5-flash'
            const vendor = getVendorFromModel(model)
            const apiKey = await resolveApiKeyForVendor(ctx, vendor)
            const baseUrl = VENDOR_BASE_URLS[vendor] || VENDOR_BASE_URLS.agnes
            const target = normalizeTarget(body.target)
            const lang = body.lang === 'en' ? 'en' : 'zh'
            const prompt = await callVisionModel(
              baseUrl, apiKey, model, buildImageMessages(target, lang, body.image),
            )
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ prompt, target, model }))
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
          }
          return
        }

        // ── VPT：视频 → 提示词 ─────────────────────────────────────────
        if (path === '/agnes-studio/api/vpt/video' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as {
              video?: string; frames?: number; target?: string; lang?: string; model?: string
            }
            if (!body.video) {
              jsonResponse(res, 400, { error: '缺少 video（base64 data URL 或本机路径）' })
              return
            }
            // 允许直接传本机路径：面板里选完文件拿到的就是路径，没必要让前端先读成 base64
            if (!body.video.startsWith('data:')) {
              try {
                const { readFile: readLocal } = await import('node:fs/promises')
                const ext = (body.video.split('.').pop() ?? 'mp4').toLowerCase()
                const mime = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4'
                const bytes = await readLocal(body.video)
                body.video = `data:${mime};base64,${bytes.toString('base64')}`
              } catch (error) {
                jsonResponse(res, 400, {
                  error: `读不到视频文件：${error instanceof Error ? error.message : String(error)}`,
                })
                return
              }
            }
            const wantFrames = ALLOWED_FRAME_COUNTS.includes((body.frames ?? 6) as 4 | 6 | 8)
              ? (body.frames as number) : 6
            const model = body.model || 'agnes-2.5-flash'
            const vendor = getVendorFromModel(model)
            const apiKey = await resolveApiKeyForVendor(ctx, vendor)
            const baseUrl = VENDOR_BASE_URLS[vendor] || VENDOR_BASE_URLS.agnes
            const target = normalizeTarget(body.target)
            const lang = body.lang === 'en' ? 'en' : 'zh'
            const src = await materializeDataUrl(body.video)
            try {
              const duration = await probeDuration(src.path)
              if (!duration) throw new Error('无法读取视频时长，可能不是有效的视频文件')
              const frames = await extractFrames(src.path, wantFrames, duration)
              if (!frames.length) throw new Error('抽帧失败：无法从该视频读出任何帧')
              const prompt = await callVisionModel(
                baseUrl, apiKey, model,
                buildVideoMessages(frames.length, duration, target, lang, frames),
              )
              res.writeHead(200, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ prompt, target, model, frames: frames.length, duration }))
            } finally {
              await src.cleanup()
            }
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }))
          }
          return
        }

        // ── GET /agnes-studio/api/status — Key status for all vendors ───
        if (path === '/agnes-studio/api/status') {
          if (method !== 'GET' && method !== 'POST') {
            return textResponse(res, 405, 'method not allowed')
          }
          const vendors = await getKeyStatus(ctx)
          // Backward-compatible top-level fields (old clients check these)
          const agnesStatus = vendors.agnes ?? { configured: false, source: null }
          jsonResponse(res, 200, {
            configured: agnesStatus.configured,
            source: agnesStatus.source,
            vendors,
            platformUrl: AGNES_PLATFORM_URL,
          })
          return
        }

        // ── GET /agnes-studio/api/models — Available model options ──────
        if (path === '/agnes-studio/api/models') {
          if (method !== 'GET' && method !== 'POST') {
            return textResponse(res, 405, 'method not allowed')
          }
          // 用户自定义模型并入清单（同名时以用户配置为准）
          const cfg = loadModelConfig()
          const merge = (
            base: Record<string, string>,
            kind: 'text' | 'image' | 'video',
          ): Record<string, string> => {
            const out: Record<string, string> = { ...base }
            for (const model of cfg.customModels) {
              if (model.kind === kind) out[model.id] = `${model.name}（自定义）`
            }
            return out
          }
          // 哪些内置模型现在**真的能用**：厂商有 Key 才算。
          // 否则下拉里会列出一堆没配 Key 的模型，选中就报错（用户反馈）。
          const keyStatus = await getKeyStatus(ctx)
          // 「这个模型现在能不能用」要把**面板内配置**也算进来：旧存储与官方
          // 插件配置卡片。getKeyStatus 只看凭据/环境变量（那是 DSH 层面的语义），
          // 不补这一段的话，用户按 T3 的指引把 Key 填进卡片后，下拉里依然全是
          // 「未配置」置灰项 —— 卡片就白填了。
          for (const vendor of Object.keys(keyStatus)) {
            if (vendor === 'ollama' || keyStatus[vendor].configured) continue
            const inLegacy = hasLegacyKey(vendor)
            const inCard = readCardKey(vendor) !== ''
            if (inLegacy || inCard) {
              keyStatus[vendor] = {
                ...keyStatus[vendor],
                configured: true,
                source: inLegacy ? 'file' : 'card',
              }
            }
          }
          const vendorReady = (vendor: string): boolean => keyStatus[vendor]?.configured === true
          const unavailableModels: string[] = []
          const markUnavailable = (options: Record<string, string>): void => {
            for (const id of Object.keys(options)) {
              const vendor = getVendorFromModel(id)
              if (vendor !== 'ollama' && !vendorReady(vendor)) unavailableModels.push(id)
            }
          }
          markUnavailable(TEXT_MODEL_OPTIONS)
          markUnavailable(IMAGE_MODEL_OPTIONS)
          markUnavailable(VIDEO_MODEL_OPTIONS)

          // 1.8.0 · 本地 ComfyUI：checkpoint 作为生图页的模型来源（comfyui:<checkpoint>）。
          // 未配置/连不上时最多等 1.5s（内部有 15s 短缓存），不影响模型列表接口整体可用性。
          const imageModels = merge(IMAGE_MODEL_OPTIONS, 'image')
          const comfyCfg = loadComfyConfig()
          const comfyConfiguredNow = comfyCfg.baseUrl.trim() !== ''
          let comfyReachable = false
          let comfyCheckpoints: string[] = []
          // 1.9.0 · 已安装的本地预设模型（sd15-lcm / flux2-klein-4b）：哪怕 ComfyUI 没开，
          // 只要模型文件齐全也列出来（方便用户直接选，启动后门就能用）。
          for (const entry of installedLocalModelEntries()) imageModels[entry.id] = entry.label
          if (comfyConfiguredNow) {
            const picked = await comfyModelsForPicker(comfyCfg)
            comfyReachable = picked.reachable
            const names = new Set(picked.checkpoints)
            if (comfyCfg.checkpoint.trim() !== '') names.add(comfyCfg.checkpoint.trim())
            comfyCheckpoints = [...names]
            for (const ck of comfyCheckpoints) imageModels[`comfyui:${ck}`] = `本地 · ${ck}`
          }

          jsonResponse(res, 200, {
            unavailableModels,
            configuredVendors: Object.keys(keyStatus).filter(v => vendorReady(v)),
            capabilityDefaults: {
              defaults: loadModelConfig().defaults ?? {},
              effectiveDefaults: { text: modelFor('text'), vision: modelFor('vision'), image: modelFor('image'), video: modelFor('video'), tts: modelFor('tts') },
              fallback: CAPABILITY_FALLBACK,
              labels: CAPABILITY_LABEL,
            },
            textModels: merge(TEXT_MODEL_OPTIONS, 'text'),
            imageModels,
            videoModels: merge(VIDEO_MODEL_OPTIONS, 'video'),
            imageSizes: DEFAULT_IMAGE_SIZES,
            comfyui: { configured: comfyConfiguredNow, reachable: comfyReachable, checkpoints: comfyCheckpoints },
          })
          return
        }

        // ── 模型配置（厂商密钥 / 自定义模型）────────────────────────────
        // 这是「设置 → 模型配置」的后端。别处一律不落明文密钥到浏览器：
        // 读接口只返回打码形态，写接口只收不还。
        if (path === '/agnes-studio/api/model-config' && method === 'GET') {
          try {
            const config = loadModelConfig()
            const credentialResolver = async (key: string): Promise<string | undefined> => readCredential(ctx, key)
            const vendors = await describeVendors(config, credentialResolver)

            // DSH 自己配置好的厂商与模型：只读展示，让用户知道"这里还有一份"，
            // 避免以为插件没读到他填的 Key。
            let dsh: {
              available: boolean
              providers: Array<{ id: string; name: string; models: string[]; error?: string }>
            } = { available: false, providers: [] }
            const llm = optionalService(ctx, 'llm') as {
              listProviders?: () => Array<{ id?: string; name?: string }>
              listModels?: (provider: string) => Promise<Array<{ id: string; name?: string }>>
            } | undefined
            if (llm !== undefined && typeof llm.listProviders === 'function') {
              try {
                const providers = llm.listProviders()
                const rows: Array<{ id: string; name: string; models: string[]; error?: string }> = []
                for (const provider of providers) {
                  // 关键：listModels 收的是**路由 id**（LlmProviderInfo.id），
                  // 不是展示名 name。此前优先用 name，绝大多数厂商都查不到模型 ——
                  // 界面就显示「未列出模型」，看起来像没读到配置。
                  const routeId = String(provider.id ?? '')
                  const displayName = String(provider.name ?? provider.id ?? '')
                  if (routeId === '') continue
                  let models: string[] = []
                  let error: string | undefined
                  if (typeof llm.listModels === 'function') {
                    try {
                      const list = await llm.listModels(routeId)
                      models = list.map(m => m.id).slice(0, 40)
                    } catch (e) {
                      // 别再吞掉原因：适配器抛错（缺 Key、端点 404、厂商不暴露 /models）
                      // 都要能在界面上看见，否则用户只会以为"没读取出来"。
                      error = e instanceof Error ? e.message : String(e)
                    }
                  } else {
                    error = '宿主 llm 服务没有 listModels'
                  }
                  rows.push({ id: routeId, name: displayName, models, ...(error ? { error } : {}) })
                }
                dsh = { available: true, providers: rows }
              } catch { /* DSH 没暴露 llm 服务就当作不可用 */ }
            }

            jsonResponse(res, 200, {
              configPath: configFilePath(),
              vendors,
              defaults: config.defaults ?? {},
              effectiveDefaults: {
                text: modelFor('text'),
                vision: modelFor('vision'),
                image: modelFor('image'),
                video: modelFor('video'),
                tts: modelFor('tts'),
              },
              customModels: config.customModels.map(m => ({
                id: m.id, name: m.name, kind: m.kind, baseUrl: m.baseUrl,
                vendor: m.vendor ?? 'custom',
                hasKey: m.apiKey !== undefined && m.apiKey !== '',
                maskedKey: m.apiKey === undefined ? '' : m.apiKey.slice(0, 4) + '****',
              })),
              dsh,
            })
          } catch (error) {
            jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }

        if (path === '/agnes-studio/api/model-config/vendor' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as {
              vendor?: string; apiKey?: string; baseUrl?: string; note?: string; clearKey?: boolean
            }
            const vendor = String(body.vendor ?? '')
            if (!(KNOWN_VENDORS as readonly string[]).includes(vendor)) {
              jsonResponse(res, 400, { error: '未知厂商：' + vendor })
              return
            }
            const config = loadModelConfig()
            const current = config.vendors[vendor] ?? {}
            if (body.clearKey === true) delete current.apiKey
            else if (body.apiKey !== undefined && body.apiKey !== '') current.apiKey = String(body.apiKey).trim()
            if (body.baseUrl !== undefined) {
              const url = String(body.baseUrl).trim()
              if (url !== '' && !/^https?:\/\//i.test(url)) {
                jsonResponse(res, 400, { error: 'Base URL 必须以 http:// 或 https:// 开头' })
                return
              }
              if (url === '') delete current.baseUrl
              else current.baseUrl = url.replace(/\/+$/, '')
            }
            if (body.note !== undefined) current.note = String(body.note)
            config.vendors[vendor] = current
            saveModelConfig(config)
            jsonResponse(res, 200, { ok: true })
          } catch (error) {
            jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }

        if (path === '/agnes-studio/api/model-config/custom' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as Partial<CustomModelConfig>
            const model = normalizeCustomModel(body)
            const config = loadModelConfig()
            config.customModels = config.customModels.filter(m => m.id !== model.id)
            config.customModels.push(model)
            saveModelConfig(config)
            jsonResponse(res, 200, { ok: true, model: { ...model, apiKey: undefined } })
          } catch (error) {
            jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }

        if (path === '/agnes-studio/api/model-config/remove' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as { id?: string; vendor?: string }
            const config = loadModelConfig()
            if (body.vendor !== undefined && body.vendor !== '') {
              delete config.vendors[body.vendor]
            }
            if (body.id !== undefined && body.id !== '') {
              config.customModels = config.customModels.filter(m => m.id !== body.id)
            }
            saveModelConfig(config)
            jsonResponse(res, 200, { ok: true })
          } catch (error) {
            jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }

        if (path === '/agnes-studio/api/model-config/test' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as {
              vendor?: string; modelId?: string; baseUrl?: string; apiKey?: string
            }
            const config = loadModelConfig()
            const vendor = String(body.vendor ?? 'agnes')
            const modelId = String(body.modelId ?? '')
            const custom = modelId !== '' ? findCustomModel(config, modelId) : undefined
            const baseUrl = body.baseUrl !== undefined && body.baseUrl !== ''
              ? String(body.baseUrl)
              : (custom?.baseUrl ?? vendorBaseUrl(config, vendor))
            // 没显式传 Key 时按「实际调用会用的那一把」来测，测出来的结果才作数
            let apiKey = body.apiKey !== undefined && body.apiKey !== '' ? String(body.apiKey) : ''
            if (apiKey === '') {
              try {
                apiKey = await resolveApiKeyForVendor(ctx, vendor, modelId)
              } catch (error) {
                jsonResponse(res, 200, {
                  ok: false,
                  detail: error instanceof Error ? error.message : String(error),
                  baseUrl,
                })
                return
              }
            }
            const result = await probeEndpoint(baseUrl, apiKey, modelId)
            jsonResponse(res, 200, { ...result, baseUrl })
          } catch (error) {
            jsonResponse(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }

        // ── POST /agnes-studio/api/config — Save config ─────────────────
        if (path === '/agnes-studio/api/config') {
          if (method !== 'POST') {
            return textResponse(res, 405, 'method not allowed')
          }
          try {
            const body = await readBody(req)
            const config = JSON.parse(body) as Record<string, unknown>
            // Config is stored client-side; this endpoint just validates it
            jsonResponse(res, 200, { ok: true, config })
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            jsonResponse(res, 400, { error: msg })
          }
          return
        }

        // ── GET /agnes-studio/api/image-sizes — Sizes for a model ───────
        if (path === '/agnes-studio/api/image-sizes') {
          const url = new URL(req.url ?? '/', 'http://dsh.invalid')
          const model = url.searchParams.get('model') ?? ''
          jsonResponse(res, 200, { sizes: getImageSizeOptions(model) })
          return
        }

        // ── POST /agnes-studio/api/proxy — Multi-vendor proxy ───────────
        if (path === '/agnes-studio/api/proxy') {
          if (method !== 'POST') {
            return textResponse(res, 405, 'method not allowed')
          }

          try {
            const body = await readBody(req)
            const parsed = JSON.parse(body) as {
              endpoint?: string
              params?: Record<string, unknown>
              method?: string
              timeoutMs?: number
              vendor?: string
              model?: string
              baseUrl?: string
            }

            const { endpoint, params, timeoutMs, baseUrl: customUrl } = parsed

            if (!endpoint) {
              return textResponse(res, 400, 'missing endpoint')
            }

            // Resolve vendor: explicit > from model name > default agnes
            const modelId = parsed.model || ''
            const config = loadModelConfig()
            const customModel = modelId !== '' ? findCustomModel(config, modelId) : undefined
            const vendor = parsed.vendor || customModel?.vendor || getVendorFromModel(modelId)
            // 安全：忽略调用方传来的 baseUrl —— 否则本机任意网页都能让这里把真实
            // API Key 以 Bearer 形式发到自己控制的地址。端点只由服务端配置决定。
            if (customUrl !== undefined && String(customUrl) !== String(vendorBaseUrl(config, vendor))) {
              return textResponse(res, 400, '自定义 baseUrl 已禁用；请在插件设置里配置厂商端点')
            }

            // 实际请求走 callVendorApi：与 agent 工具共用同一条 Key 解析 + 端点拼接
            // + 超时/重试路径（重试策略见该函数里的注释）。
            const result = await callVendorApi(ctx, {
              endpoint,
              params,
              method: parsed.method === 'GET' ? 'GET' : 'POST',
              vendor,
              model: modelId,
              timeoutMs: timeoutMs || 120_000,
            })

            jsonResponse(res, 200, result)
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error)
            jsonResponse(res, 502, { error: msg })
          }
          return
        }

        // ── 视频解析 / 视觉 / 语音 的公共能力 ────────────────────────────
        // 视觉：走插件的厂商解析，默认 agnes-2.5-flash（支持 image_url 输入）
        const visionModel = process.env.DSH_AGNES_VISION_MODEL || 'agnes-2.5-flash'
        const callVision = async (
          messages: Array<{ role: 'system' | 'user'; content: unknown }>,
          opts?: { maxTokens?: number },
        ): Promise<string> => {
          const vendor = getVendorFromModel(visionModel)
          const apiKey = await resolveApiKeyForVendor(ctx, vendor, visionModel)
          const custom = findCustomModel(loadModelConfig(), visionModel)
          const baseUrl = custom?.baseUrl ?? vendorBaseUrl(loadModelConfig(), vendor)
          const ac = new AbortController()
          const timer = setTimeout(() => ac.abort(), 180_000)
          try {
            const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
              method: 'POST',
              signal: ac.signal,
              headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: visionModel, messages, max_tokens: opts?.maxTokens ?? 900, temperature: 0.3 }),
            })
            if (!r.ok) throw new Error(`视觉模型 ${r.status}: ${(await r.text()).slice(0, 200)}`)
            const data = await r.json() as { choices?: Array<{ message?: { content?: string } }> }
            const text = data.choices?.[0]?.message?.content ?? ''
            if (text.trim() === '') throw new Error('视觉模型返回空内容')
            return text.trim()
          } finally {
            clearTimeout(timer)
          }
        }

        // 语音：DSH 宿主若安装了 speechToText 服务就用它，否则诚实缺省（解析结果会标注无台词）
        const callSpeech = async (wav: Uint8Array): Promise<string> => {
          const speech = optionalService(ctx, 'speechToText') as {
            resolve?: (request: { audio: Uint8Array; language?: string }) => unknown
            transcribe?: (spec: unknown, signal: AbortSignal) => Promise<{ text: string }>
          } | undefined
          if (speech === undefined || typeof speech.resolve !== 'function' || typeof speech.transcribe !== 'function') {
            throw new Error('宿主没有提供语音识别服务')
          }
          const spec = speech.resolve({ audio: wav, language: 'zh' })
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 180_000)
          try {
            const transcript = await speech.transcribe(spec, controller.signal)
            return transcript.text
          } finally {
            clearTimeout(timer)
          }
        }

        // ── 1.4.0 扩展路由（存储 / 音频 / 市场）─────────────────────────
        // 各功能域各写一个 V14RouteHandler 模块，这里只按顺序问一遍；
        // 返回 null 就继续走下面的老路由。这样多个功能包可以并行开发，
        // 不必同时改这个巨型 handler。
        {
          const v14Host: V14Host = {
            resolveKey: (vendor) => resolveApiKeyForVendor(ctx, vendor),
            call: async (vendor, endpoint, opts = {}) => {
              const apiKey = await resolveApiKeyForVendor(ctx, vendor)
              const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
              const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
              return vendorFetch(url, {
                method: upstreamMethod,
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                timeoutMs: opts.timeoutMs || 120_000,
              })
            },
            resolveCredential: async (_name, envName) => {
              const fromCredential = await readCredential(ctx, envName)
              if (fromCredential !== undefined) return fromCredential
              const ambient = process.env[envName]
              if (ambient !== undefined && ambient.length > 0) return ambient
              throw new Error(`未配置 ${envName}：请在 DSH 设置里的模型页填入，或在本机 .env 写入 ${envName}=...。`)
            },
            callVision,
            callSpeech,
          }
          for (const handler of [handleStorageRoute, handleAudioRoute, handleMarketRoute]) {
            try {
              const result = await handler({
                method,
                path,
                url: reqUrl,
                readJson: async () => (method === 'POST' ? JSON.parse(await readBody(req)) : {}),
                host: v14Host,
              })
              if (result) {
                jsonResponse(res, result.status, result.data)
                return
              }
            } catch (e) {
              jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
              return
            }
          }
        }

        // ── Drama pipeline API ──────────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/drama')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const dramaHost: DramaHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                  },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              resolveCredential: async (_name, envName) => {
                // `_name` 是宿主接口带来的连字符标签，凭据服务不认；
                // `envName` 才是合法 ref（同时也是 .env 里的变量名）。
                const fromCredential = await readCredential(ctx, envName)
                if (fromCredential !== undefined) return fromCredential
                const ambient = process.env[envName]
                if (ambient !== undefined && ambient.length > 0) return ambient
                throw new Error(`未配置 ${envName}：请在 DSH 设置里的模型页填入，或在本机 .env 写入 ${envName}=...。`)
              },
            }
            const result = await handleDramaRoute(method, path, body, dramaHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Talking-avatar (数字人口播) API ─────────────────────────────
        if (path.startsWith('/agnes-studio/api/anchor')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const anchorHost: AnchorHost = {
              resolveTtsKey: async () => {
                const fromCredential = await readCredential(ctx, 'MIMO_API_KEY')
                if (fromCredential !== undefined) return fromCredential
                const ambient = process.env.MIMO_API_KEY
                if (ambient !== undefined && ambient.length > 0) return ambient
                throw new Error('未配置 TTS 配音 Key：请在 DSH 设置里的模型页填入 MIMO_API_KEY，或在本机 .env 写入 MIMO_API_KEY=...。')
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
              // 1.4.0：口播的 MiniMax 区域回退 / 对口型 Key 读取走宿主凭据
              resolveCredential: async (_name, envName) => {
                const fromCredential = await readCredential(ctx, envName)
                if (fromCredential !== undefined) return fromCredential
                const ambient = process.env[envName]
                if (ambient !== undefined && ambient.length > 0) return ambient
                throw new Error(`未配置 ${envName}：请在 DSH 设置里的模型页填入，或在本机 .env 写入 ${envName}=...。`)
              },
              resolveKey: (vendor) => resolveApiKeyForVendor(ctx, vendor),
            }
            const result = await handleAnchorRoute(method, path, body, anchorHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Background video (背景视频) API ─────────────────────────────
        if (path.startsWith('/agnes-studio/api/bgvideo')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const bgVideoHost: BgVideoHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleBgVideoRoute(method, pathWithQuery, body, bgVideoHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── MTV 生成 API ─────────────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/mv')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const mvHost: MvHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleMvRoute(method, path, body, mvHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Novel split (分批拆分) API ─────────────────────────────
        if (path.startsWith('/agnes-studio/api/novel-split')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const novelSplitHost: NovelSplitHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleNovelSplitRoute(method, path, body, novelSplitHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── De-AI (去 AI 味) API ────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/deai')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const novelSplitHost: NovelSplitHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleDeaiRoute(method, path, body, novelSplitHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── T1：生成历史落盘（跨包契约 POST /agnes-studio/api/agent/save）────
        //
        // 语义：**生成成功之后的补充归档**。面板已经拿到厂商 URL（24 小时过期），
        // 再请宿主把文件搬到本地并记账。因此：
        //   · 任何失败都只回 `{ ok:false, error }` —— 不抛异常、不回 5xx，
        //     前端拿到 false 就静默回落到厂商 URL，主流程一次都不会被它拖累；
        //   · 超时 8s 封顶（下载自身也带 8s，外面再套一层 race）；
        //   · 出口校验 / 下载 / history.json 全部复用 agent-tools 既有零件。
        if (path === '/agnes-studio/api/agent/save' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as Record<string, unknown>
            const url = typeof body?.url === 'string' ? body.url.trim() : ''
            const type: unknown = body?.type
            if (url === '') throw new Error('缺少 url')
            if (type !== 'image' && type !== 'video') throw new Error('type 只能是 image 或 video')
            const saved = await settleWithin(
              saveAgentMedia({
                url,
                type,
                prompt: typeof body.prompt === 'string' ? body.prompt : '',
                model: typeof body.model === 'string' ? body.model : '',
                batchId: typeof body.batchId === 'string' ? body.batchId : undefined,
                projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
                timeoutMs: AGENT_SAVE_TIMEOUT_MS,
              }),
              AGENT_SAVE_TIMEOUT_MS,
              () => new Error(`归档超时（${AGENT_SAVE_TIMEOUT_MS / 1000} 秒上限），已放弃本次归档`),
            )
            jsonResponse(res, 200, { ok: true, rel: saved.rel, mediaUrl: saved.mediaUrl })
          } catch (e) {
            // 关键：这个 catch 必须兜住一切 —— 路由一旦往外抛就是 500，
            // 而「归档失败」本来就不该让调用方当成一次接口故障。
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── T1：产物总览索引（跨包契约 GET /agnes-studio/api/media/index）──
        //
        // 与下面的媒体文件路由同前缀，所以必须**精确匹配**且排在通配之前：
        // 否则 `media/index` 会被当成 `dramaId=index` 落进 404 分支。
        // ── 1.6.0：素材库勾选多张图片 → 本地 ffmpeg 合成循环 GIF ──
        if (path === '/agnes-studio/api/media/gif' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as {
              rels?: unknown; video?: unknown; start?: unknown; duration?: unknown; fps?: unknown; maxSide?: unknown
            }
            // 1.7.0：带 `video` = 视频截取一段 → GIF；否则是多张图片合成
            if (typeof body.video === 'string' && body.video.trim() !== '') {
              const out = await buildGifFromVideo(body.video, {
                fps: Number(body.fps) || undefined,
                maxSide: Number(body.maxSide) || undefined,
                startSec: Number(body.start) || undefined,
                durationSec: Number(body.duration) || undefined,
              })
              jsonResponse(res, 200, { ok: true, ...out })
            } else {
              const rels = Array.isArray(body.rels) ? body.rels : []
              const out = await buildGifFromRels(rels as string[], {
                fps: Number(body.fps) || undefined,
                maxSide: Number(body.maxSide) || undefined,
              })
              jsonResponse(res, 200, { ok: true, ...out })
            }
          } catch (e) {
            jsonResponse(res, 400, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // 契约（前端已按此实现，字段勿改）：{ ok:true, items:[{rel,url,kind,
        // source,bytes,mtime}] }。扫描失败与超时一律回 `{ ok:true, items:[] }`：
        // 这是只读展示，空列表顶多显示「暂无产物」，500 反而会弹错误条。
        if (path === '/agnes-studio/api/media/index' && method === 'GET') {
          try {
            const params = reqUrl.searchParams
            const limitRaw = Number(params.get('limit'))
            const items = await settleWithin(
              Promise.resolve().then(() => listMediaIndex({
                source: params.get('source') ?? undefined,
                q: params.get('q') ?? undefined,
                projectId: params.get('projectId') ?? undefined,
                tag: params.get('tag') ?? undefined,
                limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
              })),
              MEDIA_INDEX_TIMEOUT_MS,
              () => new Error('产物索引扫描超时'),
            )
            jsonResponse(res, 200, { ok: true, items })
          } catch {
            jsonResponse(res, 200, { ok: true, items: [] })
          }
          return
        }

        // ── Media files (generated videos / final cuts) ────────────────
        //   /agnes-studio/api/media/anchor/:anchorId/:filename
        //   /agnes-studio/api/media/:dramaId/:filename
        //   /agnes-studio/api/media/:dramaId/<子目录>/:filename   （1.2.0 投稿包）
        if (path.startsWith('/agnes-studio/api/media/')) {
          const rest = path.slice('/agnes-studio/api/media/'.length)
          const parts = rest.split('/').map(decodeURIComponent)

          // 安全：id 与文件名都先校验，否则 ../../ 能穿越读任意二进制文件
          let file: string | null = null
          if (parts[0] === 'agent' && parts.length >= 2) {
            // agent 工具与生成历史的落盘点（dataRoot()/agent/**）。
            // containedPath 逐段拒绝 `..` / `.` / 空段，比 safeBasename 更适合
            // 这里 —— 产物在 images/ videos/ 子目录下，本来就是多段路径。
            const name = parts.slice(1).join('/')
            file = containedPath(agentDir(), name)
          } else if (parts[0] === 'anchor' && parts.length >= 3) {
            const id = parts[1]
            const name = parts.slice(2).join('/')
            // 1.4.0：口播目录同样放行一层子目录（crops/ 一版多裁产物）。
            // 安全由 containedPath 的逐段校验保证（.. / . / 空段 / 越界一律拒绝）。
            file = isSafeId(id) ? containedPath(anchorDir(id), name) : null
          } else if (parts.length >= 2) {
            const id = parts[0]
            const name = parts.slice(1).join('/')
            // 1.2.0：短剧目录放行一层子目录（delivery/ 投稿包的封面与文案）。
            // 穿越防护从「safeBasename 只放行单段」改为 resolveDramaMedia 内部的
            // containedPath 逐段校验 —— 等价安全（.. / . / 空段 / 越界一律拒绝），
            // 且既有单文件 URL 的解析结果不变。
            file = isSafeId(id) ? resolveDramaMedia(id, name) : null
          }

          if (!file) {
            textResponse(res, 404, 'media not found')
            return
          }
          serveMediaFile(req, res, file)
          return
        }

        // ── 1.3.0 W3：质量评分 / 自动挑最佳（本地 ffmpeg，不出网）────────────
        if (path === '/agnes-studio/api/quality/score') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const parsed = parseJsonBody(await readBody(req))
            if (!parsed.ok) { jsonResponse(res, 400, { ok: false, error: parsed.error }); return }
            const listOutcome = extractRefList(parsed.body)
            if (!listOutcome.ok) { jsonResponse(res, 400, { ok: false, error: listOutcome.error }); return }
            const rawList = listOutcome.list
            if (rawList.length === 0) { jsonResponse(res, 400, { ok: false, error: 'refs 不能为空' }); return }
            if (rawList.length > 16) {
              jsonResponse(res, 400, { ok: false, error: `一次最多评分 16 张（收到 ${rawList.length} 张），请分批或先按来源筛选` })
              return
            }
            const refs: ResolvedMediaRef[] = []
            for (const item of rawList) {
              const resolved = resolveMediaRef(item)
              if (!resolved.ok) { jsonResponse(res, resolved.status, { ok: false, error: resolved.error }); return }
              refs.push(resolved.ref)
            }
            // 评分读的是本地文件指标：把解析后的绝对路径交给 engine（单张 ffmpeg 失败会
            // 变成 ok:false 的结果项，不影响其它图片，也不把整个请求变成 500）。
            const qualities = await scoreImages(refs.map(r => r.abs), { concurrency: 4 })
            const baseResults = qualities.map((q, index) => ({
              ...q,
              index,
              // 回传浏览器可访问的 URL（不是裸绝对路径），前端卡片才能直接对照
              url: refs[index]!.url,
              best: false,
            }))
            const pickItems: Array<{ url: string; index: number; quality?: number; grade?: string; [key: string]: unknown }> =
              baseResults.map(r => ({
                url: r.url,
                index: r.index,
                grade: r.grade,
                // 无效画面（纯色等）与评分失败项不参与挑图：quality 留 undefined 让 pickBest 跳过
                ...(r.ok && r.valid && Number.isFinite(r.score) ? { quality: r.score } : {}),
              }))
            const bestRanked = pickBest(pickItems, baseResults.length)
            const bestIndex = bestRanked.length > 0 ? bestRanked[0]!.index : -1
            const results = baseResults.map(r => ({ ...r, best: r.index === bestIndex }))
            const top = bestRanked.map((p, rank) => ({
              index: p.index,
              url: p.item.url,
              score: p.quality,
              quality: p.quality,
              grade: String(p.item.grade ?? ''),
              rank,
              best: rank === 0,
            }))
            jsonResponse(res, 200, { ok: true, results, top })
          } catch (e) {
            // 评分链路的任何异常都收敛成可读 JSON（不抛栈、不回 500）
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.3.0 W3：美学分 + 人脸一致性（复用 handler 内 callVision）──────
        if (path === '/agnes-studio/api/quality/vision') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const parsed = parseJsonBody(await readBody(req))
            if (!parsed.ok) { jsonResponse(res, 400, { ok: false, error: parsed.error }); return }
            const listOutcome = extractRefList(parsed.body)
            if (!listOutcome.ok) { jsonResponse(res, 400, { ok: false, error: listOutcome.error }); return }
            const rawList = listOutcome.list
            if (rawList.length === 0) { jsonResponse(res, 400, { ok: false, error: 'refs 不能为空' }); return }
            if (rawList.length > 16) {
              jsonResponse(res, 400, { ok: false, error: `一次最多评估 16 张（收到 ${rawList.length} 张），请分批评估` })
              return
            }
            const refs: ResolvedMediaRef[] = []
            for (const item of rawList) {
              const resolved = resolveMediaRef(item)
              if (!resolved.ok) { jsonResponse(res, resolved.status, { ok: false, error: resolved.error }); return }
              refs.push(resolved.ref)
            }
            let referencePath: string | undefined
            if (typeof parsed.body.reference === 'string' && parsed.body.reference.trim() !== '') {
              const refOutcome = resolveMediaRef(parsed.body.reference)
              if (!refOutcome.ok) { jsonResponse(res, refOutcome.status, { ok: false, error: `参考图无效：${refOutcome.error}` }); return }
              referencePath = refOutcome.ref.abs
            }
            const dimensions = typeof parsed.body.dimensions === 'string' && parsed.body.dimensions.trim() !== ''
              ? parsed.body.dimensions.trim().slice(0, 500)
              : undefined
            // engine 契约里 callVision 收到的 maxTokens 是 900；多候选时模型还要逐张
            // 输出 images 数组，900 容易把 JSON 截断成不可解析。这里在本路由内抬到
            // 1600（不改 engine），减少「回复被截断」导致的 ok:false。
            const visionCaller = (
              messages: Array<{ role: 'system' | 'user'; content: unknown }>,
              opts?: { maxTokens?: number },
            ): Promise<string> => callVision(messages, {
              maxTokens: Math.max(
                typeof opts?.maxTokens === 'number' && Number.isFinite(opts.maxTokens) ? opts.maxTokens : 900,
                1600,
              ),
            })
            const result = await scoreAesthetics(visionCaller, refs.map(r => r.abs), {
              reference: referencePath,
              dimensions,
            })
            // 附带候选图的可访问 URL（与 refs 顺序一一对应）；engine 字段保持原样
            jsonResponse(res, 200, { ...result, urls: refs.map(r => r.url) })
          } catch (e) {
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.3.0 W3：一版多裁（多平台尺寸适配）────────────────────────────
        if (path === '/agnes-studio/api/crop') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const parsed = parseJsonBody(await readBody(req))
            if (!parsed.ok) { jsonResponse(res, 400, { ok: false, error: parsed.error }); return }
            const resolved = resolveMediaRef(parsed.body.ref)
            if (!resolved.ok) { jsonResponse(res, resolved.status, { ok: false, error: resolved.error }); return }
            const source = resolved.ref
            // 口播目录的媒体路由只放行单层文件（resolveAnchorMedia 用 basename），
            // crops/ 子目录打不开，所以不如直接明确说明不支持，而不是产出 404 链接。
            if (source.kind === 'anchor') {
              jsonResponse(res, 400, { ok: false, error: '一版多裁目前只支持短剧（dramas/）与生成产物（agent/）里的视频；口播目录的媒体路由不放行 crops/ 子目录' })
              return
            }
            const ext = extname(source.abs).toLowerCase()
            if (!VIDEO_FILE_EXTS.has(ext)) {
              jsonResponse(res, 400, {
                ok: false,
                error: `一版多裁只支持视频文件（mp4/mov/webm/mkv 等），收到 ${ext || '无扩展名'}：请选成片视频`,
              })
              return
            }
            let profiles: string[] | undefined
            if (parsed.body.profiles !== undefined) {
              if (!Array.isArray(parsed.body.profiles)) {
                jsonResponse(res, 400, { ok: false, error: 'profiles 需为平台 id 数组（省略即全部 8 个平台）' })
                return
              }
              profiles = parsed.body.profiles.map(s => String(s))
            }
            let focus: { x: number; y: number } | undefined
            if (parsed.body.focus !== undefined) {
              const f = parsed.body.focus
              if (f === null || typeof f !== 'object' || Array.isArray(f)) {
                jsonResponse(res, 400, { ok: false, error: 'focus 需为 {x:0~1,y:0~1} 的对象' })
                return
              }
              const fx = Number((f as Record<string, unknown>).x)
              const fy = Number((f as Record<string, unknown>).y)
              if (!Number.isFinite(fx) || !Number.isFinite(fy)) {
                jsonResponse(res, 400, { ok: false, error: 'focus.x / focus.y 需为 0~1 的数字' })
                return
              }
              focus = { x: fx, y: fy }
            }
            // 输出到源文件同目录的 crops/：drama/agent 的媒体路由本来就放行子目录，
            // 不需要为了产出另开路由，也不会越过 dataRoot。
            const outDir = join(dirname(source.abs), 'crops')
            const report = await renderCrops(source.abs, {
              outDir,
              ...(profiles !== undefined && profiles.length > 0 ? { profiles } : {}),
              ...(focus !== undefined ? { focus } : {}),
            })
            const outputs = report.outputs.map(o => ({
              ...o,
              url: o.ok && o.file !== '' ? mediaUrlOfPath(join(outDir, o.file)) : '',
            }))
            const reportWithUrls = { ...report, outputs }
            jsonResponse(res, 200, {
              ok: report.ok,
              report: reportWithUrls,
              outputs,
              ...(report.ok ? {} : { error: report.errors.join('；') || '一版多裁失败' }),
            })
          } catch (e) {
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.3.0 W3：插帧 60fps（minterpolate）───────────────────────────
        if (path === '/agnes-studio/api/post/interpolate') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const parsed = parseJsonBody(await readBody(req))
            if (!parsed.ok) { jsonResponse(res, 400, { ok: false, error: parsed.error }); return }
            const resolved = resolveMediaRef(parsed.body.ref)
            if (!resolved.ok) { jsonResponse(res, resolved.status, { ok: false, error: resolved.error }); return }
            const source = resolved.ref
            const ext = extname(source.abs).toLowerCase()
            if (!VIDEO_FILE_EXTS.has(ext)) {
              jsonResponse(res, 400, {
                ok: false,
                error: `插帧只支持视频文件（mp4/mov/webm/mkv 等），收到 ${ext || '无扩展名'}`,
              })
              return
            }
            let fps: number | undefined
            if (parsed.body.fps !== undefined && parsed.body.fps !== null) {
              fps = Number(parsed.body.fps)
              if (!Number.isFinite(fps)) {
                jsonResponse(res, 200, { ok: false, error: `目标帧率无效：${String(parsed.body.fps)}（需为 15~240 的数字）` })
                return
              }
            }
            // 固定输出 final-60fps.mp4（同目录，已存在则覆盖）：前端提示与下载名都有稳定预期
            const output = join(dirname(source.abs), 'final-60fps.mp4')
            const result = await interpolateFps(source.abs, output, fps === undefined ? undefined : { fps })
            if (!result.ok) {
              jsonResponse(res, 200, {
                ok: false,
                error: result.error || '插帧失败',
                ...(result.outputFps !== undefined ? { outputFps: result.outputFps } : {}),
              })
              return
            }
            const url = mediaUrlOfPath(output)
            if (url === '') {
              jsonResponse(res, 200, { ok: false, error: '插帧已生成，但输出目录没有对应的媒体访问路由' })
              return
            }
            jsonResponse(res, 200, {
              ok: true,
              url,
              file: basename(output),
              outputFps: result.outputFps ?? null,
            })
          } catch (e) {
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.3.0 W3：超分可选组件探测（不下载、不安装、不联网）─────────────
        if (path === '/agnes-studio/api/post/superres-probe') {
          if (method !== 'GET') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const probe = await probeSuperResolution()
            jsonResponse(res, 200, { ok: true, ...probe })
          } catch (e) {
            jsonResponse(res, 200, {
              ok: false, available: false, gpu: false,
              error: e instanceof Error ? e.message : String(e),
            })
          }
          return
        }

        // ── 1.3.0 W3：超分（仅单张图片；缺组件诚实返回 unavailable）────────
        if (path === '/agnes-studio/api/post/superresolve') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const parsed = parseJsonBody(await readBody(req))
            if (!parsed.ok) { jsonResponse(res, 400, { ok: false, error: parsed.error }); return }
            const resolved = resolveMediaRef(parsed.body.ref)
            if (!resolved.ok) { jsonResponse(res, resolved.status, { ok: false, error: resolved.error }); return }
            const source = resolved.ref
            const scaleRaw = parsed.body.scale === undefined || parsed.body.scale === null ? 2 : Number(parsed.body.scale)
            if (scaleRaw !== 2 && scaleRaw !== 4) {
              jsonResponse(res, 200, { ok: false, error: `scale 仅支持 2 或 4（收到 ${String(parsed.body.scale)}）` })
              return
            }
            const scale = scaleRaw as 2 | 4
            const ext = extname(source.abs).toLowerCase()
            // 输出名按引擎约定：同目录 <name>-x<scale>.png（real-esrgan 输出格式由扩展名决定）
            const stem = basename(source.abs, ext)
            const output = join(dirname(source.abs), `${stem}-x${scale}.png`)
            // 非图片 / 视频由 superResolve 自身拒绝并返回可读原因（它先判扩展名再看组件），
            // 这里不重复造一份判定，避免两处口径漂移。
            const result = await superResolve(source.abs, output, { scale })
            if (!result.ok) {
              jsonResponse(res, 200, {
                ok: false,
                ...(result.unavailable ? { unavailable: true } : {}),
                error: result.error || '超分失败',
              })
              return
            }
            const url = mediaUrlOfPath(output)
            if (url === '') {
              jsonResponse(res, 200, { ok: false, error: '超分已生成，但输出目录没有对应的媒体访问路由' })
              return
            }
            jsonResponse(res, 200, { ok: true, url, file: basename(output) })
          } catch (e) {
            jsonResponse(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── Toolbox (多能宝箱) API ────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/toolbox')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const toolboxHost: ToolboxHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleToolboxRoute(method, pathWithQuery, body, toolboxHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Novel cover helpers (解析 / 提示词) ────────────────────────
        if (path.startsWith('/agnes-studio/api/cover')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const sub = path.slice('/agnes-studio/api/cover'.length).replace(/^\//, '')

            if (method === 'GET' && sub === 'styles') {
              jsonResponse(res, 200, { styles: COVER_STYLES.map(s => ({ key: s.key, name: s.name })) })
              return
            }
            if (method === 'POST' && sub === 'parse') {
              const result = analyzeNovelFile(String(body?.filename ?? 'novel.txt'), String(body?.content ?? ''))
              if (!result.ok) { jsonResponse(res, 400, { error: result.error }); return }
              jsonResponse(res, 200, { meta: result.meta })
              return
            }
            if (method === 'POST' && sub === 'build') {
              const meta = {
                title: String(body?.title ?? '').trim(),
                author: String(body?.author ?? '').trim(),
                summary: String(body?.summary ?? '').trim(),
                charCount: 0,
                source: '',
              }
              if (!meta.title) { jsonResponse(res, 400, { error: '缺少书名' }); return }
              jsonResponse(res, 200, {
                prompt: buildCoverPrompt(meta, String(body?.style ?? ''), String(body?.extra ?? '')),
              })
              return
            }
            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 合成积木（静图动画 / 字幕烧录 / 拼接）──────────────────────
        if (path.startsWith('/agnes-studio/api/compose')) {
          try {
            const sub = path.slice('/agnes-studio/api/compose'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}

            if (method === 'GET' && sub === 'status') {
              jsonResponse(res, 200, await composeReady())
              return
            }

            const outDir = join(dataRoot(), 'compose')
            mkdirSync(outDir, { recursive: true })

            if (method === 'POST' && sub === 'kenburns') {
              const image = String(body.image ?? '')
              const durationSec = Number(body.durationSec ?? 4)
              if (image === '') { jsonResponse(res, 400, { error: '缺少 image（本机图片路径）' }); return }
              const out = join(outDir, `kb-${Date.now()}.mp4`)
              const result = await kenBurnsClip(image, out, {
                durationSec: Number.isFinite(durationSec) ? durationSec : 4,
                width: Number(body.width ?? 1280),
                height: Number(body.height ?? 720),
                motion: String(body.motion ?? 'zoom-in') as 'zoom-in',
              })
              jsonResponse(res, result.ok ? 200 : 500, result)
              return
            }

            if (method === 'POST' && sub === 'burn') {
              const video = String(body.video ?? '')
              const srt = String(body.srt ?? '')
              if (video === '' || srt === '') { jsonResponse(res, 400, { error: '缺少 video 或 srt' }); return }
              const out = join(outDir, `sub-${Date.now()}.mp4`)
              const result = await burnSubtitles(video, srt, out, body.font === undefined ? undefined : String(body.font))
              jsonResponse(res, result.ok ? 200 : 500, result)
              return
            }

            if (method === 'POST' && sub === 'concat') {
              const inputs = Array.isArray(body.inputs) ? body.inputs.map(String) : []
              if (inputs.length === 0) { jsonResponse(res, 400, { error: '缺少 inputs' }); return }
              const out = join(outDir, `cat-${Date.now()}.mp4`)
              const result = await concatClips(inputs, out)
              jsonResponse(res, result.ok ? 200 : 500, result)
              return
            }

            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 按用途设置默认模型 ─────────────────────────────────────────
        if (path === '/agnes-studio/api/model-config/defaults' && method === 'POST') {
          try {
            const body = JSON.parse(await readBody(req)) as Record<string, unknown>
            const config = loadModelConfig()
            const next = { ...(config.defaults ?? {}) }
            for (const key of ['text', 'vision', 'image', 'video', 'tts'] as const) {
              if (body[key] === undefined) continue
              const value = String(body[key]).trim()
              if (value === '') delete next[key]
              else next[key] = value
            }
            saveModelConfig({ ...config, defaults: next })
            jsonResponse(res, 200, {
              ok: true,
              defaults: next,
              effectiveDefaults: {
                text: modelFor('text'),
                vision: modelFor('vision'),
                image: modelFor('image'),
                video: modelFor('video'),
                tts: modelFor('tts'),
              },
            })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 素材库 / 歌词对齐 / ComfyUI / 动作迁移 / KEY 池 ──────────────
        if (path.startsWith('/agnes-studio/api/broll')) {
          try {
            const sub = path.slice('/agnes-studio/api/broll'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}

            if (method === 'GET' && sub === 'list') {
              const index = loadBrollIndex()
              jsonResponse(res, 200, {
                ok: true,
                index: brollIndexPath(),
                roots: index.roots,
                total: index.assets.length,
                assets: index.assets.slice(0, 500),
              })
              return
            }

            if (method === 'POST' && sub === 'scan') {
              const roots = Array.isArray(body.roots) ? body.roots.map(String) : []
              if (roots.length === 0) { jsonResponse(res, 400, { error: '缺少 roots（要扫描的目录）' }); return }
              const result = await scanBroll(roots)
              jsonResponse(res, 200, { ok: true, ...result })
              return
            }

            if (method === 'POST' && sub === 'match') {
              const query = String(body.query ?? '')
              const hits = matchBroll(query, {
                minDurationSec: body.minDurationSec === undefined ? undefined : Number(body.minDurationSec),
                maxDurationSec: body.maxDurationSec === undefined ? undefined : Number(body.maxDurationSec),
                limit: body.limit === undefined ? undefined : Number(body.limit),
              })
              jsonResponse(res, 200, { ok: true, query, matches: hits })
              return
            }

            if (method === 'POST' && sub === 'remove') {
              const file = String(body.file ?? '')
              jsonResponse(res, 200, { ok: removeBrollAsset(file) })
              return
            }

            if (method === 'POST' && sub === 'pexels') {
              const apiKey = process.env.PEXELS_API_KEY ?? ''
              if (apiKey === '') {
                jsonResponse(res, 501, {
                  error: '没有配置 PEXELS_API_KEY。素材库默认用本地目录；要联网找素材，先在 .env 里加 PEXELS_API_KEY。',
                })
                return
              }
              const query = String(body.query ?? '').trim()
              if (query === '') { jsonResponse(res, 400, { error: '缺少 query' }); return }
              const candidates = await searchPexels(query, apiKey)
              jsonResponse(res, 200, { ok: true, candidates })
              return
            }

            if (method === 'POST' && sub === 'pexels/download') {
              const candidate = body.candidate as { id?: number; url?: string; durationSec?: number; width?: number; height?: number; thumb?: string; author?: string } | undefined
              if (candidate === undefined || candidate.url === undefined) {
                jsonResponse(res, 400, { error: '缺少 candidate' })
                return
              }
              const dir = join(dataRoot(), 'broll', 'pexels')
              const file = await downloadPexels({
                id: Number(candidate.id ?? 0),
                url: String(candidate.url),
                thumb: String(candidate.thumb ?? ''),
                durationSec: Number(candidate.durationSec ?? 0),
                width: Number(candidate.width ?? 0),
                height: Number(candidate.height ?? 0),
                author: String(candidate.author ?? ''),
              }, dir)
              jsonResponse(res, 200, { ok: true, file })
              return
            }

            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        if (path.startsWith('/agnes-studio/api/lyric')) {
          try {
            const sub = path.slice('/agnes-studio/api/lyric'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}

            if (method === 'POST' && sub === 'align') {
              const lyrics = String(body.lyrics ?? '')
              const audio = String(body.audio ?? body.audio_file ?? '')
              if (lyrics.trim() === '') { jsonResponse(res, 400, { error: '缺少 lyrics' }); return }
              if (audio === '') { jsonResponse(res, 400, { error: '缺少 audio（音频路径）' }); return }
              const result = await alignLyrics(lyrics, audio, {
                snapWindowSec: body.snapWindowSec === undefined ? undefined : Number(body.snapWindowSec),
                // 1.4.0 C5：让 MiniMax ASR 能读 DSH 凭据里的 Key（拿不到会回退旧算法）
                host: {
                  resolveCredential: async (name: string, envName: string) => {
                    const fromCredential = await readCredential(ctx, envName)
                    if (fromCredential !== undefined) return fromCredential
                    const ambient = process.env[envName]
                    if (ambient !== undefined && ambient.length > 0) return ambient
                    throw new Error(`未配置 ${envName}`)
                  },
                  resolveKey: (vendor: string) => resolveApiKeyForVendor(ctx, vendor),
                },
              })
              jsonResponse(res, 200, {
                ok: true,
                ...result,
                srt: cuesToSrt(result.cues),
                lrc: cuesToLrc(result.cues),
              })
              return
            }

            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.9.0 · 本地生图「一键准备」（ComfyUI 便携版下载/解压/启动 + 模型国内源下载）────
        if (path.startsWith('/agnes-studio/api/localgen')) {
          try {
            const sub = path.slice('/agnes-studio/api/localgen'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse((await readBody(req)) || '{}') as Record<string, unknown> : {}

            if (method === 'GET' && sub === 'state') {
              jsonResponse(res, 200, { ok: true, ...(await getLocalGenState()) })
              return
            }
            if (method === 'GET' && sub === 'job') {
              jsonResponse(res, 200, { ok: true, job: getLocalGenJob() })
              return
            }
            if (method === 'GET' && sub === 'logs') {
              jsonResponse(res, 200, readLocalGenLogs())
              return
            }
            if (method === 'POST' && sub === 'config') {
              const r = updateLocalGenConfig({ platform: body.platform, port: body.port })
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            if (method === 'POST' && sub === 'prepare') {
              let platform: 'nvidia' | 'intel' | undefined
              if (body.platform !== undefined) {
                const parsed = parseLocalPlatform(body.platform)
                if (parsed === null) { jsonResponse(res, 400, { ok: false, error: '平台只能是 nvidia、intel 或 cpu' }); return }
                platform = parsed
              }
              const r = startBootstrapJob({
                platform,
                presetId: typeof body.presetId === 'string' && body.presetId.trim() !== '' ? body.presetId.trim() : undefined,
              })
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            if (method === 'POST' && sub === 'model') {
              const r = startModelJob({ presetId: typeof body.presetId === 'string' ? body.presetId : '' })
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            if (method === 'POST' && sub === 'install-archive') {
              let platform: 'nvidia' | 'intel' | undefined
              if (body.platform !== undefined) {
                const parsed = parseLocalPlatform(body.platform)
                if (parsed === null) { jsonResponse(res, 400, { ok: false, error: '平台只能是 nvidia、intel 或 cpu' }); return }
                platform = parsed
              }
              const r = startInstallJob({ file: typeof body.file === 'string' ? body.file : '', platform })
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            if (method === 'POST' && sub === 'locate') {
              let platform: 'nvidia' | 'intel' | undefined
              if (body.platform !== undefined) {
                const parsed = parseLocalPlatform(body.platform)
                if (parsed === null) { jsonResponse(res, 400, { ok: false, error: '平台只能是 nvidia、intel 或 cpu' }); return }
                platform = parsed
              }
              const r = locateLocalComfyDir({ dir: typeof body.dir === 'string' ? body.dir : '', platform })
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            if (method === 'POST' && sub === 'start') {
              let platform: 'nvidia' | 'intel' | undefined
              if (body.platform !== undefined) {
                const parsed = parseLocalPlatform(body.platform)
                if (parsed === null) { jsonResponse(res, 400, { ok: false, error: '平台只能是 nvidia、intel 或 cpu' }); return }
                platform = parsed
              }
              const waitMs = body.waitMs !== undefined && Number.isFinite(Number(body.waitMs)) ? Number(body.waitMs) : undefined
              const r = await startLocalComfy({ platform, waitMs })
              jsonResponse(res, 200, r)
              return
            }
            if (method === 'POST' && sub === 'stop') {
              jsonResponse(res, 200, await stopLocalComfy())
              return
            }
            if (method === 'POST' && sub === 'job/cancel') {
              const r = cancelLocalGenJob()
              jsonResponse(res, r.ok ? 200 : 400, r)
              return
            }
            jsonResponse(res, 404, { ok: false, error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        if (path.startsWith('/agnes-studio/api/comfy')) {
          try {
            const sub = path.slice('/agnes-studio/api/comfy'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}

            if (method === 'GET' && sub === 'config') {
              const config = loadComfyConfig()
              jsonResponse(res, 200, {
                ok: true,
                baseUrl: config.baseUrl,
                checkpoint: config.checkpoint,
                hasToken: config.token !== '',
              })
              return
            }

            if (method === 'POST' && sub === 'config') {
              const current = loadComfyConfig()
              const next = {
                baseUrl: body.baseUrl === undefined ? current.baseUrl : String(body.baseUrl).trim(),
                token: body.token === undefined || String(body.token) === '' ? current.token : String(body.token).trim(),
                checkpoint: body.checkpoint === undefined ? current.checkpoint : String(body.checkpoint).trim(),
              }
              saveComfyConfig(next)
              jsonResponse(res, 200, { ok: true, baseUrl: next.baseUrl, checkpoint: next.checkpoint, hasToken: next.token !== '' })
              return
            }

            if (method === 'POST' && sub === 'status') {
              jsonResponse(res, 200, await comfyStatus(loadComfyConfig()))
              return
            }

            if (method === 'POST' && sub === 'checkpoints') {
              try {
                const list = await comfyCheckpoints(loadComfyConfig())
                jsonResponse(res, 200, { ok: true, checkpoints: list })
              } catch (e) {
                jsonResponse(res, 502, { ok: false, error: e instanceof Error ? e.message : String(e) })
              }
              return
            }

            if (method === 'POST' && sub === 'generate') {
              const prompt = String(body.prompt ?? '').trim()
              if (prompt === '') { jsonResponse(res, 400, { ok: false, error: '缺少 prompt' }); return }
              const config = loadComfyConfig()
              if (config.baseUrl.trim() === '') {
                jsonResponse(res, 400, {
                  ok: false,
                  error: '还没有配置 ComfyUI：到「设置 → ComfyUI」填实例地址（本机默认 http://127.0.0.1:8188）并测试连接',
                })
                return
              }
              // 模型 id 形如 comfyui:<checkpoint>；兼容直接传 checkpoint 或留空用配置默认值
              const rawModel = String(body.model ?? '').trim()
              // 1.9.0 · 本地预设模型（comfyui:local-<id>）：按预设 workflow 生成（SD1.5+LCM / FLUX.2 Klein 4B）
              const localPreset = findLocalPresetByModelId(rawModel)
              if (localPreset !== undefined && !isLocalPresetInstalled(localPreset.id)) {
                jsonResponse(res, 400, {
                  ok: false,
                  error: `模型文件不完整：${localPreset.title} 还没有下载完。请到「设置 → ComfyUI（本地生图）→ 一键准备」把模型下载完整`,
                })
                return
              }
              const checkpoint = rawModel.replace(/^comfyui:/i, '').trim() || config.checkpoint.trim()
              if (localPreset === undefined && checkpoint === '') {
                jsonResponse(res, 400, {
                  ok: false,
                  error: '还没有选择模型：到「设置 → ComfyUI」读取模型并选默认 checkpoint，或在生图页模型下拉里选「本地 · ...」',
                })
                return
              }
              const size = parseComfySize(body.size)
              const widthRaw = size !== null ? size.width : Number(body.width)
              const heightRaw = size !== null ? size.height : Number(body.height)
              if (body.size !== undefined && body.size !== '' && size === null
                && !(Number.isFinite(widthRaw) && Number.isFinite(heightRaw))) {
                jsonResponse(res, 400, { ok: false, error: `尺寸格式不合法：${String(body.size).slice(0, 40)}（应为 1024x1024 这样的 宽x高）` })
                return
              }
              // 参考图（图生图）：取第一张作为底图（ComfyUI 内置节点不支持多图拼接）
              let inputImage: { data: Buffer; filename: string } | undefined
              const refs = Array.isArray(body.images)
                ? (body.images as unknown[]).filter((r): r is string => typeof r === 'string' && r.trim() !== '')
                : []
              if (localPreset?.workflow === 'flux2-klein-4b' && refs.length > 0) {
                jsonResponse(res, 400, {
                  ok: false,
                  error: 'FLUX.2 Klein 4B 目前只支持文生图：要带参考图请改选本地模型「SD1.5 + LCM」或云端模型',
                })
                return
              }
              if (refs.length > 0) {
                try {
                  inputImage = await readImageBytesForLocal(refs[0]!)
                } catch (e) {
                  jsonResponse(res, 400, { ok: false, error: e instanceof Error ? e.message : '参考图不可用' })
                  return
                }
              }
              const result = await comfyGenerate(config, prompt, {
                checkpoint: localPreset === undefined ? checkpoint : undefined,
                preset: localPreset?.id,
                negative: typeof body.negative === 'string' ? body.negative : undefined,
                seed: body.seed !== undefined && body.seed !== null ? Number(body.seed) : undefined,
                steps: body.steps !== undefined ? Number(body.steps) : undefined,
                cfg: body.cfg !== undefined ? Number(body.cfg) : undefined,
                sampler: typeof body.sampler === 'string' ? body.sampler : undefined,
                scheduler: typeof body.scheduler === 'string' ? body.scheduler : undefined,
                width: Number.isFinite(widthRaw) ? widthRaw : undefined,
                height: Number.isFinite(heightRaw) ? heightRaw : undefined,
                denoise: body.denoise !== undefined ? Number(body.denoise) : undefined,
                timeoutMs: body.timeoutMs !== undefined ? Number(body.timeoutMs) : undefined,
                inputImage,
              })
              if (!result.ok) {
                jsonResponse(res, 502, { ok: false, error: result.detail, detail: result.detail })
                return
              }
              const urls = result.files.map(file => mediaUrlOfPath(file)).filter(url => url !== '')
              if (urls.length === 0) {
                jsonResponse(res, 502, { ok: false, error: '图片已生成但无法映射到媒体地址', detail: result.detail })
                return
              }
              jsonResponse(res, 200, {
                ok: true,
                url: urls[0],
                urls,
                files: result.files,
                detail: result.detail,
                seed: result.seed,
                checkpoint: result.checkpoint,
              })
              return
            }

            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        if (path.startsWith('/agnes-studio/api/animate')) {
          try {
            const sub = path.slice('/agnes-studio/api/animate'.length).replace(/^\//, '')
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}

            if (method === 'POST' && sub === 'transfer') {
              const result = await runAnimate(
                {
                  call: async (vendor, endpoint, opts) => {
                    const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                    // 厂商 base URL 通常已经带 /v1，而调用方习惯写 '/v1/videos'，
                    // 直接拼会变成 /v1/v1/videos —— 这里统一收敛一次。
                    const base = getVendorBaseUrl(vendor).replace(/\/+$/, '')
                    const url = base.endsWith('/v1') && endpoint.startsWith('/v1/')
                      ? base + endpoint.slice(3)
                      : base + endpoint
                    const resp = await vendorFetch(url, {
                      method: opts?.method ?? 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
                      body: opts?.body === undefined ? undefined : JSON.stringify(opts.body),
                      timeoutMs: opts?.timeoutMs,
                    })
                    return resp
                  },
                },
                {
                  image: String(body.image ?? ''),
                  referenceVideo: body.referenceVideo === undefined ? undefined : String(body.referenceVideo),
                  prompt: body.prompt === undefined ? undefined : String(body.prompt),
                  seconds: body.seconds === undefined ? undefined : Number(body.seconds),
                  model: body.model === undefined ? undefined : String(body.model),
                },
              )
              jsonResponse(res, result.ok ? 200 : 502, result)
              return
            }

            jsonResponse(res, 404, { error: 'not found' })
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        if (path.startsWith('/agnes-studio/api/keypool')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) as Record<string, unknown> : {}
            const vendors = ['agnes', 'deepseek', 'qwen', 'doubao', 'minimax', 'mimo', 'ollama']
            jsonResponse(res, 200, {
              ok: true,
              pools: vendors.map(vendor => ({
                vendor,
                size: poolSize(vendor),
                keys: describePool(vendor),
              })),
              note: '每把 KEY 前 4 后 4 可见。要加多把，用 <VENDOR>_API_KEY_2、_3 这样的环境变量。',
            })
            void body
            return
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── Video parse (视频解析) API ────────────────────────────────
        if (path.startsWith('/agnes-studio/api/video')) {
          try {
            // 报告导出：把某一任务的分析结果渲染成可打印 HTML
            const reportMatch = /^\/agnes-studio\/api\/video\/report\/([A-Za-z0-9]+)$/.exec(path)
            if (method === 'GET' && reportMatch !== null) {
              const html = renderAnalysisReport(reportMatch[1])
              if (html === null) {
                jsonResponse(res, 404, { error: '任务不存在或尚未完成分析' })
                return
              }
              res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
              res.end(html)
              return
            }
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const videoparseHost: VideoparseHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleVideoparseRoute(method, path, body, videoparseHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── VPT (视频提示词) API ─────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/vpt')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const videoparseHost: VideoparseHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleVptRoute(method, path, body, videoparseHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Wechat (微信公众号) API ──────────────────────────────────
        if (path.startsWith('/agnes-studio/api/wechat')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const wechatHost: WechatHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleWechatRoute(method, path, body, wechatHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── Localfiles (本地文件) API ────────────────────────────────
        if (path.startsWith('/agnes-studio/api/localfiles')) {
          try {
            const body = method === 'POST' ? JSON.parse(await readBody(req)) : {}
            const wechatHost: WechatHost = {
              resolveKey: async (vendor: string) => {
                if (vendor === 'ollama') return 'ollama'
                return resolveApiKeyForVendor(ctx, vendor)
              },
              call: async (vendor, endpoint, opts = {}) => {
                const apiKey = await resolveApiKeyForVendor(ctx, vendor)
                const url = buildUpstreamUrl(getVendorBaseUrl(vendor), endpoint)
                const upstreamMethod = opts.method === 'GET' ? 'GET' : 'POST'
                return vendorFetch(url, {
                  method: upstreamMethod,
                  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                  body: upstreamMethod === 'GET' ? undefined : JSON.stringify(opts.body ?? {}),
                  timeoutMs: opts.timeoutMs || 120_000,
                })
              },
              callVision,
              callSpeech,
            }
            const result = await handleLocalfilesRoute(method, path, body, wechatHost)
            if (result) {
              jsonResponse(res, result.status, result.data)
              return
            }
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
            return
          }
        }

        // ── ffmpeg capability probe (drives the UI's setup hints) ──────
        if (path === '/agnes-studio/api/ffmpeg') {
          try {
            jsonResponse(res, 200, await ffmpegStatus())
          } catch (e) {
            jsonResponse(res, 200, { available: false, hint: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 1.7.0：角色卡（本地 JSON，套用到生图 / 生视频）───────────────
        if (path === '/agnes-studio/api/characters' || path.startsWith('/agnes-studio/api/characters/')) {
          try {
            if (path === '/agnes-studio/api/characters' && method === 'GET') {
              jsonResponse(res, 200, { ok: true, characters: listCharacters() })
              return
            }
            if (path === '/agnes-studio/api/characters' && method === 'POST') {
              const body = JSON.parse(await readBody(req)) as Record<string, unknown>
              const card = saveCharacter({
                id: typeof body.id === 'string' ? body.id : undefined,
                name: String(body.name ?? ''),
                prompt: typeof body.prompt === 'string' ? body.prompt : '',
                refImages: Array.isArray(body.refImages) ? body.refImages as string[] : [],
                tags: Array.isArray(body.tags) ? body.tags as string[] : [],
              })
              jsonResponse(res, 200, { ok: true, character: card })
              return
            }
            if (path.startsWith('/agnes-studio/api/characters/') && method === 'DELETE') {
              let id = ''
              try { id = decodeURIComponent(path.slice('/agnes-studio/api/characters/'.length)) } catch { id = '' }
              if (id === '' || /\.|\/|\\/.test(id)) {
                jsonResponse(res, 400, { ok: false, error: '角色 id 不合法' })
                return
              }
              const deleted = deleteCharacter(id)
              if (!deleted) { jsonResponse(res, 404, { ok: false, error: '角色不存在' }); return }
              jsonResponse(res, 200, { ok: true, deleted: id })
              return
            }
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
          } catch (e) {
            jsonResponse(res, 400, { ok: false, error: e instanceof Error ? e.message : '角色卡操作失败' })
          }
          return
        }

        // ── 创作台（Oh Story 图形化）文件层 API ─────────────────────────
        // 不走 /oh-story/*（那套要 DSH sessionId，我们的槽位能否拿到未验证），
        // 改为：工作区清单读 DSH 注册表 + 其余操作显式传 root。
        if (path.startsWith('/agnes-studio/api/ohstory')) {
          try {
            const sub = path.slice('/agnes-studio/api/ohstory'.length).replace(/^\//, '')
            const q = new URL(req.url ?? '/', 'http://dsh.invalid')
            const root = q.searchParams.get('root') ?? ''
            const guardRoot = (candidate: string): string | null => {
              if (candidate === '') return null
              const verdict = isAllowedStoryRoot(candidate)
              return verdict.ok ? candidate : null
            }
            // 403 时回传具体原因（允许哪些根、或为何被拦），前端直接展示给用户。
            const rejected = (candidate: string): void => {
              const verdict = isAllowedStoryRoot(candidate)
              jsonResponse(res, 403, {
                error: verdict.ok ? `root 不在允许范围：${candidate}` : verdict.reason,
              })
            }

            if (method === 'GET' && sub === 'workspaces') {
              jsonResponse(res, 200, { workspaces: listDshWorkspaces(process.env.DSH_HOME) })
              return
            }
            if (method === 'GET' && sub === 'projects') {
              if (root === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(root)) { rejected(root); return }
              jsonResponse(res, 200, { projects: detectCreativeProjects(root) })
              return
            }
            // 1.7.0：创作台项目 → EPUB（写到 项目/导出/<书名>.epub，并把二进制回给前端下载）
            if (method === 'GET' && sub === 'export-epub') {
              if (root === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(root)) { rejected(root); return }
              const dir = q.searchParams.get('dir') ?? ''
              try {
                const out = exportProjectEpub(root, dir)
                const asciiName = 'book-' + Date.now().toString(36) + '.epub'
                res.writeHead(200, {
                  'Content-Type': 'application/epub+zip',
                  'Content-Length': String(out.data.length),
                  'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(out.fileName)}`,
                  'Cache-Control': 'no-store',
                  'X-Agnes-Epub-Rel': encodeURIComponent(out.rel),
                  'X-Agnes-Epub-Chapters': String(out.chapters),
                  'X-Agnes-Epub-Bytes': String(out.bytes),
                })
                res.end(out.data)
              } catch (e) {
                jsonResponse(res, 400, { error: e instanceof Error ? e.message : 'EPUB 导出失败' })
              }
              return
            }
            if (method === 'GET' && sub === 'list') {
              if (root === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(root)) { rejected(root); return }
              jsonResponse(res, 200, { entries: listEntries(root, q.searchParams.get('rel') ?? '') })
              return
            }
            if (method === 'GET' && sub === 'file') {
              if (root === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(root)) { rejected(root); return }
              const rel = q.searchParams.get('rel') ?? ''
              jsonResponse(res, 200, { rel, ...readText(root, rel) })
              return
            }
            if (method === 'POST' && sub === 'file') {
              const body = JSON.parse(await readBody(req))
              const writeRoot = String(body?.root ?? '')
              if (writeRoot === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(writeRoot)) { rejected(writeRoot); return }
              const bytes = writeText(writeRoot, String(body?.rel ?? ''), String(body?.content ?? ''))
              jsonResponse(res, 200, { ok: true, bytes })
              return
            }
            if (method === 'POST' && sub === 'project') {
              const body = JSON.parse(await readBody(req))
              const kind = body?.kind === 'short' ? 'short' : 'long'
              const projectRoot = String(body?.root ?? '')
              if (projectRoot === '') { jsonResponse(res, 400, { error: '缺少 root' }); return }
              if (!guardRoot(projectRoot)) { rejected(projectRoot); return }
              const dir = createProject(projectRoot, kind, String(body?.name ?? ''))
              jsonResponse(res, 200, { ok: true, dir })
              return
            }
            jsonResponse(res, 404, { error: '未知的创作台接口: ' + sub })
          } catch (e) {
            jsonResponse(res, 400, { error: e instanceof Error ? e.message : '创作台接口失败' })
          }
          return
        }

        // ── Prompt Expert API ──────────────────────────────────────────
        if (path.startsWith('/agnes-studio/api/prompt-expert')) {
          try {
            const expertResult = await handlePromptExpertRoute(
              method, path,
              method === 'POST' ? JSON.parse(await readBody(req)) : {},
              // `resolveApiKey` never existed — the reference threw inside the
              // handler and every prompt-expert call died as a bogus 401.
              (v: string) => (v === 'ollama' ? Promise.resolve('ollama') : resolveApiKeyForVendor(ctx, v)),
              getVendorFromModel,
            )
            if (expertResult) jsonResponse(res, expertResult.status, expertResult.data)
            else textResponse(res, 405, 'method not allowed')
          } catch (e) {
            jsonResponse(res, 500, { error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 一键更新（POST /agnes-studio/api/update-apply）─────────────────
        // 客户端徽标上的「一键更新」点它：宿主调用官方 pluginManager.updateBundle。
        // 版本优先由宿主重新 listVersions 选（客户端 hint 只在缺 listVersions 的
        // 精简服务上做严格校验兜底）；单飞、无新版本不调用、
        // 服务不可用/失败一律转成可读 JSON —— 路由本身绝不抛未捕获异常。
        if (path === '/agnes-studio/api/update-apply') {
          if (method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            // 读 JSON body 与同文件其它 POST 路由一致；空 body 也放行。
            // version 只是提示：官方服务有 listVersions 时以宿主重新查询为准。
            const raw = await readBody(req)
            let hintVersion: string | undefined
            if (raw.trim() !== '') {
              let body: unknown
              try {
                body = JSON.parse(raw)
              } catch {
                jsonResponse(res, 400, { ok: false, error: '请求体不是合法 JSON' })
                return
              }
              if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
                const version = (body as Record<string, unknown>).version
                if (typeof version === 'string' && version.trim() !== '') hintVersion = version.trim()
              }
            }
            const result = await applyUpdate(ctx, hintVersion)
            jsonResponse(res, result.status, result.body)
          } catch (e) {
            jsonResponse(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
          }
          return
        }

        // ── 更新检查（客户端徽标读它）────────────────────────────────────
        // npm 查询在宿主侧做，24h 一次、5s 超时、失败完全静默（见 update-check.ts）；
        // 这个路由只读内存里的结果，**永远不做网络请求**，所以前端刷新页面是零成本的。
        if (path === '/agnes-studio/api/update-check') {
          jsonResponse(res, 200, describeUpdate())
          return
        }

        // ── 404 catch-all ───────────────────────────────────────────────
        textResponse(res, 404, 'not found')
      }

      return ctx.webServer.register({
        kind: 'prefix',
        path: '/agnes-studio/api',
        handler,
      })
    },
    'dsh-agnes-studio: api-proxy',
  )

  // ── System prompt announcement ──────────────────────────────────────
  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'plugin:dsh-agnes-studio',
      order: SECTION_ORDER,
      text: AGNES_STUDIO_GUIDANCE,
    }),
    'dsh-agnes-studio: prompt section',
  )
}

export { analyzeVideo, chooseGridPlan, evenSampleTimes } from './video-analyzer.js'
