#!/usr/bin/env node
/**
 * 1.6.0 · 三个新功能静态冒烟（不触网、不起浏览器）：
 *   A. 视频解析 / VPT 支持在线视频链接（yt-dlp 下载）
 *   B. 多模型同屏 PK（生图）
 *   C. 素材库多选图片合成 GIF
 * 真实运行链路由 scripts/smoke-160-host.mjs（宿主 + ffmpeg/yt-dlp）与 scripts/e2e-160.mjs（真实浏览器）覆盖。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio 1.6.0 smoke test（多模型 PK / 视频链接 / GIF）\n')
const built = existsSync(join(root, 'lib/client.js')) ? read('lib/client.js') : ''
const hostBuilt = existsSync(join(root, 'lib/index.js')) ? read('lib/index.js') : ''
const vpEngine = read('src/videoparse-engine.ts')
const vpPanel = read('src/client/videoparse-panel.tsx')
const panel = read('src/client/panel.tsx')
const queue = read('src/client/queue.ts')
const workspace = read('src/client/image-video-workspace.tsx')
const library = read('src/client/media-library-panel.tsx')
const gif = existsSync(join(root, 'src/gif-engine.ts')) ? read('src/gif-engine.ts') : ''
const index = read('src/index.ts')
const css = read('src/client/styles/12-library-delivery.ts')
const enD = read('src/client/i18n-en-d.ts')
const pkg = JSON.parse(read('package.json'))

// ── A. 在线视频链接 ─────────────────────────────────────────────────────────
check('videoparse-engine 导出 downloadVideoFromUrl 并识别 http(s) 链接',
  vpEngine.includes('export async function downloadVideoFromUrl') && vpEngine.includes('export function isVideoDownloadUrl'))
check('yt-dlp 调用：spawn 参数数组、--no-playlist、800M 上限、AGNES_YTDLP 可覆盖、超时保护',
  vpEngine.includes("spawn(bin, args") && vpEngine.includes("'--no-playlist'") && vpEngine.includes("'800M'")
  && vpEngine.includes('AGNES_YTDLP') && vpEngine.includes('SIGKILL'))
check('下载落 dataRoot/videoparse/downloads，ENOENT 给「找不到 yt-dlp」可读错误',
  vpEngine.includes("join(dataRoot(), 'videoparse', 'downloads')") && vpEngine.includes('找不到 yt-dlp'))
check('路由 POST /video/url 返回 { ok, video_file }', vpEngine.includes("sub === 'url'") && vpEngine.includes('video_file } = await downloadVideoFromUrl'))
check('客户端 resolveVideoFile：http(s) 先调 /url 再交 /parse；VPT 同用',
  vpPanel.includes('async function resolveVideoFile') && vpPanel.includes("apiCall<{ ok?: boolean; video_file?: string; error?: string }>(API_VIDEO, 'POST', '/url'")
  && (vpPanel.match(/resolveVideoFile\(/g) || []).length >= 3)
check('两个面板输入框提示支持链接、下载中按钮文案', vpPanel.includes('视频文件路径或视频链接') && vpPanel.includes("phase === 'download'"))

// ── B. 多模型同屏 PK ───────────────────────────────────────────────────────
check('queue.ImageJobParams 增加 models?: string[]', queue.includes('models?: string[]') && queue.includes('多模型同屏 PK'))
check('panel：compareModels 状态 + buildImageParams 生成 models（过滤未配置模型、最多 4 个）',
  panel.includes('const [compareModels, setCompareModels]') && panel.includes('const pkModels = tab === \'image\' && compareModels.length >= 2')
  && panel.includes('slice(0, 4)') && panel.includes('models: isPk ? pkModels : undefined'))
check('runImageJob：PK 独立分支（每模型 1 张、同种子、单模型失败不拖累、全失败才抛）',
  panel.includes('const isPk = pkModels.length >= 2') && panel.includes('const usedSeed = isPk ? params.seeds[0] : params.seeds[i]')
  && panel.includes('failedModels.push(usedModel)') && panel.includes('if (isPk && produced.length === 0)'))
check('批量 / PK 的 batchId 提到循环外只生成一次（修复历史分组）',
  panel.includes('const batchId = newBatchId(total)') && panel.includes('batchId,'))
check('工作区：PK 模型 chip、提示语、小样条标模型名', workspace.includes('agnes-pk-chip') && workspace.includes('多模型同屏 PK（最多 4 个）')
  && workspace.includes('agnes-batch-thumb-model') && workspace.includes('(batch > 1 || isPk) && batchResults.length > 0'))
check('PK 样式与英文词典', css.includes('.agnes-pk-chip.active') && css.includes('.agnes-batch-thumb-with-model')
  && enD.includes('"多模型同屏 PK（最多 4 个）": "Multi-model side-by-side (up to 4)"'))

// ── C. 素材库合成 GIF ───────────────────────────────────────────────────────
check('gif-engine：containedPath 校验、只收图片（不含 GIF）、上限 24 张、两遍调色板',
  gif.includes('containedPath(root, rel)') && gif.includes('IMAGE_EXT') && gif.includes('MAX_FRAMES = 24')
  && gif.includes('palettegen') && gif.includes('paletteuse') && gif.includes("'-loop', '1', '-t', perFrame"))
check('宿主路由 POST /agnes-studio/api/media/gif（400 带可读错误）', index.includes("path === '/agnes-studio/api/media/gif' && method === 'POST'") && index.includes('buildGifFromRels'))
check('素材库：勾选图片 → 合成 GIF 按钮 + gifSelected（POST rels/fps，成功后刷新）',
  library.includes("const gifSelected = async") && library.includes("fetch('/agnes-studio/api/media/gif'")
  && library.includes('合成 GIF（{0}）') && library.includes('gifTargets'))
check('GIF 英文词典', enD.includes('"合成 GIF（{0}）": "Make GIF ({0})"') && enD.includes('"GIF 合成失败：{0}": "GIF creation failed: {0}"'))

// ── 构建产物与版本 ──────────────────────────────────────────────────────────
check('client 构建产物含 PK / 链接 / GIF 标记', built.includes('agnes-pk-chip') && built.includes('resolveVideoFile') && built.includes('合成 GIF') && built.includes('agnes-batch-thumb-model'))
check('host 构建产物含 yt-dlp 下载与 GIF 路由', hostBuilt.includes('yt-dlp') && hostBuilt.includes('/agnes-studio/api/media/gif'))
check('package 版本不低于 1.6.0', Number(pkg.version.split('.')[0]) === 1 && Number(pkg.version.split('.')[1]) >= 6, pkg.version)
check('asset-meta / release-history 同步当前版本', read('src/asset-meta.ts').includes(`PLUGIN_VERSION = '${pkg.version}'`) && read('src/client/release-history.ts').includes(`version: '${pkg.version}'`))
check('宿主集成测试与浏览器 E2E 存在且可跳过',
  existsSync(join(root, 'scripts/smoke-160-host.mjs')) && read('scripts/smoke-160-host.mjs').includes('SKIP')
  && existsSync(join(root, 'scripts/e2e-160.mjs')) && read('scripts/e2e-160.mjs').includes('SKIP'))

console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过`); process.exit(1) }
console.log('All checks passed.')
