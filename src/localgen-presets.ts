/**
 * 本地生图「一键准备」的静态预设（1.9.0）。
 *
 * 这里只放不会变的数据：两套平台（NVIDIA / Intel 核显）的 ComfyUI 便携版下载地址、
 * 两套模型的下载文件与国内源、许可以及生成参数。宿主 `localgen-engine.ts` 负责
 * 下载 / 解压 / 启动 / 写配置，`comfyui-engine.ts` 按 `workflow` 字段组对应的
 * ComfyUI 节点图，客户端设置页按这里返回的结构渲染下载卡片。
 *
 * 模型文件不在 GitHub Release 里再打包一份：ComfyUI 官方便携版走官方 GitHub
 * Release；模型文件直接走国内源（ModelScope / hf-mirror），由插件下载到本机
 * ComfyUI 的 models 目录 —— 这样不重复分发、不碰 2GB 单文件上限，国内也下得动。
 */

/** 平台类型。 */
export type LocalPlatform = 'nvidia' | 'intel'

/** 平台（ComfyUI 便携版）定义。 */
export interface LocalPlatformDef {
  id: LocalPlatform
  /** 「NVIDIA 显卡」「Intel 核显」 */
  label: string
  /** 「NVIDIA 便携版」 */
  packageLabel: string
  /** 7z 文件名（下载到 dataRoot/localgen/downloads 用） */
  archiveName: string
  /** 官方 GitHub Release 的 latest 直链（点击可下载；宿主自动下载也走它）。 */
  downloadUrl: string
  /** 官方包大约多少 MB（仅展示）。 */
  downloadSizeMB: number
  /** 解压后的目录名（用来识别便携版结构）。 */
  rootHint: string
  /** 官方启动脚本名。 */
  launcher: string
  /** 硬件/系统要求与提醒。 */
  requirements: string
  /** 官方 Release 页面（人工核对/下载备用）。 */
  releasePage: string
}

/** 两个平台。 */
export const LOCAL_PLATFORMS: Record<LocalPlatform, LocalPlatformDef> = {
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA 显卡',
    packageLabel: 'NVIDIA 便携版',
    archiveName: 'ComfyUI_windows_portable_nvidia.7z',
    downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_nvidia.7z',
    downloadSizeMB: 1879,
    rootHint: 'ComfyUI_windows_portable',
    launcher: 'run_nvidia_gpu.bat',
    requirements: 'Windows 10/11 x64 + NVIDIA 显卡（CUDA 13 版，建议 RTX 20 系及以上；GTX 10 系请用官方 CUDA 12.6 版）',
    releasePage: 'https://github.com/Comfy-Org/ComfyUI/releases/latest',
  },
  intel: {
    id: 'intel',
    label: 'Intel 核显',
    packageLabel: 'Intel 便携版',
    archiveName: 'ComfyUI_windows_portable_intel.7z',
    downloadUrl: 'https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_intel.7z',
    downloadSizeMB: 1338,
    rootHint: 'ComfyUI_windows_portable_intel',
    launcher: 'run_intel_gpu.bat',
    requirements: 'Windows 10/11 x64 + Intel Arc 系显卡 / Core Ultra 的 Arc 核显（需较新驱动）；老款 Iris Xe 不在官方 XPU 支持范围，可能只能回退 CPU',
    releasePage: 'https://github.com/Comfy-Org/ComfyUI/releases/latest',
  },
}

/** 模型文件（下载到 ComfyUI/models/<folder>/<name>）。 */
export interface LocalModelFile {
  /** ComfyUI/models 下的目标子目录：checkpoints / loras / diffusion_models / text_encoders / vae */
  folder: string
  /** 落盘文件名（可与源文件名不同，例如 LCM LoRA 重命名为 lcm-lora-sdv1-5.safetensors）。 */
  name: string
  /** 预计大小（字节；用于展示与进度估算，实际以响应头为准）。 */
  sizeBytes: number
  /** 可点击的直链（第一个为默认/国内源；后面的作为失败回退）。 */
  urls: Array<{ label: string; url: string }>
}

/** 模型预设。 */
export interface LocalModelPreset {
  id: string
  /** 生图页模型下拉里的 id（客户端/宿主都认 `comfyui:local-<id>`）。 */
  modelId: string
  /** 设置页卡片标题。 */
  title: string
  /** 生图页下拉显示名：「本地 · <modelLabel>」。 */
  modelLabel: string
  /** 用哪套 workflow（comfyui-engine 按它组节点图）。 */
  workflow: 'sd15-lcm' | 'flux2-klein-4b'
  /** 这套模型最推荐哪个平台。 */
  recommendedFor: LocalPlatform[]
  /** 推荐的基础尺寸、步数、CFG（用于展示与生成默认值）。 */
  steps: number
  cfg: number
  baseSize: string
  /** 显存 / 内存建议。 */
  vramHint: string
  /** 下载总大小（MB，展示用）。 */
  downloadSizeMB: number
  /** 许可说明（展示用）。 */
  license: string
  licenseUrl: string
  /** 卡片上的补充说明。 */
  notes: string
  /** 可点击的链接（国内源页面 / 直链）。 */
  links: Array<{ label: string; url: string }>
  files: LocalModelFile[]
}

const MB = 1024 * 1024
const GITHUB_RELEASE = 'https://github.com/Comfy-Org/ComfyUI/releases/latest'

/**
 * 模型预设。顺序即设置页卡片顺序（N 卡推荐在前；另一张在核显下也会显示，
 * 但标注不推荐并说明显存要求）。
 */
export const LOCAL_MODEL_PRESETS: LocalModelPreset[] = [
  {
    id: 'flux2-klein-4b',
    modelId: 'comfyui:local-flux2-klein-4b',
    title: 'FLUX.2 Klein 4B',
    modelLabel: 'FLUX.2 Klein 4B（4 步）',
    workflow: 'flux2-klein-4b',
    recommendedFor: ['nvidia'],
    steps: 4,
    cfg: 1,
    baseSize: '1024x1024',
    vramHint: '约 13GB 显存（官方建议 RTX 3090 / 4070 及以上）；核显不推荐',
    downloadSizeMB: 15385,
    license: 'Apache-2.0（可商用）',
    licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
    notes: 'Black Forest Labs 2026-10 发布，官方称是 FLUX 系列最快：4 步、1024×1024、支持文生图与多参考编辑（本插件当前接文生图）。下载约 15.4GB，解压后占磁盘约 16GB；生成时约 13GB 显存。',
    links: [
      { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B' },
      { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B' },
      { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/diffusion_models/flux-2-klein-4b.safetensors' },
    ],
    files: [
      {
        folder: 'diffusion_models',
        name: 'flux-2-klein-4b.safetensors',
        sizeBytes: 7392 * MB,
        urls: [
          { label: 'ModelScope', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/diffusion_models/flux-2-klein-4b.safetensors' },
          { label: 'hf-mirror', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/diffusion_models/flux-2-klein-4b.safetensors' },
        ],
      },
      {
        folder: 'text_encoders',
        name: 'qwen_3_4b.safetensors',
        sizeBytes: 7672.3 * MB,
        urls: [
          { label: 'ModelScope', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/text_encoders/qwen_3_4b.safetensors' },
          { label: 'hf-mirror', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors' },
        ],
      },
      {
        folder: 'vae',
        name: 'flux2-vae.safetensors',
        sizeBytes: 320.6 * MB,
        urls: [
          { label: 'ModelScope', url: 'https://modelscope.cn/models/Comfy-Org/flux2-klein-4B/resolve/master/split_files/vae/flux2-vae.safetensors' },
          { label: 'hf-mirror', url: 'https://hf-mirror.com/Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors' },
        ],
      },
    ],
  },
  {
    id: 'sd15-lcm',
    modelId: 'comfyui:local-sd15-lcm',
    title: 'SD1.5 + LCM LoRA',
    modelLabel: 'SD1.5 + LCM（4 步）',
    workflow: 'sd15-lcm',
    recommendedFor: ['intel'],
    steps: 4,
    cfg: 1.5,
    baseSize: '512x512',
    vramHint: '约 2.2GB；核显共享内存 / 8GB 内存起即可，速度比新模型慢但稳定能出图',
    downloadSizeMB: 2163,
    license: 'CreativeML OpenRAIL-M（SD1.5）+ MIT（LCM LoRA）',
    licenseUrl: 'https://huggingface.co/spaces/CompVis/stable-diffusion-license',
    notes: '核显 / 低显存保底方案：SD1.5 fp16 + LCM LoRA，4 步、512×512；下载约 2.2GB，解压后磁盘约 2.3GB。不是最新模型（2022 基座 + 2023 加速 LoRA），但它是目前核显上最稳、最能出图的组合。',
    links: [
      { label: 'ModelScope 页面', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5' },
      { label: 'hf-mirror 页面', url: 'https://hf-mirror.com/Comfy-Org/stable-diffusion-1.5' },
      { label: 'ModelScope 直链', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5/resolve/master/v1-5-pruned-emaonly-fp16.safetensors' },
    ],
    files: [
      {
        folder: 'checkpoints',
        name: 'v1-5-pruned-emaonly-fp16.safetensors',
        sizeBytes: 2033.9 * MB,
        urls: [
          { label: 'ModelScope', url: 'https://modelscope.cn/models/Comfy-Org/stable-diffusion-1.5/resolve/master/v1-5-pruned-emaonly-fp16.safetensors' },
          { label: 'hf-mirror', url: 'https://hf-mirror.com/Comfy-Org/stable-diffusion-1.5/resolve/main/v1-5-pruned-emaonly-fp16.safetensors' },
        ],
      },
      {
        folder: 'loras',
        name: 'lcm-lora-sdv1-5.safetensors',
        sizeBytes: 128.4 * MB,
        urls: [
          { label: 'hf-mirror', url: 'https://hf-mirror.com/latent-consistency/lcm-lora-sdv1-5/resolve/main/pytorch_lora_weights.safetensors' },
        ],
      },
    ],
  },
]

/** 按平台推荐哪个模型。 */
export function recommendedPresetFor(platform: LocalPlatform): LocalModelPreset {
  const id = platform === 'intel' ? 'sd15-lcm' : 'flux2-klein-4b'
  return LOCAL_MODEL_PRESETS.find(p => p.id === id) ?? LOCAL_MODEL_PRESETS[0]!
}

/** 按预设 id 查（不接受模型 id）。 */
export function findLocalPresetById(id: string): LocalModelPreset | undefined {
  return LOCAL_MODEL_PRESETS.find(p => p.id === id)
}

/**
 * 从模型 id 识别本地预设：只认 `comfyui:local-<id>` 或 `local-<id>`，
 * 不把普通 checkpoint 名误认成预设。
 */
export function findLocalPresetByModelId(modelOrId: string): LocalModelPreset | undefined {
  const raw = String(modelOrId ?? '').trim().replace(/^comfyui:/i, '')
  if (!raw.toLowerCase().startsWith('local-')) return undefined
  return findLocalPresetById(raw.slice('local-'.length))
}

/** 预设是否推荐用于某平台。 */
export function isRecommendedFor(preset: LocalModelPreset, platform: LocalPlatform): boolean {
  return preset.recommendedFor.includes(platform)
}

/** 官方 ComfyUI 下载直链（给 UI 点击用）。 */
export function platformDownloadUrl(platform: LocalPlatform): string {
  return LOCAL_PLATFORMS[platform].downloadUrl
}

/** GitHub Release 页（给 UI「其他版本」链接用）。 */
export function comfyReleasePage(): string {
  return GITHUB_RELEASE
}
