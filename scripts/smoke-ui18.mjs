#!/usr/bin/env node
/**
 * 1.8.0 · 本地生图（ComfyUI）静态冒烟（不触网、不起浏览器）。
 * 真实运行链路由 smoke-180-host.mjs（假 ComfyUI + host-harness）与 e2e-180.mjs（真实浏览器）覆盖：
 *   A. 宿主：/api/models 列本地模型、/api/comfy/generate 扩展参数、图生图上传
 *   B. 客户端：generateImage 的 comfyui: 分支、模型「本地」标签、设置页 ComfyUI 向导、模型刷新事件
 *   C. 版本 / 构建产物 / 测试文件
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

console.log('dsh-agnes-studio 1.8.0 smoke test（本地生图 · ComfyUI）\n')
const pkg = JSON.parse(read('package.json'))
const built = existsSync(join(root, 'lib/client.js')) ? read('lib/client.js') : ''
const hostBuilt = existsSync(join(root, 'lib/index.js')) ? read('lib/index.js') : ''
const engine = read('src/comfyui-engine.ts')
const index = read('src/index.ts')
const studio = read('src/client/studio.ts')
const selector = read('src/client/selector-sections.tsx')
const panel = read('src/client/panel.tsx')
const mcfg = read('src/client/model-config-panel.tsx')
const en = read('src/client/i18n-en-d.ts')

// ── A. 宿主引擎与路由 ─────────────────────────────────────────────────────
check('引擎导出 workflow 构建 / 模型列表缓存 / 状态 / checkpoint', /export function buildComfyWorkflow/.test(engine) && /export async function comfyModelsForPicker/.test(engine) && /export function clearComfyModelsCache/.test(engine) && /export async function comfyStatus/.test(engine) && /export async function comfyCheckpoints/.test(engine))
check('workflow：KSampler 支持 steps/cfg/sampler/scheduler/denoise，CheckpointLoaderSimple 用所选 checkpoint', /class_type: 'KSampler'/.test(engine) && /sampler_name: sampler/.test(engine) && /scheduler,/.test(engine) && /cfg,/.test(engine) && /denoise,/.test(engine) && /class_type: 'CheckpointLoaderSimple', inputs: \{ ckpt_name: checkpoint \}/.test(engine))
check('文生图：EmptyLatentImage 用请求的宽高；图生图：LoadImage → ImageScale → VAEEncode → KSampler(denoise)', /class_type: 'EmptyLatentImage', inputs: \{ width, height, batch_size: 1 \}/.test(engine) && /class_type: 'LoadImage', inputs: \{ image: inputImage \}/.test(engine) && /class_type: 'ImageScale'/.test(engine) && /class_type: 'VAEEncode', inputs: \{ pixels: \['11', 0\], vae: \['4', 2\] \}/.test(engine) && /latent_image: isImg2Img \? \['12', 0\] : \['5', 0\]/.test(engine))
check('图生图上传：POST /upload/image（multipart：image/overwrite/type）并带鉴权', /comfyFetch\(config, '\/upload\/image'/.test(engine) && /form\.append\('image', new Blob/.test(engine) && /form\.append\('type', 'input'\)/.test(engine))
check('出图落盘：dataRoot/agent/images/comfy-*.png（进入媒体路由与产物库）', /join\(dataRoot\(\), 'agent', 'images'\)/.test(engine) && /`comfy-\$\{Date\.now\(\)\.toString\(36\)\}-\$\{files\.length\}\$\{ext\}`/.test(engine))
check('错误可读：缺 checkpoint / 节点校验失败 / execution_error（含节点与异常）/ 超时', /还没有选择模型/.test(engine) && /node_errors/.test(engine) && /execution_error/.test(engine) && /CUDA|execution_error/.test(engine) && /等待 ComfyUI 出图超时/.test(engine))
check('宿主 /api/models 注入 comfyui:<checkpoint> 模型与 comfyui 状态（配置后才有；15s 缓存）', /for \(const ck of comfyCheckpoints\) imageModels\[/.test(index) && /本地 · \$\{ck\}/.test(index) && /comfyui: \{ configured: comfyConfiguredNow, reachable: comfyReachable, checkpoints: comfyCheckpoints \}/.test(index) && /comfyModelsForPicker\(comfyCfg\)/.test(index))
check('宿主 /api/comfy/generate 扩展：model/size/images/denoise/seed/steps/cfg/sampler/scheduler', /const checkpoint = rawModel\.replace\(\/\^comfyui:\/i, ''\)\.trim\(\) \|\| config\.checkpoint\.trim\(\)/.test(index) && /if \(refs\.length > 0\)/.test(index) && /inputImage = await readImageBytesForLocal\(refs\[0\]!\)/.test(index) && /denoise: body\.denoise !== undefined/.test(index) && /sampler: typeof body\.sampler === 'string'/.test(index))
check('宿主 generate 返回媒体 URL（mediaUrlOfPath）并区分 400 / 502', /const urls = result\.files\.map\(file => mediaUrlOfPath\(file\)\)/.test(index) && /还没有配置 ComfyUI：到「设置 → ComfyUI」/.test(index) && /jsonResponse\(res, 502, \{ ok: false, error: result\.detail/.test(index))
check('参考图读取：data URL / 本机媒体 URL / 外网 http(s)（≤25MB）', /async function readImageBytesForLocal/.test(index) && /data:image\\\/\(png\|jpeg\|jpg\|webp\);base64/.test(index) && /resolveMediaRef\(value\)/.test(index) && /checkOutboundUrl\(value\)/.test(index) && /25 \* 1024 \* 1024/.test(index))
check('尺寸解析：宽x高 / × 号，非法尺寸 400', /function parseComfySize/.test(index) && /尺寸格式不合法/.test(index))

// ── B. 客户端 ──────────────────────────────────────────────────────────────
check('generateImage：comfyui: 模型走 /api/comfy/generate（不经过 /api/proxy）', /if \(model\.startsWith\('comfyui:'\)\)/.test(studio) && /fetch\('\/agnes-studio\/api\/comfy\/generate'/.test(studio) && /model: model\.slice\('comfyui:'\.length\)/.test(studio) && /本地 ComfyUI 生成失败（HTTP \{0\}）/.test(studio))
check('生成请求带 prompt / size / images / seed / negative，并支持 AbortSignal', /prompt: req\.prompt/.test(studio) && /size: req\.size \|\| '1024x1024'/.test(studio) && /images: req\.images !== undefined && req\.images\.length > 0 \? req\.images : undefined/.test(studio) && /signal: signal \?\? req\.signal/.test(studio))
check('模型选择器：comfyui: 模型打「本地 · 实验性」标签（不是付费）', /const local = value\.startsWith\('comfyui:'\)/.test(selector) && /local\s*\?\s*createElement\('span', \{ className: 'agnes-model-tag agnes-model-tag-free' \}, t\('本地 · 实验性'\)\)/.test(selector))
check('保存 / 测试 ComfyUI 后广播 agnes-refresh-models，面板监听并重拉模型', /new CustomEvent\('agnes-refresh-models'\)/.test(mcfg) && /window\.addEventListener\('agnes-refresh-models', refreshModels\)/.test(panel) && /window\.removeEventListener\('agnes-refresh-models', refreshModels\)/.test(panel))
check('设置页 ComfyUI 向导：本机 8188 快捷填入 / 测试并读取模型 / 状态与显卡 / checkpoint 下拉 / 模型数提示', /data-agnes-comfy-section/.test(mcfg) && /用本机 8188/.test(mcfg) && /测试并读取模型/.test(mcfg) && /data-agnes-comfy-status/.test(mcfg) && /Mock RTX|vram_total/.test(mcfg) && /agnes-comfy-checkpoint/.test(mcfg) && /data-agnes-comfy-models/.test(mcfg))
check('未配置 / 连不上时给出安装或启动指引（不改宿主环境、不自动安装）', /没连上 ComfyUI：本机装好后运行 python main\.py --listen 127\.0\.0\.1/.test(mcfg) && /还没配置：点「用本机 8188」/.test(mcfg))
check('ComfyUI（本地生图）区英文词条齐备', /"ComfyUI（本地生图）": "ComfyUI \(local image generation\)"/.test(en) && /"本地": "Local"/.test(en) && /"用本机 8188": "Use localhost:8188"/.test(en) && /"本地 ComfyUI 生成失败（HTTP \{0\}）"/.test(en))
check('历史 / 批量 / PK 通过 generateImage 共用（未新增旁路）', /const resp = await generateImage\(/.test(panel) && !/comfy\/generate/.test(panel))

// ── C. 版本 / 构建产物 / 测试 ───────────────────────────────────────────────
check('client 构建产物含本地生图标记', built.includes('/api/comfy/generate') && built.includes('本地 ComfyUI 生成失败') && built.includes('测试并读取模型') && built.includes('agnes-comfy-checkpoint') && built.includes('comfyui:'))
check('host 构建产物含 workflow / 模型列表 / 上传', hostBuilt.includes('CheckpointLoaderSimple') && hostBuilt.includes('upload/image') && hostBuilt.includes('comfyModelsForPicker'))
check('package 版本不低于 1.8.0', Number(pkg.version.split('.')[0]) === 1 && Number(pkg.version.split('.')[1]) >= 8, pkg.version)
check('asset-meta / release-history 同步当前版本', read('src/asset-meta.ts').includes(`PLUGIN_VERSION = '${pkg.version}'`) && read('src/client/release-history.ts').includes(`version: '${pkg.version}'`))
check('宿主集成测试与浏览器 E2E 存在', existsSync(join(root, 'scripts/smoke-180-host.mjs')) && existsSync(join(root, 'scripts/e2e-180.mjs')))

console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All checks passed.')
