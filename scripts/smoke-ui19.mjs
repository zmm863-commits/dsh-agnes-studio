#!/usr/bin/env node
/**
 * 1.9.0 · 本地生图「一键准备」静态冒烟（不触网、不起浏览器）。
 * 真实运行链路由 smoke-190-host.mjs（假 ComfyUI + 假便携版 + 真实 HTTP）与
 * e2e-190.mjs（真实浏览器，宿主接口 mock）覆盖：
 *   A. 平台与模型预设：NVIDIA / Intel 官方 GitHub 链接、国内源、许可
 *   B. 宿主：下载 / 解压 / 启动 / 任务状态 / 定位目录 / 路由
 *   C. 客户端：一键准备 UI、可点击链接、进度、自动切本地模型、i18n
 *   D. 打包：7zr.exe + 许可、构建产物、测试脚本、版本
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio 1.9.0 smoke test（本地生图 · 一键准备）\n')
const pkg = JSON.parse(read('package.json'))
const presets = read('src/localgen-presets.ts')
const lg = read('src/localgen-engine.ts')
const index = read('src/index.ts')
const engine = read('src/comfyui-engine.ts')
const mcfg = read('src/client/model-config-panel.tsx')
const panel = read('src/client/panel.tsx')
const lgEngine = read('src/localgen-engine.ts')
const promptExpert = read('src/client/prompt-expert-panel.tsx')
const vptPanel = read('src/client/vpt-panel.tsx')
const selector = read('src/client/selector-sections.tsx')
const workspace = read('src/client/image-video-workspace.tsx')
const relhist = read('src/client/release-history.ts')
const studio = read('src/client/studio.ts')
const en = read('src/client/i18n-en-d.ts')
const built = existsSync(join(root, 'lib', 'client.js')) ? read('lib/client.js') : ''
const hostBuilt = existsSync(join(root, 'lib', 'index.js')) ? read('lib/index.js') : ''

// ── A. 平台 / 模型预设 ───────────────────────────────────────────────────────
check('两个平台：NVIDIA / Intel 都指向官方 GitHub latest 直链（7z 便携版）',
  presets.includes('ComfyUI_windows_portable_nvidia.7z') && presets.includes('ComfyUI_windows_portable_intel.7z')
  && presets.includes('https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z')
  && presets.includes('https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_intel.7z'))
check('NVIDIA 推荐：FLUX.2 Klein 4B（4 步、Apache-2.0、约 13GB 显存）',
  presets.includes("id: 'flux2-klein-4b'") && presets.includes('FLUX.2 Klein 4B') && presets.includes('Apache-2.0')
  && presets.includes('flux-2-klein-4b.safetensors') && presets.includes('qwen_3_4b.safetensors') && presets.includes('flux2-vae.safetensors'))
check('Intel 核显推荐：SD1.5 + LCM（4 步、CFG 1.5、512×512、约 2.2GB）',
  presets.includes("id: 'sd15-lcm'") && presets.includes('SD1.5 + LCM') && presets.includes('lcm-lora-sdv1-5.safetensors')
  && presets.includes('v1-5-pruned-emaonly-fp16.safetensors') && presets.includes('cfg: 1.5') && presets.includes("baseSize: '512x512'"))
check('模型走国内源：ModelScope + hf-mirror（含回退 URL），不使用 HuggingFace 直连',
  presets.includes('https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/diffusion_models/flux-2-klein-4b.safetensors')
  && presets.includes('https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/diffusion_models/flux-2-klein-4b.safetensors')
  && presets.includes('https://hf-mirror.com/latent-consistency/lcm-lora-sdv1-5/resolve/main/pytorch_lora_weights.safetensors')
  && !/https:\/\/huggingface\.co\/[^'\s]+\/resolve\//.test(presets))
check('下载重试：429 / 5xx / 网络错误原地退避重试（3s / 12s / 27s，.part 续传），HTML 反爬不重试直接换源', /isRetryableDownloadError/.test(lg) && /HTTP \(429/.test(lg) && /attempt <= 4/.test(lg) && /attempt \* attempt \* 3000/.test(lg) && /errors\.push/.test(lg))
check('许可写清楚：Apache-2.0 / CreativeML OpenRAIL-M / MIT（含许可链接）',
  presets.includes('Apache-2.0（可商用）') && presets.includes('CreativeML OpenRAIL-M（SD1.5）+ MIT（LCM LoRA）') && presets.includes('licenseUrl'))

// ── B. 宿主引擎 ──────────────────────────────────────────────────────────────
check('宿主引擎导出：状态 / 一键准备 / 下载模型 / 安装包 / 启动 / 停止 / 定位',
  /export async function getLocalGenState/.test(lg) && /export function startBootstrapJob/.test(lg) && /export function startModelJob/.test(lg)
  && /export function startInstallJob/.test(lg) && /export async function startLocalComfy/.test(lg) && /export async function stopLocalComfy/.test(lg)
  && /export function locateLocalComfyDir/.test(lg) && /export function installedLocalModelEntries/.test(lg) && /export function detectPortableInDir/.test(lg))
check('下载：流式落盘 + .part 续传（Range）+ 国内源逐个回退 + 进度节流',
  /headers\.Range = `bytes=\$\{partSize\}-`/.test(lg) && /downloadWithFallback/.test(lg) && /renameSync\(part, dest\)/.test(lg) && /\.part/.test(lg))
check('解压：优先随包 7zr.exe，按 -o<目录> 解压，失败带输出尾，可取消',
  /vendor', '7zip', '7zr\.exe'/.test(lg) && /spawn\(sevenZip, \['x', '-y', '-bd', `-o\$\{destDir\}`/.test(lg) && /解压失败（退出码/.test(lg) && /signal\.addEventListener\('abort'/.test(lg))
check('启动：Windows 便携版走 --windows-standalone-build；Linux 独立安装走 --cpu；占用端口自动换',
  /info\.kind === 'linux'/.test(lg) && /'--windows-standalone-build'/.test(lg) && /'--cpu'/.test(lg) && /launchArgs/.test(lg)
  && /async function pickPort/.test(lg) && /comfyStatus\(\{ baseUrl, token: '', checkpoint: '' \}, 1500\)/.test(lg))
check('启动等待：上限 300 秒（慢盘 / 首启 >2 分钟）+ 等待心跳（秒数 + 日志尾行）写进任务 message', /const START_WAIT_MS = 300_000/.test(lg) && /onProgress\?: \(elapsedSec: number, lastLogLine: string\)/.test(lg) && /reportProgress/.test(lg) && /已等 \$\{elapsedSec\} 秒/.test(lg))
check('任务状态落盘：一次一个任务、阶段/进度/失败原因/取消、宿主重启中断可识别',
  /writeJobFile/.test(lg) && /已有本地生图任务在进行中/.test(lg) && /任务被宿主重启中断/.test(lg) && /cancelLocalGenJob/.test(lg) && /phase: 'download-model'/.test(lg))
check('便携版识别：python_embeded + ComfyUI/main.py；NVIDIA / Intel 目录名与启动脚本；仅匹配平台',
  /join\(root, 'ComfyUI', 'main\.py'\)/.test(lg) && /lower\.includes\('intel'\)/.test(lg) && /lower\.includes\('nvidia'\)/.test(lg) && /run_intel_gpu\.bat/.test(lg) && /onlyPlatform/.test(lg))
check('磁盘空间检查、启动日志尾部、停止（Windows taskkill / POSIX 进程组）',
  /ensureDiskSpace/.test(lg) && /statfsSync/.test(lg) && /readLocalGenLogs/.test(lg) && /taskkill/.test(lg) && /process\.kill\(-pid/.test(lg))

// ── C. 路由与生成 ────────────────────────────────────────────────────────────
check('宿主路由 /agnes-studio/api/localgen/*：state / prepare / model / install-archive / start / stop / locate / logs / job',
  /path\.startsWith\('\/agnes-studio\/api\/localgen'\)/.test(index) && /sub === 'prepare'/.test(index) && /sub === 'install-archive'/.test(index)
  && /sub === 'locate'/.test(index) && /sub === 'start'/.test(index) && /sub === 'stop'/.test(index) && /sub === 'logs'/.test(index) && /sub === 'job\/cancel'/.test(index))
check('/api/models 注入已安装的本地预设（comfyui:local-*），未安装不出现（由宿主状态决定）',
  /installedLocalModelEntries\(\)/.test(index) && /imageModels\[entry\.id\] = entry\.label/.test(index))
check('生成路由：识别 comfyui:local-* 预设，缺文件 400、FLUX.2 带参考图 400、传 preset 给引擎',
  /findLocalPresetByModelId\(rawModel\)/.test(index) && /模型文件不完整/.test(index) && /只支持文生图/.test(index)
  && /preset: localPreset\?\.id/.test(index))
check('引擎：SD1.5 + LCM workflow（LoraLoader + lcm/sgm_uniform）与 FLUX.2 Klein workflow（UNETLoader/CLIPLoader flux2/Flux2Scheduler/CFGGuider/SamplerCustomAdvanced）',
  /export function buildLcmWorkflow/.test(engine) && /class_type: 'LoraLoader'/.test(engine) && /\|\| 'lcm'/.test(engine) && /\|\| 'sgm_uniform'/.test(engine)
  && /export function buildFlux2Workflow/.test(engine) && /class_type: 'UNETLoader'/.test(engine) && /type: 'flux2'/.test(engine)
  && /class_type: 'Flux2Scheduler'/.test(engine) && /class_type: 'CFGGuider'/.test(engine) && /class_type: 'SamplerCustomAdvanced'/.test(engine)
  && /class_type: 'EmptyFlux2LatentImage'/.test(engine) && /class_type: 'ConditioningZeroOut'/.test(engine))
check('引擎：comfyGenerate 支持 preset；FLUX.2 仅文生图、SD1.5 支持图生图；默认超时更长',
  /options\.preset/.test(engine) && /FLUX\.2 Klein 4B 目前只支持文生图/.test(engine) && /preset\?\.workflow === 'flux2-klein-4b' \? 20 \* 60 \* 1000/.test(engine))
check('既有 1.8 单 checkpoint workflow 未被破坏（文生图 / 图生图 / 上传 / 落盘）',
  /class_type: 'CheckpointLoaderSimple', inputs: \{ ckpt_name: checkpoint \}/.test(engine) && /latent_image: isImg2Img \? \['12', 0\] : \['5', 0\]/.test(engine) && /upload\/image/.test(engine))

// ── D. 客户端 ────────────────────────────────────────────────────────────────
check('设置页：一键准备区块、平台按钮、可点击的 GitHub 下载链接（target=_blank）',
  /data-agnes-localgen-section/.test(mcfg) && /data-agnes-platform/.test(mcfg) && /data-agnes-comfy-download/.test(mcfg) && /target: '_blank'/.test(mcfg) && /rel: 'noreferrer'/.test(mcfg))
check('设置页：模型卡片带国内源链接、推荐/已安装徽标、单模型下载；进度条与取消/启动/停止/日志',
  /data-agnes-model-preset/.test(mcfg) && /data-agnes-model-link/.test(mcfg) && /data-agnes-installed/.test(mcfg) && /data-agnes-download-model/.test(mcfg)
  && /data-agnes-job-bar/.test(mcfg) && /data-agnes-cancel/.test(mcfg) && /data-agnes-start/.test(mcfg) && /data-agnes-stop/.test(mcfg) && /data-agnes-logs-toggle/.test(mcfg))
check('设置页：手动选择已有目录 / 解压已下载 7z；非 Windows 不显示一键按钮并给出说明',
  /data-agnes-locate/.test(mcfg) && /data-agnes-install-dir/.test(mcfg) && /data-agnes-install-archive/.test(mcfg) && /data-agnes-not-windows/.test(mcfg))
check('完成后广播带 detail.preferredModel 的事件；生图页自动切到本地模型并按模型给尺寸（SD1.5 → 512×512）',
  /autoLocal: true, preferredModel/.test(mcfg) && /ev instanceof CustomEvent/.test(panel) && /wantLocal/.test(panel) && /getImageSizeOptions\(target\)/.test(panel)
  && /comfyui:local-sd15-lcm/.test(studio) && /'512x512'/.test(studio))
check('新界面文案英文词条齐备（一键准备 / 平台 / 模型 / 日志 / 进度等）',
  en.includes('"本地生图 · 一键准备"') && en.includes('"一键准备（ComfyUI + 推荐模型）"') && en.includes('"模型（国内源下载）"')
  && en.includes('"启动 ComfyUI"') && en.includes('"停止 ComfyUI"') && en.includes('"查看启动日志"') && en.includes('"下载模型（国内源）"'))

// ── E. 打包 / 版本 / 测试 ────────────────────────────────────────────────────
check('随包 7zr.exe（存在且是 PE 可执行）+ 许可文件 + NOTICE 归属', existsSync(join(root, 'vendor', '7zip', '7zr.exe')) && statSync(join(root, 'vendor', '7zip', '7zr.exe')).size > 100000
  && existsSync(join(root, 'vendor', '7zip', 'License.txt')) && read('NOTICE.md').includes('7-Zip') && read('NOTICE.md').includes('vendor/7zip/7zr.exe'))
check('package files 含 vendor（7zr 随 npm 包发布）', Array.isArray(pkg.files) && pkg.files.includes('vendor'))
check('client 构建产物含本地生图一键准备 UI 标记', built.includes('data-agnes-localgen-section') && built.includes('一键准备（ComfyUI + 推荐模型）') && built.includes('data-agnes-comfy-download') && built.includes('comfyui:local-'))
check('host 构建产物含 localgen 路由 / 预设 / workflow', hostBuilt.includes('/agnes-studio/api/localgen') && hostBuilt.includes('localgen') && hostBuilt.includes('Flux2Scheduler') && hostBuilt.includes('LoraLoader'))
check('版本 1.9.4：package / asset-meta / release-history 同步', pkg.version === '1.9.4' && read('src/asset-meta.ts').includes("PLUGIN_VERSION = '1.9.4'") && read('src/client/release-history.ts').includes("version: '1.9.4'"))
check('1.9.1：提示词专家 / VPT / 画布改用宿主过滤后的 textModels（只含已配置厂商），不再传全量常量',
  /const \[textModels, setTextModels\]/.test(panel) && /setTextModels\(models\.text\)/.test(panel)
  && /createElement\(PromptExpertPanel, \{\s*textModels,/.test(panel) && /createElement\(VptPanel, \{ textModels \}\)/.test(panel)
  && /createElement\(CanvasPanel, \{\s*textModels,/.test(panel)
  && !/createElement\(PromptExpertPanel, \{[^}]{0,80}TEXT_MODEL_OPTIONS/.test(panel)
  && !/createElement\(CanvasPanel, \{[^}]{0,80}TEXT_MODEL_OPTIONS/.test(panel))
check('1.9.1：模型列表刷新后，提示词专家 / VPT 自动切到可用模型（避免停留在已不可用模型上）',
  /if \(textModels\[model\] !== undefined\) return/.test(promptExpert) && /\}, \[textModels, model\]\)/.test(promptExpert)
  && /if \(modelOptions\[model\] !== undefined\) return/.test(vptPanel) && /\}, \[textModels, model\]\)/.test(vptPanel))
check('1.9.1：设置页按类分栏（模型与密钥 / 本地生图 / 高级 / 关于），display:none 保留挂载状态',
  /SETTINGS_TABS/.test(mcfg) && /label: '模型与密钥'/.test(mcfg) && /label: '本地生图'/.test(mcfg) && /label: '高级'/.test(mcfg) && /label: '关于'/.test(mcfg)
  && /data-agnes-settings-tabs/.test(mcfg) && /'data-agnes-settings-panel': 'models'/.test(mcfg) && /'data-agnes-settings-panel': 'local'/.test(mcfg)
  && /'data-agnes-settings-panel': 'advanced'/.test(mcfg) && /'data-agnes-settings-panel': 'about'/.test(mcfg) && /settingsPanelStyle/.test(mcfg))
check('1.9.1：任务提醒 / 面板打开耗时归入设置「高级」；分类英文词条齐备',
  /advancedTop/.test(mcfg) && /props\.advancedTop \?\? null/.test(mcfg) && /data-agnes-settings-advanced-top/.test(panel)
  && /createElement\(OpenMetrics, \{ times: openTimes \}\)/.test(panel) && /createElement\(TaskNotifyCard\)/.test(panel)
  && en.includes('"模型与密钥": "Models & Keys"') && en.includes('"本地生图": "Local Images"') && en.includes('"高级": "Advanced"') && en.includes('"关于": "About"'))
check('1.9.2：大文件 4 连接并行分段下载（Range 续传 / 回退单连接 / 换源清分片）',
  /const PARALLEL_CONNECTIONS = 4/.test(lgEngine) && /async function downloadParallel/.test(lgEngine) && /RangeUnsupportedError/.test(lgEngine)
  && /expectedBytes >= PARALLEL_MIN_BYTES/.test(lgEngine) && /Range: `bytes=\$\{from\}-`/.test(lgEngine)
  && /cleanupParallelParts\(dest\)/.test(lgEngine) && /if \(urlIndex > 0\) cleanupParallelParts/.test(lgEngine))
check('1.9.2：Linux uv 缓存同盘 + 去掉 UV_LINK_MODE=copy、磁盘估算上调',
  lgEngine.includes("const uvCache = join(dir, '.uv-cache')")
  && lgEngine.includes('UV_CACHE_DIR: uvCache')
  && !lgEngine.includes("UV_LINK_MODE: 'copy'")
  && /platform === 'nvidia' \? 12 \* 1024 \*\* 3/.test(lgEngine))
check('1.9.2：下载进度显示实时速度/剩余时间；Windows 便携包国内镜像回退',
  /speedBps\?: number/.test(lgEngine) && /etaSeconds\?: number/.test(lgEngine)
  && /function jobProgressWriter/.test(lgEngine) && read('src/client/model-config-panel.tsx').includes('约剩 {0}')
  && lgEngine.includes('https://gh-proxy.org/') && lgEngine.includes('https://ghproxy.net/')
  && lgEngine.includes('windowsArchiveSources'))
check('1.9.4：Windows 便携包新增 gh.2i.gs 加速源 + 多源测试覆盖（AGNES_LOCALGEN_COMFY_URLS）',
  lgEngine.includes('https://gh.2i.gs/') && /gh\.2i\.gs（GitHub 加速）/.test(lgEngine)
  && /AGNES_LOCALGEN_COMFY_URLS_\$\{platform\.toUpperCase\(\)\}/.test(lgEngine)
  && read('scripts/smoke-190-host.mjs').includes('AGNES_LOCALGEN_COMFY_URLS_NVIDIA') && read('scripts/smoke-190-host.mjs').includes('多源下载先测速选最快源'))
check('1.9.4：大文件多源下载前并发测速并按速度排序（≥256MB，读 256KB / 1.5s 后 cancel）',
  /const SOURCE_PROBE_MIN_BYTES = 256 \* 1024 \* 1024/.test(lgEngine) && /const SOURCE_PROBE_BYTES = 256 \* 1024/.test(lgEngine)
  && /const SOURCE_PROBE_TIMEOUT_MS = 1_500/.test(lgEngine) && /async function measureSourceSpeed/.test(lgEngine)
  && /async function rankSourcesBySpeed/.test(lgEngine) && /reader\.cancel\(\)/.test(lgEngine)
  && /expectedBytes >= SOURCE_PROBE_MIN_BYTES && urls\.length > 1/.test(lgEngine) && /await rankSourcesBySpeed\(urls, signal\)/.test(lgEngine))
check('1.9.4：下载前测速排序保留 4 连接分段/续传/换源；gh.2i.gs 作默认首选源',
  /candidates\[urlIndex\]/.test(lgEngine) && /cleanupParallelParts\(dest\)/.test(lgEngine)
  && /\{ label: 'gh\.2i\.gs（GitHub 加速）', url: `https:\/\/gh\.2i\.gs\/\$\{def\.downloadUrl\}` \}/.test(lgEngine))
check('测试脚本与 CI 纳入 1.9.0：smoke-ui19 / smoke-190-host / e2e-190', existsSync(join(root, 'scripts', 'smoke-ui19.mjs')) && existsSync(join(root, 'scripts', 'smoke-190-host.mjs')) && existsSync(join(root, 'scripts', 'e2e-190.mjs')))

// ── E2. 实验性功能标注（2027-01-01 发布要求）────────────────────────────────
check('ComfyUI / 本地生图标注实验性：标题徽标 + 说明「实验性功能…未来会继续探索更多本地化实验」',
  /function ExperimentalBadge/.test(mcfg) && /'data-agnes-experimental': ''/.test(mcfg)
  && /createElement\(ExperimentalBadge\)/.test(mcfg) && /data-agnes-experimental-note/.test(mcfg)
  && /本地生图（ComfyUI）为实验性功能/.test(mcfg) && /未来会继续探索更多本地化实验/.test(mcfg)
  && /ComfyUI（本地生图）为实验性功能|ComfyUI）为实验性功能|实验性功能，未来会继续探索更多本地化实验/.test(mcfg)
  && /t\('本地生图 · 一键准备'\), createElement\(ExperimentalBadge\)/.test(mcfg)
  && /t\('ComfyUI（本地生图）'\), createElement\(ExperimentalBadge\)/.test(mcfg))
check('本地模型标签「本地 · 实验性」；生图页提示实验性 + 未来探索本地化实验 + SD1.5 英文提示',
  /t\('本地 · 实验性'\)/.test(selector) && /data-agnes-local-experimental-hint/.test(workspace)
  && /未来会继续探索更多本地化实验/.test(workspace) && /data-agnes-local-english-hint/.test(workspace)
  && /只认英文/.test(workspace))
check('实验性英译 + 版本历史实验性要点', en.includes('"实验性": "Experimental"') && en.includes('"本地 · 实验性": "Local · Experimental"') && en.includes('experimental feature') && /实验性功能/.test(relhist) && /本地化实验/.test(relhist))

// ── F. Linux 一键安装（1.9.0 增补）──────────────────────────────────────────
check('Linux 三平台：NVIDIA / Intel / CPU（无显卡）；CPU 推荐 SD1.5 + LCM', /'cpu'/.test(presets) && /LOCAL_LINUX_PLATFORMS/.test(presets) && presets.includes("label: 'CPU（无显卡）'") && /recommendedFor: \['intel', 'cpu'\]/.test(presets) && /platform === 'nvidia' \? 'flux2-klein-4b' : 'sd15-lcm'/.test(presets))
check('Linux 安装源全部国内优先：NJU 独立 Python 3.12、Gitee / gh-proxy ComfyUI 源码、SJTU PyTorch、清华 + 阿里云 + 腾讯云 PyPI',
  presets.includes('mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/20261215/cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only.tar.gz')
  && presets.includes('https://gitee.com/mirrors/ComfyUI/repository/archive/master.tar.gz')
  && presets.includes('https://gh-proxy.com/https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/v0.50.0.tar.gz')
  && presets.includes('https://mirror.sjtu.edu.cn/pytorch-wheels/cpu') && presets.includes('https://mirror.sjtu.edu.cn/pytorch-wheels/cu130') && presets.includes('https://mirror.sjtu.edu.cn/pytorch-wheels/xpu')
  && presets.includes('https://pypi.tuna.tsinghua.edu.cn/simple') && presets.includes('https://mirrors.aliyun.com/pypi/simple') && presets.includes('https://mirrors.cloud.tencent.com/pypi/simple'))
check('Linux 引擎：独立 Python 解压 → 源码解压 → uv → PyTorch（变体索引）→ requirements（约束 torch 版本）→ 元数据 + 符号链接',
  /ensureLinuxInstalled/.test(lg) && /LINUX_PYTHON\.filename/.test(lg)
  && /linuxComfySources/.test(lg) && /UV_CACHE_DIR: uvCache/.test(lg) && /--constraint/.test(lg) && /writeLinuxMeta/.test(lg) && /symlinkSync/.test(lg) && /localgen-linux\.json/.test(lg))
check('Linux 启动参数：kind=linux 时不带 --windows-standalone-build，CPU 加 --cpu',
  /info\.kind === 'linux'/.test(lg) && /\.\.\.\(info\.platform === 'cpu' \? \['--cpu'\] : \[\]\)/.test(lg) && /--listen', '127\.0\.0\.1', '--port', String\(port\)/.test(lg))
check('Linux 硬件探测：NVIDIA 需 /dev/nvidia0；Intel 需 /dev/dri/renderD* + DRM vendor 0x8086（仅宿主 sysfs 不算）；否则 CPU',
  /export function detectLinuxHardware/.test(lg) && /\/dev\/nvidia0/.test(lg) && /hasRender/.test(lg) && /\/dev\/dri/.test(lg) && /0x8086/.test(lg) && /没有检测到 NVIDIA 显卡/.test(lg) && /没有检测到 Intel 显卡/.test(lg) && /AGNES_LOCALGEN_FORCE_HARDWARE/.test(lg))
check('Linux 校验：不支持 7z 便携包；平台允许 cpu；模拟 win32 仅测试用', /Linux 版由「一键准备」自动下载并安装/.test(lg) && /不支持 7z 便携包/.test(lg) && /value === 'cpu'/.test(lg) && /AGNES_LOCALGEN_OS/.test(lg))
check('Linux 状态：linux / supportedOS / detectedPlatform / hardwareDetail / Linux 平台列表（kind=linux）/ linuxInstall 镜像信息',
  /linux: isLinux/.test(lg) && /supportedOS: osKind === 'win32' \|\| osKind === 'linux'/.test(lg) && /detectedPlatform: detected === null \? undefined : detected\.platform/.test(lg) && /LOCAL_LINUX_PLATFORMS/.test(lg) && /linuxInstall: isLinux \?/.test(lg))
check('下载器：curl UA 规避 Gitee 反爬 + HTML 响应判定（换源）+ 国内源回退', /User-Agent': 'curl\/8\.11\.1'/.test(lg) && /text\/html/.test(lg) && /镜像返回了网页而不是文件/.test(lg) && /downloadWithFallback/.test(lg))
check('设置页：Linux 三平台 / 检测行 / CPU 默认选中 / ComfyUI 项目（GitHub）+ 国内镜像（Gitee）/ 隐藏 7z 行 / Python 一键准备文案',
  /detectedPlatform/.test(mcfg) && /data-agnes-detected/.test(mcfg) && /ComfyUI 项目（GitHub）/.test(mcfg) && /国内镜像（Gitee）/.test(mcfg) && /一键准备（Python \+ ComfyUI \+ 推荐模型）/.test(mcfg) && /!isLinux/.test(mcfg) && /独立 Python 3.12/.test(mcfg) && /CPU 可用/.test(mcfg))
check('Linux 文案英译齐备：CPU、检测、Gitee、Python 一键准备、容器数据目录说明', en.includes('"CPU（无显卡）": "CPU (no GPU)"') && en.includes('"本机检测：{0}": "Detected: {0}"') && en.includes('"国内镜像（Gitee）": "Domestic mirror (Gitee)"') && en.includes('"一键准备（Python + ComfyUI + 推荐模型）"') && en.includes('works inside containers'))
check('Linux 测试与 CI：smoke-191-linux-host / e2e-191-linux', existsSync(join(root, 'scripts', 'smoke-191-linux-host.mjs')) && existsSync(join(root, 'scripts', 'e2e-191-linux.mjs')) && read('.github/workflows/test.yml').includes('smoke-191-linux-host.mjs'))

console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All checks passed.')
