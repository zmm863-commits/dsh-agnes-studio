# 更新日志

## v1.9.4 — 2027-01-02

主题：**修复 Windows 便携包下载只有 21KB/s 的问题：下载前多源测速选最快源 + 新增 gh.2i.gs 加速源。**

### 修复

- **多源测速排序**：≥256MB 且存在多个下载源时，下载前并发测速（每源 GET 读取最多 256KB 或 1.5 秒，随后 cancel），按真实速度降序重排后下载。1.9.2 只在报错/超时换源，GitHub 官方「能连但只有 21KB/s」会一直占着；现在会自动改走最快的源，测速失败/返回 HTML 的源得 0 分不入选。
- **新增 gh.2i.gs 加速源**：Windows 便携包默认源顺序 `gh.2i.gs` → GitHub 官方 → gh-proxy.org → gh-proxy.com → ghproxy.net。本机实测 gh.2i.gs 下载 `ComfyUI_windows_portable_intel.7z` 约 **10MB/s**（20 秒下 205MB），完整 1,403,003,776 字节下载后 SHA256 `85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7` 与 Comfy-Org/ComfyUI v0.50.0 Release 资产摘要完全一致。
- 测试夹具新增慢/快双源：慢源只发 1KB 后挂住、快源正常；验证测速后只从快源正式下载（慢源仅测速请求一次）。
- 注意：本版只做「下载前选最快源」，未做「下载中途持续低速时热切换」；gh.2i.gs 为第三方 GitHub 加速站，文件完整性以官方摘要核验为准。

### 验证

- `smoke-190-host` 新增「多源下载先测速选最快源」断言（慢源只测速、快源正式下载，归档字节完整）；全量通过。
- `smoke-191-linux-host` 33 项、`e2e-190` 28 项、`e2e-191-linux` 24 项、`smoke-ui19` 55 项。
- 完整 `npm test` 39/39 通过；`style-audit` 通过。
- 实测完整 Intel 便携包下载 1,403,003,776 字节 + SHA256 与官方一致；实测源速度：gh.2i.gs ~10MB/s，GitHub 官方/gh-proxy 等 0.02–0.23MB/s 或超时。

## v1.9.3 — 2027-01-02

主题：**修复侧栏「工作区」标题栏快捷入口按钮被固定在窗口正中央（issue #10）。**

### 修复

- **面板根节点样式作用域收紧**：`data-dsh-agnes-studio` 原先被同时用作「面板根节点」与「任意带该属性的节点」的作用域标记，根布局规则（`position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%)`、网格伪元素、窄屏 `100dvh` 等）会命中挂在侧栏「工作区」标题栏的快捷按钮，把它从标题栏里拽出来固定到视口中央。根级布局 / 主题规则（`[data-dsh-agnes-studio]`、`[data-ag-theme="dark"|"light"][data-dsh-agnes-studio]`、`[data-ag-size]`）全部用 `:where(.agnes-root)` 限定到真正的面板根节点（`panel.tsx` 的 `.agnes-root[data-dsh-agnes-studio]`），且 `:where` 不改变选择器优先级，不影响原有层叠结果。
- **侧栏插槽节点不再携带面板作用域属性**：`sidebar.session.action` / `sidebar.workspaces.header.action` / `sidebar.panellist.trailing` 三个插槽的根节点不再打 `data-dsh-agnes-studio`，只保留自己的 `.agnes-dsh-*` 类名；快捷按钮样式改为直接匹配 `.agnes-dsh-quick`（工作区标题栏里按钮自身没有外层 wrap，原先后代选择器匹配不到它，只能靠宿主按钮样式保持 28px）。
- **HMR 样式更新**：`injectStyles()` 发现 `<style>` 已存在时改为就地更新 `textContent`，插件热重载后无需整页刷新即可看到新样式。

### 验证

- `node scripts/style-audit.mjs --check`：12 层 / 12 文件 / 唯一选择器 1592 / 跨层重复 87 / shadowed 0，门禁通过。
- `npm run build`：tsdown + host/client 冒烟全部通过。
- `scripts/smoke-ui17.mjs` 新增 issue #10 回归断言（侧栏插槽不带 `data-dsh-agnes-studio`、侧栏样式不依赖该属性、所有根级规则都带 `:where(.agnes-root)`、`injectStyles` 就地更新）；`smoke-dsh14` / `smoke-ui14` / `smoke-ui19` 通过。
- `scripts/e2e-170.mjs` 新增断言：工作区标题栏按钮 `position !== fixed`、不在视口中央、命中 `.agnes-dsh-quick`（border-radius 8px）。

## v1.9.2 — 2027-01-01

主题：**本地生图下载提速（并行分段、换源超时、uv 同盘缓存、速度/剩余时间显示）。**

### 改进

- **并行分段下载**：≥32MB 的下载（Linux 独立 Python、Windows ComfyUI 便携包、SD1.5 / LCM / FLUX.2 模型）自动 4 连接分段并行；每个分片支持 Range 续传；服务器不支持 Range 时自动回退单连接。分片文件为 `*.part.N`，失败/取消保留以便续传；换源时清理旧分片避免混用。
- **换源更快**：每个源建立连接最多等 20 秒，超时/失败自动换下一个源；Windows 便携包在 GitHub 官方之外增加 `gh-proxy.org`、`gh-proxy.com`、`ghproxy.net` 国内加速镜像回退（官方优先）。
- **Linux 依赖安装加速**：uv 缓存改放到安装目录同盘的 `.uv-cache`，去掉 `UV_LINK_MODE=copy`；uv 用硬链接代替跨盘逐个复制 1.7 万个依赖文件（安装目录与 `/root/.cache` 跨 dataset 时硬链接会 EXDEV）。uv 缓存保留以便后续切换平台复用；磁盘估算同步增加约 3GB。
- **进度显示**：任务状态新增 `speedBps` / `etaSeconds`，进度条显示实时速度与预计剩余时间（`约剩 {0}`，格式 mm:ss）。

### 验证

- `scripts/smoke-190-host.mjs`：夹具调低并行阈值，模型/便携包下载走 4 连接 Range 分段并行，断言夹具收到 ≥4 次 Range 分段请求、文件字节完整。
- `scripts/smoke-191-linux-host.mjs`：并行 Range 下载 + `UV_CACHE_DIR=<install>/.uv-cache` 断言（假 uv 记录环境变量），全部通过。
- 实测 uv 同盘缓存：`six` 安装后缓存与安装文件同 inode（3 links）；跨盘 `/root/.cache/uv` 为副本（1 link），确认硬链接生效。
- 静态断言：`scripts/smoke-ui19.mjs` 增至 **52 项**（版本 1.9.2、并行下载器、uv 同盘缓存、速度/ETA、Windows 镜像回退）。

## v1.9.1 — 2027-01-01

主题：**修复提示词专家等页面文本模型下拉列出未配置厂商模型的问题；设置页按类分栏。**

### 新增 / 改进

- **设置页分类**：设置页从「一页到底」改为四栏——**模型与密钥**（默认模型、厂商密钥与端点、自定义模型、DSH 已配置的模型）、**本地生图**（ComfyUI 一键准备 / 手动连接）、**高级**（任务提醒、面板打开耗时、KEY 池、视频模型能力）、**关于**（版本历史）。分栏用 `display:none` 保留已挂载状态，切换回来不重跑 ComfyUI 探活、不丢一键准备进度；分类页签带 `data-agnes-settings-tab` 与 `aria-selected`；顶部不再常驻任务提醒与打开耗时卡。英文分类词条同步（Models & Keys / Local Images / Advanced / About）。

### 修复

- **提示词专家、视频解析（VPT）、画布页**的文本模型下拉改用宿主 `/api/models` 过滤后的已配置厂商模型列表。此前这三个页面直接传 `TEXT_MODEL_OPTIONS` 全量常量，会列出未配置 Key 的 MiniMax-M3、qwen-turbo、qwen-plus 等模型，选中后调用失败。
- 提示词专家与 VPT 在模型列表刷新后自动切到第一个可用模型，避免默认值停留在已不可用的模型上。
- 设置页仍保留全部厂商模型表（用于填写 / 管理 Key），不受影响；宿主 `/api/models` 的字段保持兼容（`textModels` + `unavailableModels` + `configuredVendors`）。

### 验证

- 静态断言：`scripts/smoke-ui19.mjs` 增至 **49 项**（版本 1.9.1、panel 的 `textModels` 状态与三个页面的传参、提示词专家 / VPT 的模型同步；设置页四栏 / 高级内容 / 英文词条）。
- 浏览器 E2E：`e2e-191-linux` 增至 **24 项**（新增设置页四栏切换：默认模型与密钥、关于显示版本历史、高级显示任务提醒 / 打开耗时、本地生图显示 ComfyUI）；`e2e-180` 20 项、`e2e-190` 28 项通过（打开设置后先切「本地生图」栏）。
- 真实浏览器（极空间容器版 DSH，profile 已换装 1.9.1 客户端）：提示词专家 → 文本模型下拉只显示 **agnes-3.0-flash / agnes-2.5-flash / deepseek-v4-flash / deepseek-chat / deepseek-reasoner**，不再出现 MiniMax-M3 / qwen-turbo / qwen-plus；设置页四栏切换正常（默认模型与密钥 / 本地生图 / 高级 / 关于）；无 pageerror。截图 15/25/34/35/36/37/39 重拍为带分类页签的界面。
- 顺带修复 `scripts/e2e-190.mjs` 完成态竞态：一键准备完成后等待 ComfyUI 状态刷新再断言（与 e2e-191 一致）；修复后完整复跑通过。
- 完整 `npm test` 39 个脚本通过；`style-audit --check` 通过。

## v1.9.0 — 2026-12-31

主题：**本地生图一键准备（实验性功能；Windows NVIDIA / Intel 核显 + Linux CPU / NVIDIA / Intel，模型走国内源）**。

> 说明：本地生图（ComfyUI，含 1.8.0 的接入与 1.9.0 的一键准备）为**实验性功能**——结果、速度与稳定性取决于本机硬件 / 模型 / 驱动；未来会继续探索更多本地化实验。1.8.0 未单独发布 npm，内容随 1.9.0 一并发布（同 1.6.0→1.7.0 惯例）。

### 新增

- **实验性功能标注（2027-01-01 发布要求）**：设置页「本地生图 · 一键准备」与「ComfyUI（本地生图）」标题加「实验性」徽标与说明（「本地生图（ComfyUI）为实验性功能…未来会继续探索更多本地化实验」）；本地模型下拉标签改为「本地 · 实验性」；生图页选中本地模型时显示实验性提示（SD1.5 另提示只认英文）；README / 版本说明 / 市场描述同步标注。
- **设置 → ComfyUI（本地生图）新增「本地生图 · 一键准备」**：选平台（NVIDIA 显卡 / Intel 核显）→ 点「一键准备（ComfyUI + 推荐模型）」，宿主自动完成：下载 ComfyUI 官方便携版（NVIDIA 约 1.88GB / Intel 约 1.34GB，GitHub Release latest 直链）→ 用随包 `7zr.exe` 解压 → 启动便携版自带的 Python → 轮询 `/system_stats` 就绪 → 从国内源下载模型到 `ComfyUI/models` → 写入地址与默认模型 → 生图页自动出现并选中「本地 · 模型名」。任务有阶段 / 进度百分比 / 字节 / 取消；状态落盘，页面刷新可续看，宿主重启后中断的任务会标注失败并提示重试。
- **Linux（含容器版 DSH）一键安装流程**：Linux x86_64 宿主上设置页多出 **CPU（无显卡）** 平台，并按本机硬件自动默认选中：NVIDIA 需可用的 `/dev/nvidia0`；Intel 需 `/dev/dri/renderD*` 且 `/sys/class/drm` 厂商 `0x8086`；否则 CPU（容器只暴露宿主 sysfs、未映射设备节点时不会误判有显卡）。点「一键准备（Python + ComfyUI + 推荐模型）」后，在 `dataRoot/localgen/install` 自动完成：
  1. 下载并解压 **独立 Python 3.12.16**（python-build-standalone，南京大学镜像；不依赖系统 Python / pip / venv，Debian 12 容器里也能装）；
  2. 下载并解压 **ComfyUI v0.50 源码**（Gitee 镜像优先，ghproxy / gh-proxy / GitHub 回退）；
  3. 用独立 Python 的 pip 从清华源装 **uv**，再用 uv 从 **SJTU 镜像**装 PyTorch（NVIDIA = cu130、Intel = xpu、CPU = cpu；PyTorch 官方回退）；
  4. 用 uv 安装 ComfyUI requirements（清华主源 + 阿里云 / 腾讯云补充源；约束文件固定 torch / torchvision，防止依赖解析换错变体）；下载遇 **429 限流 / 5xx / 网络抖动**原地退避重试（3s / 12s / 27s，`.part` 续传），不直接失败；
  5. 写入 `localgen-linux.json` + `python_embeded/python` 符号链接 → 启动（CPU 加 `--cpu`，不带 `--windows-standalone-build`；**等待上限 300 秒**，等待中每 1.5 秒刷新任务消息「已等 N 秒 + 日志尾行」）→ 下载模型 → 写 ComfyUI 配置。
  无对应硬件时选 NVIDIA / Intel 会返回可读提示（引导选 CPU 或映射设备），不会误装；Linux 上 7z 手动安装入口隐藏。下载器对 Gitee 用 curl UA 规避反爬、识别 HTML 响应并自动回退下一源。
- **模型预设（ModelScope / hf-mirror，失败自动回退）**：
  - NVIDIA 推荐 **FLUX.2 Klein 4B**：4 步、1024×1024、Apache-2.0；ComfyUI 核心节点 `UNETLoader` + `CLIPLoader(flux2)` + `VAELoader` + `Flux2Scheduler` + `CFGGuider` + `SamplerCustomAdvanced`；下载约 15.4GB、约 13GB 显存（RTX 3090 / 4070 及以上）；当前仅文生图（带参考图会返回可读提示）。
  - Intel 核显 / Linux CPU 推荐 **SD1.5 + LCM LoRA**：4 步、512×512、CFG 1.5、`sampler=lcm`、`scheduler=sgm_uniform`；下载约 2.2GB；`CheckpointLoaderSimple` + `LoraLoader` + `KSampler`，支持图生图（参考图上传）。这是核显 / CPU / 低显存的保底组合，不是最新模型。**SD1.5 的 CLIP 只认英文：中文提示词会出乱码或跑偏；默认负向词已改为英文，设置页与生图页（选中本地 SD1.5 时）都会提示用英文**；FLUX.2 与云端模型支持中文。
- **运行管理**：启动 / 停止 ComfyUI（端口占用自动顺延，Windows taskkill 杀进程树）、查看启动日志、选择已有目录（「使用此目录」）、Windows 解压手动下载的 7z（「解压并安装」）；Linux 由一键准备自动下载安装，不再显示 7z 行。
- **可点击链接**：Windows 设置页给 ComfyUI 官方 GitHub 下载直链（新标签页）与模型的 ModelScope / hf-mirror 页面、直链；Linux 设置页给 ComfyUI 项目 GitHub 与 Gitee 国内镜像链接及同样模型源链接；随包附带 `7zr.exe`（7-Zip 25.01，LGPL-2.1，`vendor/7zip/` 含许可与 NOTICE 归属）。
- **自动选中**：一键准备 / 下载模型完成后，事件带 `preferredModel`；生图页自动切到本地模型并按模型给默认尺寸（SD1.5 → 512×512，FLUX.2 → 1024×1024）。
- 新截图：`35-localgen-nvidia.png`、`36-localgen-intel.png`、`37-localgen-linux.png`（Linux / CPU / SD1.5 + LCM，浏览器 E2E mock 状态）。

### 验证

- `scripts/smoke-190-host.mjs`（45 项）：协议级假 ComfyUI + 假便携版模板 + 假 7z + 本地夹具（真实 HTTP，`AGNES_LOCALGEN_OS=win32` 模拟 Windows 分支）——一键准备（NVIDIA + FLUX.2 Klein 4B）、workflow 字段、FLUX.2 拒绝参考图、SD1.5 + LCM 下载与生成、图生图上传、停止 / 再启动 / 端口顺延 / 定位目录 / 错误分支。
- `scripts/smoke-191-linux-host.mjs`（31 项）：Linux 分支真实 HTTP + 真实 tar 解包 + 假独立 Python / 假 uv / 假 ComfyUI 源码 / 假 ComfyUI 服务——三平台、CPU 检测、无 N 卡 / Intel 时拒装、拒 7z、一键准备全命令断言（pip 装 uv 走清华、uv 装 PyTorch 走 SJTU CPU、requirements 三源 + 约束、符号链接 / 元数据、启动 `--cpu` 不带 `--windows-standalone-build`）、SD1.5 + LCM 生成、停止 / 启动 / 定位目录。
- `scripts/e2e-190.mjs`（28 项）：真实浏览器 + 宿主接口 mock——Windows 平台切换、可点击链接、实验性徽标/说明/标签/生图提示、一键准备进度、自动选本地模型、单独下载 SD1.5 + LCM（512×512）、停止 / 启动 / 日志、失败提示；全程无 pageerror。
- `scripts/e2e-191-linux.mjs`（20 项）：真实浏览器 + mock Linux 状态——三平台按钮、CPU 默认选中与检测行、实验性徽标/说明/标签/生图提示、GitHub / Gitee 链接、无 7z 行、Linux 说明、一键准备阶段（download-python → install-runtime → done）、自动选 SD1.5 + LCM、512×512、截图 37；全程无 pageerror。
- `scripts/smoke-ui19.mjs`（45 项）；`npm run bundle`、`style-audit --check`、完整 `npm test`（39 个脚本）复跑通过。
- **真实 Linux CPU 端到端验证**（本机 Debian 12 容器版 DSH，14 核 CPU，无显卡，独立 harness + 临时数据目录）：一键准备（CPU + SD1.5 + LCM）从开始到完成 **546 秒（约 9 分 6 秒）**——独立 Python 3.12.16（约 8 秒）、ComfyUI 源码（约 7 秒）、PyTorch 2.16.0+cpu（SJTU）、ComfyUI 依赖（清华主源 + 阿里云 / 腾讯云补充，约 4–5 分钟）、ComfyUI 启动就绪（约 5 秒）、SD1.5（2.0GB）+ LCM（129MB）从 ModelScope / hf-mirror 下载（约 3 分 20 秒）。**512×512、4 步真实出图**：英文提示词第一张 **61.7 秒**（含首次模型加载；采样 4 步约 43 秒）、热启动后约 **53 秒**（52.7 秒）；中文提示词在 SD1.5 上出现乱码 / 跑偏（因此补了英文默认负向词与界面提示）；真实出图样例存于 `docs/localgen-linux-sd15-real.png`。
- **本机 live 数据目录实测安装**：`/dsh/agnes-studio/localgen/install` 已按同一流程装好（CPU + SD1.5 + LCM），真实出图 **57.2 秒**（512×512、4 步、英文提示词，样例 `docs/localgen-linux-live-sd15.png`）。时间分布：独立 Python / 源码 / uv 约 5 秒；PyTorch 安装 + 导入探测约 3 分钟；ComfyUI 依赖安装约 5.5 分钟；ComfyUI 启动约 1 分钟；模型下载（含 hf-mirror 429 退避重试与 `.part` 续传）约 4 分钟；整段约 13 分钟（live `/dsh` 卷的 I/O 比临时目录慢）。live 预装时旧宿主进程（仍跑旧 1.9.0 构建）会抢占 `job.json`，因此安装任务改在隔离数据目录（只把 `installDir` 指向 live 安装目录）完成，属测试方式，不影响单宿主正常使用。
- **重启后真实环境测试（2026-12-31 18:05–18:12 HKT）**：用户重启 DSH（新构建生效）后点「一键准备」，在 `/dsh` 上 ComfyUI 冷启动超过原 120 秒上限：任务被判超时（`ComfyUI 进程已启动（端口 8188），但 120 秒内还没就绪`），同时 `comfyui/config.json` 仍指向旧端口 8189，页面看起来「一直不动」。修复：启动等待上限升至 **300 秒**，等待期间每 1.5 秒更新任务消息（已等秒数 + 日志尾行）。ComfyUI 随后就绪；live 上再次触发「一键准备」在 **240ms** 内复用运行中实例并写好 `baseUrl=127.0.0.1:8188`，live 真实出图成功（`/dsh/agnes-studio/agent/images/comfy-mybem01r-0.png`，样例 `docs/localgen-linux-after-restart-sd15.png`）。

### 限制

- 一键流程支持 **Windows 与 Linux（x86_64）**；macOS / 其他架构只显示手动说明与链接。容器里必须映射真实设备节点（NVIDIA `/dev/nvidia0` 或 Intel `/dev/dri/renderD*`）才会被识别为有显卡；只暴露宿主 sysfs 时按 CPU 处理。
- **Linux CPU 路径已真实端到端验证**（本机容器版 DSH，无显卡）；**Linux NVIDIA（cu130）与 Intel（xpu）变体未在真实显卡上验证**（本机无显卡）；容器需映射 `/dev/nvidia*`（NVIDIA）或 `/dev/dri`（Intel）才能检测到硬件，否则可选 CPU。真实显卡的驱动 / 显存 / 出图耗时需在目标机器确认。
- **尚未在真实 Windows + NVIDIA / Intel 核显上实机验证**；本轮按官方便携版结构、官方 ComfyUI 模板、协议级测试与 Linux CPU 实机验证。
- Intel 核显需 Arc 系 / Core Ultra 的 Arc 核显（官方 XPU 支持）；老款 Iris Xe 可能只能回退 CPU 或跑不动；核显 / CPU 出图速度取决于硬件规格。
- FLUX.2 Klein 4B 约 13GB 显存，8GB N 卡不适用；未接 fp4 文本编码器 / GGUF 量化；不支持它的图生图 / 多参考编辑。
- **SD1.5 + LCM 只认英文提示词**（CLIP 文本编码器）：中文提示词会出乱码 / 跑偏；已改用英文默认负向词并在设置页 / 生图页提示；FLUX.2 与云端模型支持中文。
  - 本地生图（ComfyUI）为**实验性功能**：效果 / 速度 / 稳定性取决于本机硬件、模型与驱动；当前只验证了 Linux CPU 真实出图，Windows 与 Linux 显卡路径未实机验证；后续会继续探索更多本地化实验。
- **慢盘冷启动**：容器 / 慢卷（如 `/dsh`）上 ComfyUI 首次启动（导入 torch）实测要 2–3 分钟，启动等待上限已放宽到 300 秒并显示进度；早先 120 秒超时后，等实例就绪再点一次「一键准备」会复用运行中实例并秒级完成（实测 240ms）。
- 模型从 ModelScope / hf-mirror 下载（15.4GB / 2.2GB），受网络与磁盘余量影响；ComfyUI 官方包不在本仓库 Release 重传：Windows 给官方 GitHub 直链，Linux 用独立 Python + 源码 + PyTorch 国内源自动安装。
- 取消会在下载 / 解压 / 命令执行阶段生效，但已下载 / 已解压的部分不会自动清理；应用内下载支持 `.part` + Range 续传。Linux 已安装的 Python / 源码 / torch 标记会复用，失败重试不会全部重来。

## v1.8.0 — 2026-12-31

> 注：本版本新增的本地生图（ComfyUI）为**实验性功能**；1.8.0 未单独发布 npm，内容随 1.9.0 一并发布。未来会继续探索更多本地化实验。

主题：**本地生图（ComfyUI）接入生图页**。

### 新增

- **本地 ComfyUI 成为生图页的正式模型来源**：设置 → ComfyUI（本地生图）——输入实例地址（本机默认 `http://127.0.0.1:8188`，也支持局域网 / 远程 / 仙宫云，访问令牌只存本机）→ 点「测试并读取模型」显示 ComfyUI 版本、显卡 / 显存与 checkpoint 列表 → 保存 / 选默认 checkpoint。模型会立刻出现在生图页模型下拉里（`comfyui:<checkpoint>`，显示为 `本地 · 模型名`，带「本地」标签），无需刷新页面。
- **文生图 / 图生图**：按生图页的提示词、尺寸、种子、步数、CFG、采样器 / 采样调度 / 负向词组 ComfyUI workflow（只用内置节点：`KSampler`、`CheckpointLoaderSimple`、`CLIPTextEncode`、`EmptyLatentImage`、`VAEDecode`、`SaveImage`）；带参考图时取第一张作为底图上传到 ComfyUI `/upload/image`，走 `LoadImage → ImageScale → VAEEncode → KSampler`（denoise 0.65）。
- **与现有流程共用**：批量、多模型 PK（可与云端模型同屏对比）、角色卡套用、历史回填、灯箱 / 下载、场景写回；生成结果保存到 `dataRoot/agent/images/comfy-*.png`，随媒体路由提供并进入产物库。本地生成走 `POST /agnes-studio/api/comfy/generate`，不经过 `/api/proxy`、不消耗任何厂商额度。
- **宿主模型列表**：`GET /agnes-studio/api/models` 在配置了 ComfyUI 后追加 `comfyui:<checkpoint>` 模型与 `comfyui: { configured, reachable, checkpoints }` 状态（checkpoint 列表 15 秒缓存，探测最多等 1.5 秒）；实例连不上时仍保留已配置的默认 checkpoint，便于恢复后直接用。
- **图生图参考图解析**：宿主接受 data URL、本插件媒体 URL / dataRoot 相对路径、外网 http(s)（≤ 25MB）；ComfyUI 执行失败会把节点名与异常信息转成可读错误（如显存不足）。
- 新截图：`33-local-comfy.png`、`34-comfy-settings.png`（真实浏览器 E2E 生成）。

### 验证

- `scripts/smoke-ui18.mjs`（静态断言全过）、`scripts/smoke-180-host.mjs`（起协议级假 ComfyUI + host-harness：模型列表 / 文生图 workflow 字段 / 图生图上传与节点 / 错误分支，全过）、`scripts/e2e-180.mjs`（真实浏览器 mock 后端：设置向导 / 本地模型生成 / 图生图 / 错误展示，全过 + 无 pageerror）。
- `npm run bundle`、`style-audit --check` 通过；已有冒烟与 e2e 复跑通过。

### 限制

- 需要用户自行安装并启动 ComfyUI、准备 checkpoint 模型；插件不内置推理运行时、不自动下载模型（本机无 GPU / 未装 ComfyUI 时无法验证真实出图，本轮用协议级假 ComfyUI 验证 HTTP 契约与 workflow 结构）。
- 只用 ComfyUI 内置节点：暂不支持 ControlNet / LoRA / 局部重绘 / 自定义节点；图生图只取第一张参考图，重绘幅度固定 0.65（界面暂不可调）。
- 批量 / PK 中每个本地模型各提交一次 ComfyUI 任务（串行）；工作流进度无分步上报，界面为不确定进度；客户端取消只停止等待，ComfyUI 侧可能继续跑完当前任务。
- 生成文件以 ComfyUI 返回的图片保存（PNG 内可能带 ComfyUI 自己的 workflow 元数据），不额外写插件的 `.agnes.png` 元数据侧车。
- 本地模型的耗时取决于你的显卡 / 模型：CPU 上 SD1.5 级每张约几十秒到一两分钟，SDXL / Flux 建议用独立显卡。

## v1.7.0 — 2026-12-30

主题：**角色卡 + 创作台导出 EPUB + GIF 增强 + DSH 0.4 侧栏插槽**。

### 新增

- **角色卡**：新增「角色卡」页（更多 → 角色卡），一张卡 = 名字 + 人物提示词 + 最多 6 张参考图 + 标签；上传的参考图自动压到长边 768px JPEG。生图 / 生视频页的「角色卡」下拉选一张即套用：提示词追加进输入框（已在的不重复）、参考图并入参考图列表（去重），不自动提交生成。数据存 `dataRoot/characters.json`；提示词 ≤ 4000 字，参考图只收上传图或素材库图。宿主接口：`GET/POST /agnes-studio/api/characters`、`DELETE /agnes-studio/api/characters/<id>`。
- **创作台导出 EPUB**：长篇按 `正文/第NNN章.md` 自然排序成章，短篇按 `## 小节` 切章；作者从总纲 / 设定的「作者：」行找，封面取项目根目录的 `封面.png|jpg` / `cover.png|jpg`；纯本地打包 EPUB 3（mimetype 首个且不压缩、OPF、nav、NCX 兼容、章节 XHTML、样式），写到 `项目/导出/<书名>.epub` 并下载。宿主接口：`GET /agnes-studio/api/ohstory/export-epub?root=&dir=`；非法目录 / 无正文 / 越界返回可读错误。
- **素材库 GIF 增强**：工具条新增「最长边」（240–960px）与「帧率」（1–12 fps）两个下拉；视频弹层可直接「截 GIF」（起始秒 + 时长 ≤ 30 秒）。宿主 `POST /agnes-studio/api/media/gif` 现在也接受 `video`（+ `start`/`duration`）：ffmpeg `-ss/-t` + `fps` 降帧 + 两遍调色板输出循环 GIF 到 `agent/images/`。
- **DSH 0.4 官方侧栏插槽**：接入 `sidebar.session.action`（新建会话行右侧快捷打开按钮）、`sidebar.workspaces.header.action`（会话区标题栏快捷入口）、`sidebar.panellist.trailing`（停靠模式面板行尾队列任务数）；另在侧栏入口按钮上显示队列计数徽标（运行中 + 排队中）。`sidebar.toggle.badge` 被官方 settings-general 占用（single 槽同优先级会冲突），不占用。
- 新截图：`29-epub.png`、`30-characters.png`、`31-video-gif.png`、`32-sidebar-quick.png`（真实浏览器 E2E 生成）。

### 改进

- 创作台的操作提示 / 错误提示从页底移到页顶，导出 / 刷新 / 新建后立刻可见。

### 验证

- `scripts/smoke-ui17.mjs`（静态断言全过）、`scripts/smoke-170-host.mjs`（起 host-harness：真实 EPUB 打包 + python zipfile/XML 解包校验、真实 ffmpeg 视频截 GIF + ffprobe、角色卡 CRUD 与校验，全过）、`scripts/e2e-170.mjs`（真实浏览器 mock 后端：侧栏插槽 / 角色卡新建套用删除 / EPUB 按钮 / 图片与视频 GIF，全过 + 无 pageerror）。
- `npm run bundle`、`style-audit --check`（层 12、跨层重复 87=预算、shadowed 0）通过；已有冒烟与 e2e 在 DSH 0.4.0-rc.2 上复跑通过。

### 限制

- 角色卡只支持本地上传参考图（暂不支持从素材库挑图 / 外链）；套用是追加提示词 + 合并参考图，不做人脸锁定或一致性校验。
- EPUB 只支持长篇（`正文/` 章文件）与短篇（`正文.md` 按 `##` 切章）；Markdown 转换不含表格 / 脚注，除封面外不内嵌插图；作者只认文件里的「作者：」行。
- 视频截 GIF 最长 30 秒、最高 24 fps（工具条提供 1–12 fps），GIF 无音轨；最长边按工具条 240–960px。
- 侧栏插槽需要 DSH 0.4+；旧宿主下 `slots.inject` 静默等待，不上报错。

## v1.6.0 — 2026-12-30

主题：**GitHub / 社区新功能落地 —— 多模型同屏 PK + 视频链接解析 + 素材库合成 GIF**（基于 DSH 0.4.0-rc.2）。

### 新增

- **多模型同屏 PK（生图）**：生图页参数栏新增「多模型同屏 PK（最多 4 个）」——勾选 2–4 个已配置图片模型后点生成，每个模型按同一提示词、尺寸、参考图与**同一个种子**各出 1 张（队列串行调用，不并发撞限流）；结果按模型名标在小样条上并排对比，点小样切换大图；单个模型失败不拖累其余（全部失败才报错），完成后提示成功/失败清单；历史记录共用同一 batchId、各自带模型。
  - 顺手修复：批量出图时 `batchId` 原在循环内每次新生成随机串，新出的批次历史无法归组；现改为整批共用同一个 batchId。
- **视频解析 / VPT 支持在线视频链接**：两个页面的输入框都接受 `http(s)` 链接（B 站 / YouTube 等 yt-dlp 可识别站点）；点开始后先用本机 `yt-dlp` 下载到 `dataRoot/videoparse/downloads/`（单文件上限 800M、10 分钟超时、`AGNES_YTDLP` 可指定路径），回填本机路径再走原有解析 / 抽帧；没装 yt-dlp 给出明确提示，非法链接 / 缺参返回 400。
- **素材库多选图片合成 GIF**：产物库工具栏新增「合成 GIF（N）」——勾选 ≥2 张图片（按列表顺序、最多 24 张、不含 GIF），本机 ffmpeg 合成 480×480 居中补边、两遍调色板、默认 2 帧/秒的循环 GIF，输出到 `agent/images/gif-*.gif` 并自动刷新素材库；路径逐段过 `containedPath`，非图片 / 越界 / 过少数量返回可读错误。
- 新截图：`26-pk.png`、`27-video-url.png`、`28-library-gif.png`（真实浏览器 E2E 生成）。

### 修复

- **刷新时的视频任务轮询竞态**：刷新页面会取消正在进行的 `/agnesapi?` 轮询请求（`Failed to fetch`），原先直接判任务失败，刷新后显示「失败」而非「已中断」。现在轮询失败连续 3 次才失败（期间提示「视频状态查询失败，重试中（n/3）...」），页面卸载时任务保持 running，刷新后正确显示「已中断」并可「继续查询」。

### 验证

- `scripts/smoke-ui16.mjs`（26 项静态断言）、`scripts/smoke-160-host.mjs`（起 host-harness 用真实 ffmpeg / yt-dlp：GIF 13 项 + 视频链接 13 项，全过）、`scripts/e2e-160.mjs`（真实浏览器 mock 厂商：PK 7 项、视频链接 4 项、素材库 GIF 5 项 + 无 pageerror，全过）。
- `npm run bundle`、`style-audit --check`（层 12、跨层重复 87=预算、shadowed 0）通过；已有 e2e-150 / e2e-native-audio / e2e-tasks14 在 DSH 0.4.0-rc.2 上复跑通过。
- 限制：PK 走队列串行（不用并发，避免厂商限流；模型对比耗时等于各模型之和）；yt-dlp 需本机安装（未内置）；GIF 仅合成静态图（不支持给已有 GIF 做帧编辑或从视频截 GIF）。

## v1.5.1 — 2026-12-30

兼容性版本：声明支持 DSH `0.4.0-rc.2`。

- `engines.dsh`、`peerDependencies`（`dsh-host-webserver`）与 `dshWorkshop.compatibility.dshVersions` 统一为 `0.4.0-rc.2`
- CI 的 DSH 兼容矩阵改为 `0.4.0-rc.2`
- 本机运行环境 0.4.0-rc.2 构建 + 冒烟通过

## v1.5.0 — 2026-12-21

主题：**社区调研第二轮 —— 全屏图片查看器 + 手机 / 窄屏适配**。

### 新增

- **全屏图片查看器（`ImageLightbox`）**：生图页点大图、双击历史缩略图、或点历史动作条「放大」打开；滚轮以指针为锚点缩放（1×–8×）、双指捏合、放大后拖动平移、双击在适应与 2.5× 之间切换、`←/→` 切换图片、`+/-` 缩放、`0` 复位、`Esc` 关闭。工具栏含 − / 百分比 / ＋ / 适应 / 关闭；多图时显示「第 i / N 张」与上一张 / 下一张。
  - 键盘监听挂在 document 捕获阶段并拦下冒泡：按 `Esc` 只关查看器，不会连带把面板一起关掉。
  - 不用 `role="dialog"`（宿主主题插件会给它套半透明底/圆角），用 `role="region"` + 自身不透明底。
  - 产物库图片类条目改用同一查看器，可左右切换当前可见的图片；「插入参考图 / 复制 rel / 关闭」动作保留；视频与其它文件仍是原弹窗。
- **手机 / 窄屏适配（≤720px）**：面板铺满视口（贴边无圆角，支持 `100dvh` 并带 `100vh` 回退）；生图 / 生视频 / 短剧的展示区与参数区改为上下单列、参数栏满宽、整页纵向滚动；标题栏精简为 图标 + 标题 + 版本 + 关闭（隐藏 浮层/停靠、尺寸、模块、免费徽标与更新芯片）；dock 导航与尾部主操作换行收口；标题栏 / 灯箱按钮触摸区 40px。
  - 手机端去掉 `.agnes-main` 的 `perspective`（否则全屏灯箱会被裁在主区内），并把 `.agnes-shell` 提到状态栏之上。

### 验证

- `scripts/smoke-ui15.mjs` 27 项静态冒烟；`scripts/e2e-150.mjs` 真实 Chromium 端到端（桌面 12 项 + 手机 8 项，全部通过）；`npm run bundle` 与样式审计 `--check` 通过。
- 新增截图：`22-lightbox.png`、`23-mobile-image.png`、`24-mobile-lightbox.png`、`25-mobile-settings.png`（真机 headless Chromium 运行生成）。
- 限制：手机端仅用 390×844 移动视口仿真（isMobile + hasTouch）验证，未在真实手机 / dsh-mobile 容器内操作；真机双指捏合只覆盖了指针事件逻辑。

## v1.4.2 — 2026-12-18

### 文档 / 截图

- README 的 20 张界面截图按 1.4.1/1.4.2 实机重拍（标题栏版本、状态栏布局为最新界面）。
- 新增 `screenshots/21-onboarding.png`：状态栏「三步上手 2/3」胶囊 + 点开的清单浮层（1.4.1 界面修复后的样子）。
- 无代码/功能变化（相对 1.4.1）。

## v1.4.1 — 2026-12-18

### 界面修复

- **首启「三步上手」不再盖住面板**：1.4.0 把它做成 fixed 浮卡、半透明底，会压在参数区、
  「更多」浮层和底部导航上，底下的控件文字透出来显得乱；改成状态栏里的小胶囊
  「三步上手 2/3」，点开才是清单浮层（实底、点外面或 Esc 收起），不占内容区高度，
  也不会再把固定高度的短剧/工具页挤到裁切。
- **浅色主题补 `--ag-text-1` 变量**：命令面板、配方库、CSV 批量、首启清单等新浮层读这个
  变量；此前浅色主题下缺定义会回落到深色主题的浅色字，在浅底上几乎看不见。现在深浅
  两套主题都定义该变量，浅色下文字恢复深色。

## v1.4.0 — 2026-12-18

主题：**第三轮调研 43 条全量交付**（A 痛点根治 / B DSH 官方能力 / C 声音与表演 / D 工作流与资产复用 / E 市场新面孔）。

### A 组 · 痛点根治

- **数据根迁出 `/tmp`**：`dataRoot()` 解析顺序 `DSH_AGNES_STUDIO_DATA` → `$DSH_PROFILE_DIR/agnes-studio`
  → `$DSH_HOME/agnes-studio` → `~/.dsh-agnes-studio` → 最后才回落系统临时目录。首次启动时把旧
  `/tmp/dsh-agnes-studio` 递归复制到新根（幂等、保留旧目录作回滚）；设置页显示当前数据目录与占用。
- **面板入口/停靠状态机收敛**：`panel-state.ts` 成为唯一状态源（可见性 / 显示方式 / main 选中态 /
  停靠页挂载 → 派生 `shell`）；保留 1.2.2 三处兜底；新增真实 Chromium E2E
  （`scripts/e2e-shell14.mjs`）覆盖「连点入口 / 切其他 main 面板 / 停靠→关闭→重开 / 刷新落停靠态」。
- **底部导航重排**：常驻 7 个高频入口（生图 / 生视频 / 短剧 / 口播 / 画布 / 产物库 / 设置）+「更多」
  浮层（其余 10 个）；英文短标签不再截断；补 `设置 → Settings`；窄屏可横向滚动。
- **首用 Key 引导统一**：引导卡改为「打开面板设置 → 厂商密钥」，文案说明任一厂商 Key 即可 / Ollama
  免 Key / 口播另需 `MIMO_API_KEY`；路径动态取当前数据目录，不再写死 `/dsh/.env`。
- **更新提示**：`applyUpdate` 按 `restartRequired` 区分「已更新，需完全重启 DSH 后生效」/「刷新页面后
  生效」；徽标与面板顶条共用 `update-store`，侧栏入口显示更新圆点；支持「稍后」。
- **兼容矩阵**：新增 `.github/workflows/test.yml` —— Windows + Ubuntu 冒烟矩阵，以及 DSH
  `0.3.0-rc.2 / rc.3 / rc.4` 宿主侧检查（本机三版本真实 WebServer 挂载实测通过）。
- **发布信息同步**：README / DETAIL 更新到 17 入口、1.4 功能、数据目录与卸载说明；向
  awesome-dsh-plugin 提交 PR #24156 复核过期的「HTTP 路由无访问检查」描述。
- **旧遗留修复**：5 处面板轮询卸载清理（bgvideo / novel-split / mv / toolbox / videoparse）；
  `tp-` 前缀 MiMo Token-Plan Key 配音 401（按 key 切 token-plan 集群直连）；短剧 BGM 循环；
  逐镜 `dialogue_speaker` 编辑；口播目录媒体路由放行 `crops/` 子目录（一版多裁不再 400）。
- **视频任务刷新后可续查**：`JobRecord` 增加 `remoteId/providerModel`，`pollVideoStatus(videoId, model?)`
  支持模型参数；`queue.resumeRemote(id)` 只续查不重新提交；队列抽屉加「继续查询」按钮。
- **长任务完成提醒**：seat 层订阅队列；`running/queued → done/failed` 且面板不可见或页面隐藏时，
  优先浏览器 `Notification`，回退标题角标 + 提示音；设置页可开关与请求权限。

### B 组 · DSH 官方能力接入

- **图片工具卡**：注册 `tool.call.toolview`（key `agnes_generate_image`）——会话里显示生成图、参数摘要、
  「在影视工具中打开」「下载」；失败/无图块回退参数摘要。
- **会话面板活动**：注册 `sessionPanelActivities` —— 面板关闭后队列仍显示在会话面板/会话岛，可停止、
  可回到面板。
- **聊天图片右键菜单**：图生图 / 作为视频首帧（blob 转 dataURL 后带种子进面板）。
- **`/studio` 斜杠命令**：输入框 `/studio` 弹 17 页选择。
- **全局快捷键**：`ctx.shortcuts` 注册 `studio.toggle`（6 profile 默认键位，冲突自动跳过）。
- **无会话发送**：`uiWorkspace.startSession` 新建会话并把提示词放进草稿。
- **present 交付**：系统提示词引导模型在成片/封面/投稿包完成后用 `present` 交付 1–4 个文件。
- **可拖拽图片**：`AgnesImage` 使用官方 `DraggableImage` + `fileDrag`，失败回退普通 `<img>`。
- **右侧栏查看**：注册 `agnes-media` 右侧栏 tab，`openMediaInSidebar` 失败回退面板内查看器。
- **主题跟随**：订阅 `ctx.theme` 的 `colorScheme`，`data-ag-theme` 跟随 light/dark；补齐浅色令牌。

### C 组 · 声音与表演

- **混音总线**：BGM `-stream_loop -1` 循环、淡入淡出、人声侧链避让（sidechain apad 到全片）、
  `alimiter`、可选两遍 `loudnorm`；短剧/口播/MV 接入；短剧新增 BGM 上传与曲库选择。
- **TTS provider**：统一 `tts-engine`（MiMo / MiniMax Speech 2.8 / Edge Read Aloud），
  `voice_map` 支持 `provider:voiceId`；`tp-` MiMo 直连修复。
- **角色声线档案**：`voice-library.json` + 声线 CRUD + 试听（`/audio/preview`）+ MiniMax 音色设计/复刻；
  短剧 `voice_profiles`（角色级）与镜头覆盖；口播同享。
- **配音先行 + 对白节奏**：`/drama/:id/voice-first` 按镜头合成并返回时长 vs 画面时长建议（带缓存）；
  `pause_ms` / `reaction_tail` / `speech_rate` 可配。
- **逐词字幕**：TTS 词级时间戳写入镜头；字幕样式 `default/vertical/cinema/bilingual/karaoke`（ASS
  `\kf`）；上传音频对齐优先 MiniMax ASR，回退旧算法并标注来源。
- **音效层**：内置 whoosh/riser/impact/heartbeat/ambience（ffmpeg 程序合成），镜头 `sfx` 与
  `audio_fx`（telephone/auditorium/echo/robot）混入总线。
- **对口型**：口播可选 `lipsync`（Wan2.2-S2V / Sync.so 适配器）；缺 Key/公网 URL 明确失败不静默降级。
- **多语言配音 + 双语字幕**：`/drama/:id/translate` 逐镜翻译写 `translations[lang]`；配音带 `language`。
- **BGM 曲库 + Mureka**：`/music/library|upload|generate|status`。
- **音频清洗**：`/audio/clean` 三档（降噪/去齿音/响度/采样率），明确不支持去混响与人声分离。

### D 组 · 工作流与资产复用

- **参数随文件走**：产物写 `<name>.agnes.json` 侧车（recipe/sha256/projectId/user 元数据）；PNG 写入
  `AgnesStudio` iTXt；`/asset/inspect` 可读自有、A1111、ComfyUI 元数据（只展示解析）。
- **配方包 + 玩法库**：`recipes.json` + `/recipe/list|save|delete|export|import`（版本校验、去重、
  敏感字段剔除、missingModels）；客户端配方库弹窗。
- **命令面板 + 搜索 + 首启清单**：⌘K 命令面板（17 页 + 搜索 + 最近）；宿主 `/search` 聚合
  history/media/drama/recipe；首启三步清单（Key / 首次生成 / 项目）。
- **批量变量 + CSV**：`{{变量}}` 面板 + CSV 一行一任务（保留列 `_model/_size/_ratio/_seed/_seconds/_mode/_file`），
  预览确认后入现有队列，上限 200 行。
- **统一 Project 层**：`projects.json` + `/project/*`；projectId 写入历史、侧车、媒体索引过滤。
- **审阅批注 + 版本对比**：`VideoVersion.comments`；`/drama/:id/comment`（add/resolve/update/delete）
  与 `/comments/export` CSV；客户端版本并排对比与差异字段。
- **产物库资产化**：标签/备注/来源编辑、按 tag/project 过滤、存储统计、`/storage/cleanup` 移入 `.trash/`。
- **剧本/分镜交换**：`/exchange/export`（CSV / CMX3600 EDL / 基础 FCPXML）；`/exchange/import`
  （Fountain / FDX 解析为分场）。

### E 组 · 市场新面孔

- **视频模型能力表 + 原生音频**：`model-capabilities.ts` 校验秒数/分辨率/模式/参考图数；原生音频开关；
  短剧 `keep_native_audio`（replace/mix）保留镜头原声。
- **短剧 Agent 工具组**：`agnes_drama_list/get/update_shot/generate/review/compose`；付费生成必须
  `ctx.approval.request` 批准（fail-closed）。
- **剪映草稿（beta）+ 剪辑素材包**：`/jianying/export` 自写 ZIP（draft_content.json、draft_meta_info.json、
  素材/字幕/分镜表）；标注需剪映 11.9.1+ 实测。
- **成片质检 3.0**：`/recon/check` 逐镜抽 3 帧交视觉模型 + 配音回听转写比对；只作建议，不改预检/任务状态。
- **视频解析复刻**：`/remake/create` 把镜头清单写成短剧任务（`paused_video`，不自动生成）；
  视频解析页支持勾选/微调/合并镜头、导出 JSON/CSV、一键建复刻项目。

### 验证

- `npm test`：新增 smoke（storage / audio / market / resume / dsh14 / ui14 / p7 / p8 / project）与
  E2E（e2e-native-audio / e2e-tasks14）全部通过；既有 smoke 同步更新（toolview 断言、restart-required 文案、
  dataRoot 测试隔离）。
- **真实浏览器路径**：任务提醒（关闭面板完成 Notification / 拒绝时标题角标）与视频任务刷新后「继续查询」
  （不重新提交）在真实 Chromium 里点通（外部厂商网络 mock）。
- **原生音频**：Seedance 火山方舟分支（`/contents/generations/tasks`、`generate_audio` true/false、轮询）
  在真实浏览器里验证请求体与端点；字段名按官方文档（Seedance `generate_audio`、可灵 `sound`）。
- **剪映草稿 / 交换格式**：草稿结构按 pyJianYingDraft 模板与真实草稿样例对齐并由 pyJianYingDraft 0.3.1
  实际加载；EDL / FCPXML / 素材包 EDL 由 OpenTimelineIO 0.18.1 适配器回读验证（修掉 EDL 头部 NOTE、
  FCPXML asset 缺 `src`、素材包 EDL reel 复用三处问题）。
- **Project 层**：短剧 task.json（start/import/remake + `/drama/:id/project`）、产物索引、队列、历史、画布
  全部接入 projectId。
- 真实 ffmpeg：混音总线循环/淡入淡出/侧链/两遍响度、SFX 生成、音频清洗、MV muxMusic、质检抽帧。
- 真实 Chromium E2E（`scripts/e2e-shell14.mjs`）：入口连点、切其他 main 面板、停靠→关闭→重开、
  刷新落停靠态，10/10 通过且无 pageerror。
- DSH 0.3.0-rc.2 / rc.3 / rc.4 宿主侧挂载实测通过（CI 同样覆盖）。
- 未真机验证项见 `docs/开发周期-1.4.0-20261218.md` 第 6 节（MiniMax/Edge/Mureka/对口型真实调用、
  剪映草稿导入、FCPXML/EDL 在 NLE 回环、FCPXML 未实机等）。

## v1.3.1 — 2026-12-17

### 界面

- **底部导航字号 9px → 12px**（用户反馈「字体太小」）：`.agnes-rail-item` / `.agnes-rail-label`
  字号提到 12px，项宽 54→55px、图标与文字间距 2→3px、行高 1.05→1.15；17 个导航项在 1280 宽
  面板里仍一行放得下（不溢出、不换行、不省略）。
- **设置页新增「版本历史」**：按发布时间倒序列出 v1.0.0 → v1.3.1 共 17 个版本，每版 1–7 条
  用户视角更新要点；默认显示最近 3 个版本，「展开全部 N 个版本」看全部；当前版本标「（当前）」。
  数据内置在 `src/client/release-history.ts`（离线可用、CHANGELOG 不进包也能看）；界面标签走
  i18n 词典，要点正文属内容数据不翻译。新增版本时在数组最前面加一条。

### 验证

- `npm test` 全绿（10 个 smoke + style-audit --check）；`npx tsdown && node build.mjs` 成功。
- 真机（1280×735 带登录态 headless Chromium）：导航项 computed `font-size: 12px`；17 项一行
  放得下（rail 不横向溢出）；设置页「版本历史」显示 v1.3.1（当前）+ 最近 3 个版本，点击
  「展开全部 17 个版本」→ 17 个版本全部显示，再点收起；中英文界面标签正确；无 pageerror。

## v1.3.0 — 2026-12-17

主题：**第二轮调研 C/D 组 13 条全量交付**（1.2.2 周期文档的未完成项）+ 1.2.2 遗留收尾。

### 一、DSH 官方能力（方向一，5 条）

- **生成结果以图片卡进对话**：`agnes_generate_image` 落盘后，若当前模型路由声明 image
  输入且 `attachments` 服务可用，就把图保存为持久附件并在工具结果里附一个官方
  `{ type:'image', attachment }` 块（摘要文本与旧行为逐字不变）。服务缺失、路由不支持、
  附件超限等一律静默回落纯文本 —— 不影响生成成功。
- **下载 / 复制走官方 fileActions**：新增 `src/client/file-actions.ts`，下载走
  `ctx.fileActions.save(source,'download')`（保留 `<a download>` 兜底），图片复制走
  `copyImage`（兜底仍复制链接文本）；文本复制统一收拢到 `copyTextToClipboard`。
  涉及图生/视频工作区、产物库、封面、口播、多能宝箱、视频解析、主面板、短剧渲染器。
- **更新检查接宿主 pluginManager**：优先 `listBundles()`（`update==='registry'`）→
  `listVersions()`，服务不可用/非 registry 安装时保留 npm dist-tag 兜底；徽标详情里
  新增「一键更新」按钮（`POST /agnes-studio/api/update-apply` → `updateBundle()`，
  单飞、版本由宿主重新校验、无新版本不调用、失败可读）。
- **界面语言跟随 DSH**：新增 `src/client/i18n.ts`（`installI18n` 订阅 `ctx.locale`、
  `t()` 用中文原文作 key、`useI18n()` 触发重渲染）+ 三分片英文字典
  （`i18n-en-a/b/c.ts`，共 1463 个 key，跨分片冲突已统一）。无 locale 服务时保持中文。
  覆盖 16 个页面的界面文案；持久化默认值、协议字段、给模型的提示词按设计不翻译。
- **视频理解切点密度自适应宫格**：`video-analyzer.ts` 新增 `chooseGridPlan()` ——
  按平均镜头时长分档（≤4 镜或 ≥8s/镜 走逐镜；4–8s→3×2；2–4s→4×2；<2s→4×3），
  用 ffmpeg 把多帧拼成宫格图 + 带时间码的格子清单，一次调用覆盖多镜。实测 6 镜/9.12s
  视频：**旧 18 图/7 调用 → 新 2 图/2 调用**；24 镜/30s：**60 图/25 调用 → 5 图/5 调用**。
  任一宫格拼接失败自动退回逐帧路径并记 warning。

### 二、画布与样式（方向二，2 条）

- **画布导出 / 导入信封**：`serializeCanvas()` 产出 `{ type:'dsh-agnes-studio/canvas',
  version:1, source:{app,version,exportedAt}, doc }`；`parseCanvasEnvelope()` 区分
  非 JSON / 类型不对 / 版本过新（可读提示「画布文件版本较新（vN），当前插件只支持 v1」）/
  文档不合法，并兼容旧裸 `CanvasDoc`。画布工具栏加「导出」「导入」，导入进撤销栈。
- **样式层 36 → 12 收敛 + 层叠审计**：原 36 个样式层文件按原层叠顺序合并为 12 层
  （消除两份「31」层号）；新增 `scripts/style-audit.mjs` + `scripts/style-baseline.css`：
  合并阶段规范化 CSS 与基线逐字节一致；按「同选择器 + 同上下文 + 同属性」删除 270 条
  被后写覆盖的 shadowed 声明（每条标 `[去重]` 注释）与 46 条空规则；`--verify` 校验
  1517 个 (选择器, 上下文) 的最终有效声明集合与基线完全一致。门禁 `--check` 固定预算
  （跨层重复 87 条只降不升）。令牌清单与主题关系注释写入 `01-tokens.ts` / `styles.ts`。

### 三、质量与下游（方向三，6 条）

- **自动挑图（无参考质量分）**：新 `src/quality-engine.ts`。用 ffmpeg 两趟取
  blurdetect / blockdetect / signalstats / entropy 指标，合成 0–100 分：
  锐度 50% + 曝光 20% + 色彩纹理 10% + 洁净度 20%；纯色/均匀图判 `invalid`。
  `pickBest()` 稳定排序，`scoreImages()` 并发 4。实测：清晰 84.9 / 轻糊 74.4 / 重糊 48.7。
- **美学分 + 人脸一致性（vision API）**：`scoreAesthetics()` 走注入的视觉模型调用器，
  严格 JSON 解析、容错 ```json 包裹、本地路径自动读/大图缩到 768px；
  `aggregateFaces()` 木桶原则（任一不一致→no）。解析失败返回可读 `ok:false`。
- **一版多裁**：新 `src/crop-engine.ts`，8 个平台保守档（抖音/快手/视频号 1080×1920、
  小红书 1080×1440、B站 1920×1080、YouTube 1920×1080、YouTube Shorts、方图），
  `planCrops()` 纯函数 + `renderCrops()` 真 ffmpeg 渲染（cover 裁剪 / 不足黑边 pad，
  2 并发、音频 copy→AAC 回退、逐项错误可读）。
- **插帧 60fps**：`ffmpeg.ts` 新增 `interpolateFps()`（`minterpolate`，mci/blend，
  libx264 crf18，回读输出帧率）；缺滤镜/非法帧率可读报错。
- **超分（可选组件）**：`probeSuperResolution()` 探测 `realesrgan-ncnn-vulkan` 与
  GPU/Vulkan；`superResolve()` 仅单张图片，不可用时返回 `unavailable:true` + 可读
  reason（不下载、不伪造成视频超分）。
- **多平台投稿包**：`drama-engine.ts` 投稿包在原有封面 ×2 + `publish-copy.txt`
  基础上新增 8 平台文案（抖音/快手/视频号/小红书/B站/西瓜/YouTube/YouTube Shorts），
  落盘 `publish-copy.txt`（追加【分平台文案】）与 `publish-copy.json`；平台标题上限
  按保守档截断并写 notes；模型不可用纯模板降级不阻塞；`platforms` 可由请求限定。

### 四、宿主路由与客户端 UI

- 新增路由：`POST /quality/score`、`POST /quality/vision`、`POST /crop`、
  `POST /post/interpolate`、`GET /post/superres-probe`、`POST /post/superresolve`；
  ref 只接受媒体 URL 或 dataRoot 内相对路径（防穿越），不抛栈。
- 产物库：「质量评分 / 挑最佳」+ 每图「美学分」「设为参考」；短剧成片区：
  「一版多裁（8 平台）」「插帧 60fps」「超分 ×2（可选）」；投稿包：8 平台多选 +
  分平台文案回执与 `publish-copy.json` 下载。

### 验证

- 构建与冒烟：`npx tsdown && node build.mjs`，`smoke-host` / `smoke-client` /
  `smoke-grid` / `smoke-agent-image` / `smoke-update` / `smoke-file-actions` /
  `smoke-canvas-envelope` / `smoke-quality` / `smoke-post` / `smoke-ui13` 全绿；
  `style-audit --check` 通过（12 层、shadowed 0、重复选择器 87 预算）。
- 真机路由（host-harness 真实 HTTP）：`quality/score` 真实图片打分成功；`crop` 4s 成片
  裁出抖音 1080×1920 与 B站 1920×1080；`post/interpolate` 输出 60fps；`superres-probe`
  本机返回 `available:false` + 可读原因；产物 URL 可经媒体路由 206 读取。
- 官方审批（1.2.2 A2 真实触发）：会话内真实调用 `agnes_generate_video` → 审批服务
  拒绝 → 模型收到可读错误「用户拒绝了本次付费视频提交，任务未提交、未产生费用」，
  未提交任务、未扣费（本会话审批通道为禁用/自动拒绝，审批卡 UI 未在此会话出现）。
- 重启后真机（2026-12-17 16:06）：`update-check` current=1.3.0；真机浏览器（headless Chromium）
  中/英文界面、产物库「质量评分 / 挑最佳」点击出分（16 项）、短剧「成片增强 / 一版多裁 /
  插帧 60fps / 超分 ×2」、画布「导出 / 导入」全部通过、无 pageerror；会话内真实调用
  `agnes_generate_image` 返回 image 附件并在会话里渲染图片卡。
- 类型检查：历史告警分类不变（TS5097/TS2591/TS2347/TS7006/TS2503 等），无新增非历史类错误。

## v1.2.2 — 2026-12-16

### 修复 · 点了浮层「回不去」（三处自愈，同一条症状的三个入口）

真机反馈：点了影视工具的浮层入口后面板出不来，刷新才能恢复。排查后是**三个互不相同
但症状一致**的前置状态 —— 每一个都会让「打开」这个动作在半路被吃掉：

1. **入口打开时被自己的互斥规则拍掉**（主因）
   座位里的官方互斥 effect 只看 `activePanelId ≠ 本面板` 就 `hidePanel()`，而命令式入口
   只翻 `visible`、**不改 `activePanelId`**。于是从骰子大作战这类 main 面板切回来点入口时，
   选区还停在对方身上 —— 浮层刚渲染出来就被收起，表现就是「点了没反应」。
   改法两条：① 入口点击时先 `selectPanelSafely(null)` 让出选区（只在要**打开**时让，
   关闭路径不去动别人的选区）；② 互斥改为只认选中态**发生变化**，`prev === activePanelId`
   时不动手 —— 真正该收起的时刻是用户在浮层开着时又去选了别的面板，那一下照旧收。

2. **停靠态卡死：容器被永久 `display:none`**
   关停靠页（Esc / ✕）只让出了选区，`agnes-panel-mount` 仍停在 `dock`；这时再从入口
   打开面板，座位的几何 effect 判定「停靠页没落地」→ `display:none`，而命令式入口又被
   `placeEntry` 的停靠闸门撤着 —— 两个入口同时失效。
   改法：给切壳的过渡帧留 400ms，仍没落地就自动 `setMountMode('overlay')`
   （`leaveDockMode` 会顺带 `showPanel` + 放回命令式入口）。入口点击处另有一条同判据的
   快速通道，不必等那 400ms。

3. **两条自愈互为兜底**：入口那条负责「立刻恢复」，座位那条负责「没人点入口也别卡着」。

### 验证
- `npm run typecheck`：537 条历史告警，与 v1.2.1 基线**逐条相同**（0 新增）
- `npm run build`：host + client 冒烟 **All checks passed**
- 新增 3 条断言，锁住上面三处：`entry click yields a foreign main-panel selection first`、
  `mutual exclusion reacts to a change, not to a stale selection`、
  `a dead dock page falls back to the overlay instead of hiding`
  （断言只能盯代码特征 —— 打包会把 `PANEL_KEY` 内联成 `"agnes-studio"`、并剥掉注释）

## v1.2.1 — 2026-12-15

### 适配 DSH 0.3.0-rc.2
- **`engines.dsh` 由 `>=0.2.0-rc.1 <0.3.0-0` 放宽为 `^0.3.0-rc.2`** ——
  原声明会**直接拒绝** 0.3.0-rc.2，表现为「装了但提示不支持最新版 dsh」、插件行被跳过
- 移除已下架的 `@deepseek-ai/dsh-client-runtime`（peer / devDependencies 清理）
- 客户端 `apply` 的 `ClientContext` 类型改用 `@deepseek-ai/cordis` 的 `Context`
- `dsh-host-webserver` / `dsh-skill` 对齐 `^0.3.0-rc.2`
- README badge、兼容性表与 `dshWorkshop.compatibility.dshVersions` 同步

### 修复 · 产物库里 26% 的产物不可见（真机验证发现）
产物库的渲染分支只给 `video` 占位图标，**`other` 类与 image 一样走了 `<img>`** ——
而 `other` 是 `task.json` / `final.srt` / `final.ass` / `publish-copy.txt` 这类文本与字幕文件，
`<img>` 加载它们**必然失败**，于是被 `markBroken` 藏掉。

实测：61 项产物里 **16 个 `other` 全部不可见**，页面还显示「16 张加载失败已隐藏」——
计数是真的，但那 16 项本不该走图片通道。

修法：三类各走各的占位 —— `video` → 🎬、`other` → 📄、只有 `image` 才用 `<img>`（保留
`onError` 藏破图）。修后 **16 + 36 + 9 = 61 全部可见，隐藏计数归 0**。
新增断言：产物库只有 image 走 img 通道。

## v1.2.0 — 2026-12-15

主题：**第二轮调研 B 组**。与 `v1.1.9`（A 组，见下节）**合并发布** ——
两组文件集完全不重叠、各自有独立冒烟断言，攒一次重启同时验证。

### 产物总览页（新页签「产物库」）
第二轮调研发现：宿主 `mediaRoots()` 扫 12 个目录的代码**早就写好了**
（那是 `agnes_list_media` 的实现），但**面板里没有任何页面消费它** ——
生成的图、短剧成片、口播视频、封面全都散落在磁盘上，没有一个入口能看到。

- 新增 `GET /agnes-studio/api/media/index`：复用同一套扫描，返回
  `{rel, url, kind, source, bytes, mtime}`；`?source=` 只扫对应根目录、
  `?q=` 按文件名过滤、默认 500 条封顶 1000
- **`url` 由宿主派生**（`mediaUrlOf()`），客户端只存只展示 ——
  1.1.9 的教训：`rel` 已含 `agent/` 前缀，自己拼会 404
- 新页签：网格 + 来源下拉（**由返回数据动态生成**，宿主改目录名客户端不用发版）
  + 关键词防抖 400ms + 请求序号丢弃过期响应 + 三态（加载/空/失败）
  + 图片加载失败**藏掉该项**而不是一屏破图
- 404（旧宿主）给独立降级文案「升级/重启 DSH 后可用」，不误报「没产物」

### 历史批次归组
1.1.9 已经把 `batchId` 存进历史但没展示，本轮补上：同批 N 张折叠成组头 + `×N` 角标，
展开看组内成员；组级动作「整组作参考图（+N）」「整组收藏」。
**只有带 `batchId` 的才归组** —— 单张生成与存量条目保持平铺，不会出现「第 1/1 张」这种废话。
组耗时用 `medianDuration × Σruns` 估算，**没有单价就绝不显示钱**。

### 画布：防成环 + 撤销/重做
- **连线环路校验**：原先只挡自连与重复边，`A→B→A` 成环不挡。现在连 `from→to` 前
  DFS 判 `to` 是否已能走到 `from`（画布几十个节点，不上 Tarjan）。6 条用例实测全 PASS。
- **撤销/重做**：`past/future` 快照栈各限 30 步，`Ctrl+Z` / `Ctrl+Shift+Z`（兼 `Ctrl+Y`）。
  三个关键决策：
  1. **所有写走唯一的 `commit()`** —— 散着压栈只要漏一处，撤销就会「跳过」某个操作，
     比没有撤销更难解释（原先 11 处直接 `setDoc` 全部收口）
  2. **同 key 700ms 合并** —— 打字/拖节点是连续写，逐步压栈会把 30 步在一次拖拽里烧光
  3. **生成结果不进撤销栈** —— 撤销一张已生成的图既不退钱、也不该把产物抹掉
- 快照存**字符串**而非对象（`JSON.parse` 出来天然无引用共享）；撤销栈**不进 localStorage**
  （30 份整文档会撑爆配额并污染自动保存）

### 成片出厂预检 2.0 + 一键归一化
- 14 项规格检测：分辨率、帧率、像素格式、色彩空间/基线/传递/范围、视频与音频码率、
  编码、响度（`loudnorm` JSON）、真峰值、黑场（`blackdetect`）、冻结帧（`freezedetect`）
- **三态语义**：`skipped` = 没跑成（灰，不计入不达标），`ok` 只表示「没发现问题」
  —— **绝不把「没跑」画成绿色的「通过」**
- 黑场 + 冻结 + 响度**合并成一趟解码**，只解一次片；检测走独立端点
  （不塞进 `buildPreflight` —— 那个每次审核都跑，塞进去等于每点一次审核就整片解码）
- 一键归一化 `POST /drama/:id/normalize`：**`confirm` 必需**（二次转码不能误触），
  默认 1080p/30fps/bt709 limited/AAC 128k，产出 `final-normalized.mp4` + `spec-report.json`
  - **短边定目标**而非写死 height：16:9→1920×1080、9:16→1080×1920（短剧是竖屏）
  - 检测与归一化**共用同一个 `targetSize()`**，杜绝「归一化完再检还不达标」
  - 码率门槛按分辨率折算（CRF 质量编码下画面简单码率自然低，固定门槛会误判小样片）
- 滤镜运行时探测，缺哪个跳哪个并写明原因

### 投稿包（封面 + 发布文案）
`POST /drama/:id/delivery` → `dramas/<id>/delivery/`：
- 两张封面（9:16 / 16:9）复用 `cover-engine` 链路 + 同一条生图接口
- **AI 不画字**：提示词含 `No text`，标题用 `drawTextOnImage` 后期叠
  （`textfile=` 免转义 + `expansion=none`）；缺字体/滤镜则跳过叠字并 warning，绝不产乱码
- `publish-copy.txt`：标题 3 候选 + 简介 + 话题标签，走文本模型；模型不可用则**模板降级不阻塞**
- 失败给可读原因；半截文件删除不留空壳

### 实测抓出并修掉的两个 bug（B1 真机 HTTP 验证）
1. **`?source=dramas&limit=2` 返回空**：先按「全扫再过滤」写，扫描预算被排在前面的
   `agent/images` 耗光 → 改为 `?source=` 只扫对应根目录，且扫描预算（4000 次 stat）
   与 `limit` 解耦
2. **重复归一化撞 ffmpeg「Output same as Input」**：显式传 `file=final-normalized.mp4` 时
   输入输出同名 → 改为「跳过输出文件选源 + 临时文件转码再替换」

### 测试
- 宿主冒烟 40 → **44 条**、客户端 45 → **49 条**，全部通过
- 新增断言：产物索引路由与派生 url、出厂预检的黑场/冻结/响度探测、归一化需显式确认、
  投稿包与 drawtext 叠字、产物库页、批次归组角标、画布防成环、撤销栈

### 版本说明
`v1.1.9`（A 组：历史落盘 / 参数指纹去重 / 搜索筛选 / 字幕交付包 / 画面修复链 /
付费视频接官方审批 + 修裸标识符 bug）**不单独发布**，其变更记录保留在下方
`v1.1.9` 节；本版 `1.2.0` 一次发布 A + B 两组全部改动。

## v1.1.9 — 2026-12-15

主题：**第二轮调研 A 组** —— 六条的共同点是「零新依赖 + 根治已知缺陷」。
分两个并行包交付（宿主侧重 / 客户端侧重），跨包接口契约在派工前定死。

### 生成历史不再随厂商 URL 过期（本版核心）
以前历史只存厂商 URL，**24 小时后缩略图变破图**。现在：

- **宿主新增 `POST /agnes-studio/api/agent/save`**：把产物拷进 dataRoot 并写
  `history.json`，返回 `rel` 与可直接打开的 `mediaUrl`。复用 `agent-tools.ts` 已有的
  下载与出口校验，不另写一套。
- **该接口是「生成成功后的补充归档」**：任何失败只回 `{ok:false}`、HTTP 恒 200、
  8s 硬超时，**绝不影响主流程**；客户端静默回落到厂商 URL（= 1.1.8 行为）。
- 展示层**优先本地副本**（`mediaUrl`），`onError` 回落厂商 URL，第二次失败才隐藏，
  两边都不挂也不出现破图占位。
- 「回看」大图与 **A/B 对比** 同样吃本地副本（对比两张过期 URL 就是两张破图）。
  **「作为参考图」刻意仍用厂商 URL** —— 厂商要能公网拉到图，本机 mediaUrl 它访问不了。

### 参数指纹去重
现有按 URL 去重，但**同参数重跑厂商给新 URL，去重直接失效**，80 格被重复参数吃掉。

- `fpFor()`：FNV-1a 32 位，8 位十六进制，11 行无依赖（`crypto.subtle` 要 await，
  而 `pushHistory` 是同步的）。入参面只含生成参数（model/prompt/size/ratio/mode/seconds/seed），
  **不含** url/at/durationMs（掺了就永远不相等）。
- 同 fp 走**更新而非插入**：保留原 id 与收藏，刷新 at/url/durationMs，`runs+1`，
  并挪到列表最前（留在原位会让用户以为「点了生成但历史没动」）。
- **旧数据现场补算 fp** —— 否则 1.1.8 攒下的条目永远进不了合并，去重只对新数据生效。
- URL 变了先清 `rel/mediaUrl`：旧副本指向上一张图，留着会把新参数的图显示成旧图。
- 动作条 meta 行追加「重复参数 · 已跑 N 次」。

### 历史搜索与筛选
80 条已无从查找。历史条上方加一行：搜索框（匹配 prompt/model，大小写不敏感）
+ `全部 / 仅图片 / 仅视频 / ★仅收藏` 四个 chip。过滤在渲染层做，**存储一个字节不改**；
被筛掉的条目不残留动作菜单；空态显示「没有匹配的历史」。

### 字幕交付包（零新依赖）
`ffmpeg.ts` 内部本来就在生成 ASS 并用 libass 烧录 —— 现在把**同一份样式**落盘为
`final.ass`，并由 SRT 转出 `final.vtt`（`WEBVTT` 头 + 时间戳逗号改点 + 去序号行，
30 行手写，不引依赖）。只在有字幕时生成，不留空文件。

### 画面修复链（零新依赖）
合成时可选叠加：去闪烁 `deflicker`、降噪 `nlmeans`/`hqdn3d`（分 light/strong 档，
不两个都默认开）、防抖 `vidstabdetect` + `vidstabtransform` 两遍。
**滤镜运行时探测**：不存在就跳过该项并如实告知，不让合成直接失败；
防抖二次裁边用 `cropdetect` 处理或在报告里说明。请求体 `fix?` 默认全 off，
**不传时行为与 1.1.8 完全一致**。

### 付费视频接官方审批
模型调 `agnes_generate_video` 以前**零确认直接扣费**。现在提交前过
`ctx.approval.request()`（`allowed-once` 才放行），reason 写清「将提交付费视频任务」。
**approval 是软依赖**：拿不到服务就放行（离线冒烟的假 ctx 没有该服务），
不能让 `apply()` 抛错。图片工具不加。

### 修复
- **点批量小样会 ReferenceError**：`setResult({ type: image })` 用了裸标识符
  （应为 `'image'`）。这条 `TS2552` 在基线里躺了很久，被当成「历史噪音」滑过 ——
  因为没人点过那条路径。已修并加断言：产物里不许出现 `type: image` / `type: video`。

### 契约教训（集成时发现）
派工时我把 `mediaUrl` 写死成 `/media/agent/<rel>`，但 `rel` 本身已含 `agent/` 前缀，
字面拼接得到 `/media/agent/agent/images/x.png` → **404**（宿主侧实测踩到）。
所幸客户端实现是**原样存宿主返回值、不自行拼路径**，两边因此兼容、无需返工。
**`mediaUrl` 必须由宿主派生并返回，客户端永远不要用 rel 自己拼 URL** ——
路由前缀与目录结构是宿主的内部约定。

### 测试
- 宿主冒烟 36 → **40 条**、客户端 41 → **45 条**，全部通过。
- 新增断言：落盘路由存在且失败不抛、付费视频接审批、字幕交付 ASS+VTT、
  修复链滤镜、落盘调用与本地副本优先、参数指纹去重、历史搜索筛选、
  **裸标识符禁令**（产物里不许出现 `type: image`）。

## v1.1.8 — 2026-12-14

主题：**清空 backlog**。1.1.7 遗留的 17 项（已排期 8 + 调研确认 9）一次做完，
分四个并行工作包交付，各自带硬性文件作用域。

### 短剧：从「能跑」到「跑挂了也不丢数据」
- **断点续跑 / 幂等**（这是**正确性修复**，不是体验优化）：
  - 以前重启后 `resume` 会从 Step 1 重跑整条流水线，**覆盖已生成的剧本与分镜**。
    现在按**产物**推断续跑点：有分镜绝不回头，已有视频结果直接回视频阶段。
  - 中断的镜头记 `remote_job_id`，恢复时先按 id 取回，**全程不重新提交**
    —— 重新提交就是第二条账单。恢复按钮本身不许产生新扣费（`allowSubmit: false`）。
  - 429/502/503 退避 8s → 15s → 30s；**提交侧只对 429 重试**，5xx 不重发
    （502 可能发生在上游建单之后）。下载单独重试 3 次，失败不重提生成。
  - 进程重启后停在 `paused_video` 的任务不再永久卡死：镜头标「需重做（进程中断）」，
    `remote_job_id` 保留。
- **首尾帧接力**：「承接上一镜」抽上一镜**已通过版本**的末帧作本镜首帧
  （`-sseof -0.2`，JPEG 而非 PNG——要 base64 进请求体，同画质体积差一个量级）；
  上一镜未通过则禁用并在宿主侧同样 409 拦一道。
- **连续性锁注入**：解析 `视觉设定.md` 的 `LOCK-…` 锁面，逐字追加进该镜提示词；
  提交前校验，未命中 → 不建版本、不加台账、409 报「锁未命中：LOCK-xxx」+ 强制生成
  （必须填原因）。界面显示 **LOCK ID 而不是锁面**——锁面是给模型看的英文短语。
- **项目绑定**：短剧页可绑定含 `分镜.md` / `short-drama.json` 的项目目录，
  解析 `## SHOT-EP001-001` 结构建立 `shot_id`，**创作文档是真相**，插件不再自己另生成一套。
  顺带修掉一个从没被读过的字段：`short-drama.json` 的 `format.aspect_ratio`（真实项目 9:16）
  现在进视频请求体。
- **角色/场景资产图**：素材区可生成/重生成/通过，通过的资产自动匹配到镜头并作为参考图
  随请求携带（一律转 dataURL，本机路径对厂商不可达这个问题被直接消解）；
  全局种子 + 每镜种子，写进版本快照。
- **统一声纹配音**：角色→音色映射 + 全片配音，铺**一条按时间轴的音轨**（20 镜只需一次重编码，
  定位用「该镜在成片里的起始偏移」而不是「上一条音频结束」，否则有空镜会差出好几秒）；
  字幕 cue 按**实际音频时长**算。缺 `MIMO_API_KEY` 时明确报出变量名，不静默出空音轨。

### 宿主：agent 能直接调用了
- **4 把工具**：`agnes_generate_image`（同步，返回工作区相对路径）、`agnes_generate_video`
  （**只提交**，返回 `jobId`）、`agnes_poll_job`（轮询 + 下载落盘）、`agnes_list_media`。
  视频几十秒到几分钟，同步等待必然超时，所以拆成提交/轮询两段。
  产物落 `dataRoot()/agent/**`，返回**相对路径**而不是厂商 URL（24h 过期）。
- **更新检查**：宿主每 24h 查一次 npm `dist-tags`，首次延后 90s、全程不 await、
  timer `unref()`，启动路径上零网络 I/O；失败**完全静默**。只认严格更大的稳定版。
  标题栏 / 设置页 / 插件详情页三处「x.y.z 可用」徽标。
- **厂商配置沉到官方插件配置卡片**（`Volatile` + `role('secret')`），
  **双写保证不丢数据**：卡片 → 旧存储，读取顺序为「旧存储 → 卡片 → 凭据 → 环境变量」。
  卡片为空时**绝不 delete 旧存储**（空 = 没填，不等于想清除）。

### 客户端：队列、预设、错误边界
- **生成队列**：连点排队、串行执行、原参重试、取消（图片用 `AbortController` 真断请求；
  视频沿用「只停止等待」的诚实话术）。**刷新后 `running → interrupted`，不自动续跑**
  ——刷新后自动续跑等于背着用户又花钱一次。落盘只存元参数，**剔除所有 `data:` 图片**
  （dataURL 会瞬间撑爆配额），剔除张数记进 `dropped`。
- **提示词预设**：4 个内置预设，只存参数不存正文；删除后不复活。
  提交前校验：首尾帧模式没传首帧 → 生成按钮禁用 + 黄条说明 + **Ctrl+Enter 也提示**（不静默吞）。
- **页签懒挂载 + 页级错误边界**：挂过就不再卸载（保留各页状态）；单页崩溃只换该页兜底卡
  （含复制诊断与「仅重载此页」），不连坐整棵树。
  ⚠ 真实 React 下是真错误边界；`React.Component` 不存在的环境（冒烟桩）退化为构建期 try/catch。
- **画布「选中所选 → 下一步」**：图片节点给 图生视频 / 放大 / 作参考图 / 写到提示词页；
  只有**真正入队**的两个动作弹费用确认（只导航的三个不弹，弹了是噪音）。
  「本会话不再问」用模块级变量而非 localStorage——写进去就变永久了。
- **运镜 chips + 时长/比例 chips + 视频续接下一段**。

### 壳：停靠模式（浮层仍是默认）
- 标题栏新增「浮层 / 停靠」开关（`agnes-panel-mount`，默认浮层）。
  停靠态注册官方 `main` + `sidebar.panellist` 图标行；**浮层态一个槽都不多注册**。
- **两套壳共用同一棵组件树**：切壳只有遮罩在「有/null」间切换，
  frame 与 `StudioPanel` 的 fiber 不动 → 不重挂 → 页签与输入不丢（有专项断言覆盖）。
- 切模式失败**自动回滚浮层**并告警，用户不会卡在「切了模式但哪儿都看不到面板」。
- 去私有 DOM 耦合：侧栏宽度量法收敛成全项目唯一函数并标注「官方接口不可用时的降级」
  （已查证官方 `PanelInfo` 只有 `activePanelId`，**没有**宽度）；互斥改订阅官方 `activePanelId`，
  同时**保留** `dsh-panel-activate` 事件——那是与骰子大作战等面板的跨插件约定，官方信号覆盖不到。

### 修复 · 真机验证抓到的 3 个（2026-12-14 重启后）

停靠模式在真机上一开始**完全不可用**，连着三个问题：

1. **`ctx.layout` 拿不到**，恒报「layout service unavailable」并回滚浮层。
   根因：它是 ui-layout 通过 `provide` 暴露的服务，**必须写进 `inject`**
   —— 官方插件（open-in-app / sidebar / workspace）无一例外都声明了它，
   只做属性访问取不到。已改为 `inject = ['slots', 'layout']`
   （ui-layout 是 DSH 核心 UI 必装，不是可选插件，声明它不会让 apply 挂起）。
2. **`selectPanel` 丢 `this`**，报「Cannot read properties of undefined (reading 'hasMainPanel')」。
   根因：把方法解构出来单独调用（`const fn = face.selectPanel; fn(id)`），
   而 ui-layout 的实现内部读 `this.hasMainPanel` / `this.navigation`。改为链式调用。
3. **停靠态「生成」按钮被裁在面板外**：主区比浮层窄（视口减侧栏），
   而 dock 的导航与右侧按钮组都是 `flex: 0 0 auto`，1280 视口下内容 1032px > 面板 1000px。
   导航自己能横向滚动，所以让它吃掉剩余空间并可收缩，右侧按钮组保持不收缩、靠右
   —— 主操作永远不能是需要滚动才够得到的东西。

冒烟断言同步：`inject` 那条从「只声明 slots」改为「必须含 layout」，并注明理由。

### 分发
- **`screenshots/` 加入 npm `files`**：npm 产品页的 README 截图此前全部是裂图。
  包 15.2MB → 23.5MB（+19 张图）。取舍是「npm 页能不能看」优先于「包小 8MB」。

### 测试
- 宿主冒烟 24 → **36 条**、客户端 31 → **41 条**，全部通过。
- 新增断言覆盖：断点续跑保留 `remote_job_id`、首尾帧与锁闸门、项目绑定与画幅、
  资产图落盘、配音强制要 Key、4 把工具注册、更新检查走 `unref`、配置双写不删旧数据、
  队列剔除 dataURL、刷新标 interrupted、预设与提交前校验、页级错误边界、
  画布操作条、运镜 chips、停靠开关与官方槽、互斥走官方信号。

### 已知限制（详见周期文档第 6 节）
- 停靠几何、停靠态 Esc、与骰子大作战的互斥**未真机点过**
- 5 处**既有**轮询在卸载后不会停（非本轮引入，文件不在作用域）
- `tp-` 前缀的 MiMo Token-Plan Key 下配音会 401（`dramaHost.call` 走默认集群，
  而改 baseUrl 是 `index.ts` 的安全守卫，未绕开）
- BGM 不循环；`dialogue_speaker` 无逐镜编辑 UI；资产图尺寸未按画幅自适应

## v1.1.7 — 2026-12-13

主题：**生成阅历 + 短剧制片台**。这一版的三处改动都来自对照社区同类工具后发现的差距，
不是凭空加功能。

### 新增 · 生成阅历（生图 / 生视频）
- **历史从「缩略图墙」升级成参数快照**：每条历史现在记下当时真正下发的
  模型、尺寸、宽高比、视频模式、时长、种子和耗时。点开任意一条，动作条给出
  「回填参数 / 只用提示词 / 复用种子 / 作为参考图 / 对比 / 收藏 / 删除」。
  以前只有「回看」，好参数全靠自己回忆。
- **提示词历史**：输入框下方常驻最近用过的提示词（收藏的永远排前面），一键填回。
- **种子控制**：随机 / 固定 / 递增三种模式，可一键复用「上次」的种子。
  固定种子 + 多张时会直接提示「会出一模一样的图」并给「改用递增」按钮。
- **一次出 N 张**（1/2/4，串行）：大图定稿 + 下方小样条点选，每张各自进历史。
- **A/B 对比**：预览区滑杆擦除两张图，用来判断「哪张能用」。
- **真实耗时**：生成中显示秒表与同类任务中位耗时；完成后显示本张用时。
- **快捷键与粘贴**：`Ctrl/Cmd+Enter` 直接开跑；生成中 `Esc` 停止等待；
  `Ctrl/Cmd+V` 把剪贴板截图直接加成参考图。
- **复制诊断**：失败时一键复制脱敏故障信息（插件版本、页签、模型、参数、种子、
  耗时、厂商原文错误），不含任何 Key。
- 历史容量 24 → 80，且**收藏项不会被新生成挤掉**。

### 新增 · 短剧可以逐镜验收了
- **镜头级审核状态机**：待审 / 已通过 / 需重做（6 种原因）/ 已跳过；
  分镜区顶部汇总「已通过 x/y · 需重做 z · 抽卡 n 次 · 估算 ¥ · 累计时长」。
- **多版本留存**：重跑不再覆盖 `shot-N.mp4`，改为 `shot-N__vK.mp4` 并保留每版的
  提示词、模型、种子、耗时、状态；卡片上出 v1/v2/v3 版本条，可点选预览后设为通过。
- **合成门禁与预检**：合成默认**只拼已通过的镜头**；未通过 / 缺失镜头会返回可读清单
  而不是静默跳过。合成前给结构化预检报告（含总时长、字幕条数、文件完整性）。
  想连未审镜头一起拼，需要显式打开「包含未审镜头」并确认风险。
- **只重跑需要的**：批量按钮拆成「生成未生成 / 重跑失败 / 重跑需重做」，
  已通过的镜头自动跳过；生成中禁点该镜，避免双击双扣费。
- 旧任务自动归一化为「v1 + 待审」，不迁移、不改写磁盘上的旧文件。

### 变更 · 行为提醒
- `POST /drama/:id/videos` 不传 `scope` 时，默认从「所有未完成」改为「只补未生成」。
- `POST /drama/:id/merge` 默认只拼已通过镜头；存在未通过镜头时返回 400 + 清单。
  脚本化调用若需要旧行为，请显式传 `include_unreviewed: true`。

### 修复 · 诚实与可靠性
- **去掉所有假进度条**：生图接口没有进度回调，旧实现用定时器每 500ms 加 8%，
  5 秒冲到 90% 再卡住，看起来像死机。现在没有真实进度就显示不确定进度条 + 秒表。
- **修正「API Key 随插件提供、开箱即用」的不实文案**：包里不含任何 Key，
  「内置」指的是插件内置的模型清单。相关文案与 README 全部改写。
- **重写 `docs/agnes-key-troubleshooting.md`**：原文断言「只有环境变量一条路」
  「凭据名 `agnes-api-key` 是死路」「模型清单写死、端点写死、用户无法解决」，
  与现行实现（模型配置 → 凭据 → 环境变量；支持自定义模型与中转端点）不符，
  按真实解析链重写。
- 批量生成场景时失败原因不再被吞成「生成失败」，而是把厂商原文写回该场景；
  该路径也补上了种子与历史记录。

### 修复 · 真机验证抓到的 4 个（2026-12-14）

这四条只有真跑才会暴露，静态检查都没覆盖到：

- **批量出图直接 400 `seed 必须在 -1 到 999 之间`**：本版新增的种子按通用 32 位整数生成，
  而 Agnes 实测只收 `-1`~`999`。改为按厂商给范围（Agnes 提示「只接受 -1 ~ 999」，
  其余按 32 位下发），输入框同步限制、越界时提示并给「换个合法种子」。
- **固定种子 + 同提示词时 2 张只显示 1 张**：批量缩略图用 `url` 当 React key，
  两张 URL 相同时 React 只渲染一个。key 改为「序号:URL」。
- **切到短剧页，底下还挂着生图的历史条**：历史条与预览动作栏缺页签门禁，
  本轮加了动作条后从「一条缩略图」变成明显串页。两处都限制为生图/生视频页。
- **A/B 对比是两张并排而不是叠放擦除**：裁剪层定宽后里面的图跟着缩，
  改用 `clip-path` 裁显示区域，图的渲染尺寸不受裁剪影响。

### 分发
- 新增 `icon.svg`（场记板 + 播放三角），并同时作为包清单图标与侧边栏入口形象。
- 新增 `locale/zh.json`、`locale/en.json` + `docs/DETAIL.zh.md`、`docs/DETAIL.md`
  作为插件详情页正文（3 步上手、各页签一句话、Key 从哪来、失败处置）。
- `dshWorkshop.lifecycle.dispose` 从 `unknown` 改为 `supported`
  （两个注册都走 `ctx.effect`，卸载即注销）；`evidence` 四项仍如实保持 `null`。
- README 首屏改为「是什么 → 3 步上手（装 / 配 Key / 验证）→ 配置与排错」。
- `market-index.json` 的描述与图标更新，去掉 changelog 式文案。

### 测试
- 客户端冒烟新增 10 条断言（历史参数快照、动作条、批量网格、种子控件、
  不确定进度条、对比滑杆、提示词历史、诊断含版本号、Ctrl+Enter 捕获阶段、粘贴上传）。
- 宿主冒烟新增 5 条断言（审核路由、预检路由、合成门禁、版本化命名、审核状态落盘）。

## v1.1.6 — 2026-12-10

### 修复
- **Windows 上创作台无法新建项目（列目录/读文件/新建全部 403）**：root 白名单只认
  `$HOME` 与 `$DSH_HOME`，而 Windows 没有 `HOME`，回退值 `/root` 被 `resolve()`
  拼成 `D:\root`，用户的实际工作区永远进不了白名单。现在按平台取家目录来源
  （POSIX 用 `HOME` + `os.homedir()`，Windows 用 `USERPROFILE` + `os.homedir()`），
  并把 DSH 工作区注册表（`storages/workspace.json`）里登记的目录一并放行——
  `/workspaces` 能列出的工作区，`/projects` 不再拒绝。系统目录黑名单也按平台取：
  Windows 用 `SystemRoot` / `ProgramFiles` / `ProgramData`，不再是形同虚设的 `/etc` 们。
- Windows 路径比较改为大小写不敏感、正反斜杠都认；`safeJoin` 的越界判定同步修正，
  避免同一目录因大小写不同被误判为越界。
- 403 文案从固定的「仅 $HOME 与 $DSH_HOME 之下」改为回传具体原因：列出当前允许的
  根目录，或说明命中了哪条系统目录拦截，用户知道该把项目放哪儿。
- 新增回归测试：POSIX 与 Windows 两套规则（家目录 / 工作区注册表 / 盘符根 /
  `C:\Windows` / 大小写 / 正斜杠 / 无家目录兜底）与 `..` 越界拦截。

## v1.1.5 — 2026-12-09

### 修复
- **设置页「DSH 已配置的模型」大面积显示「未列出模型」**：宿主端调用
  `llm.listModels(provider)` 时传的是**展示名**（`name`，如 `DeepSeek Account`），
  而该接口要的是**路由 id**（`LlmProviderInfo.id`）。适配器收到不认识的路由直接抛错，
  又被空 catch 吞掉，界面于是只剩一句「可用性取决于该厂商是否暴露 /models」——
  看起来像根本没读到 DSH 的配置。
  现在按 `provider.id` 查询、按 `name` 展示；适配器抛错时把原因显示出来
  （例如缺 Key、端点 404、厂商不暴露 /models），不再一律显示同一句话。
- 新增回归测试：用「展示名 ≠ 路由 id」的桩验证查询用的是 id，且错误能透出。

## v1.1.4 — 2026-12-07

### 修复
- **面板时好时坏（刷新能用、用一会儿又打不开）**：订阅回调里写的是
  `setSendTask(getPanelSender())`。发送通道一旦被设置，`getPanelSender()` 返回的是**函数**，
  `setState(函数)` 会被 React 当成 updater 调用一次（`sender(prevState)`），于是
  `sendIntoSession(undefined)` → `text.trim()` 抛错 → 那次更新后整个面板崩掉。
  改为 `setSendTask(() => getPanelSender())`，并在 `sendIntoSession` 入口加 `typeof text === string` 防御。
- 这一条与 v1.1.0 修的 `useState(getPanelSender())` 是同一个陷阱的两个入口（初始化与更新），
  当时只修了初始化那一处。

## v1.1.3 — 2026-12-07

### 修复
- **插件在某些 DSH 版本上完全不加载**：客户端 `inject` 只保留 `slots`。此前声明了
  `sessions` 与对话服务——对话服务的名字在各版本间变过（`conversation` → `uiConversation`），
  而本机 0.2.2-rc.5 两个名字都不在服务清单里。Cordis 在依赖服务缺失时不会执行 `apply()`，
  且**不报错**：侧边栏入口与 `shell.overlay` 占位都不会注册，表现为「装好了但点不开、
  控制台也没有任何红色错误」。现在只在运行时按需取会话服务，取不到就降级
  （面板照常可用，仅"把任务发进会话"这个附加功能停用）。

## v1.1.2 — 2026-12-07

### 修复
- **插件在 DSH 0.2.x 上根本不加载（面板无入口 / 点了没反应）**：客户端的 `inject` 里写的是
  `conversation`，而宿主注册的服务名是 **`uiConversation`**。服务等不到时 `apply()` 永远不执行，
  于是侧边栏入口与浮层都不会注册，浏览器控制台也不报错——表现为「装好了但点不开」。
  已改为 `[slots, sessions, uiConversation]`，取值处优先 `uiConversation`，兼容旧名。
- smoke 断言同步改成校验 `uiConversation`，防止再写错名字。

## v1.1.1 — 2026-12-06

补齐 v1.1.0 遗漏的 `oh_story_role` 契约适配（issue #4）。v1.1.0 的 npm 包里的
vendored Oh Story 仍是旧实现，在 DSH 0.2.2 上调用这个工具会直接报错；本版只含
这一项修复与配套回归测试。

- `oh_story_role` 改按宿主能力分派：有 `startActivation` 走新契约（含预留 childId），
  老宿主仍走 `start`。
- 新增 `agent/created` seam：子代理建立后落地 Role 的人设、工具白名单与 Role 标记。
- `npm test` 增加新/老两条契约断言。

## v1.1.0 — 2026-12-06

安全与稳定性版本，回应 GitHub 上的 #4/#5/#6/#7/#8。

### 修复
- **面板点不开（#8）**：好友面板入口的 `useState(getPanelSender())` 把「发送函数」当初始值传，
  React 会把它当惰性初始化器零参调用 → `sendIntoSession(undefined)` 里 `text.trim()` 抛错 →
  整个 `AgnesSeat` 渲染失败。改为 `useState<PanelSender | undefined>(() => getPanelSender())`。
- **侧边栏入口依赖私有 class（#7 P1-4）**：改为语义优先查找（`data-pane` → 常见 class →
  「新建会话」按钮的祖先容器），DSH 换样式不再让入口消失。
- TTS 凭据引用统一为 `MIMO_API_KEY`（与设置页、环境变量同名，见 #3）。
- **`oh_story_role` 报 `Cannot read properties of undefined (reading 'call')`（#4）**：
  DSH 0.2.2 起 `subagents.start` 被移除，只剩 `startActivation`，且启动请求不再接受
  `persona` / `toolFilter`。原来的调用打进不存在的 `start`（被其它插件的 delegation guard
  包了一层后报成 `reading 'call'`）。现在按宿主能力分派：有 `startActivation` 就走新契约，
  并在 `agent/created` 时把 Role 的人设、工具白名单与 Role 标记落到子代理上；老宿主仍走
  `start`。两条路径都进了 `npm test`。

### 安全加固（#6）
- **代理接口不再接受调用方自定义 `baseUrl`**：此前本机任意网页可让代理把真正的 API Key
  以 `Authorization: Bearer` 发往自己的地址。端点只由服务端配置决定。
- **CORS 改为同源校验**：`Access-Control-Allow-Origin: *` → 仅当 `Origin` 与请求自身
  `Host`（或 `webServer.getOrigin()`）一致时回显，其余请求 403。
- **DNS rebinding 防护**：额外要求 `Host` 的主机名是回环地址或与本服务宣称地址一致，
  否则 403（Origin 检查挡不住「攻击者域名解析到 127.0.0.1」）。
- **路径穿越**：`localfiles` 的 `filename` 只接受纯文件名并做包含校验；
  `media/anchor/:id/:file` 与 `media/:id/:file` 先校验 id 形状与文件名；
  `ohstory` 的 `root` 限定在 `$HOME` 与 `$DSH_HOME` 之下，并显式挡掉系统目录。
- **SSRF**：口播/短剧素材下载只允许 http(s) 且拒绝本机、内网、链路本地与云元数据地址。

### 其他
- `engines.dsh` 补上 `: >=0.2.0-rc.1 <0.3.0-0`（此前缺失，装到不兼容版本才会报错）。
- 开发依赖补 `@deepseek-ai/schemastery`（vendored oh-story 需要），`npm test` 全绿。

## v1.0.1 — 2026-11-27

### 修复
- **短剧任务列表改为宿主优先**：此前只读 localStorage，宿主有任务也看不到——
  换浏览器、清缓存、或在别的机器跑的任务全部消失。现在先问 `/drama/list` 再与本地合并。
- 图标：口播画面模式、提示词专家、空状态原本用 emoji，无 emoji 字体的系统会显示成方框，
  改为内置 SVG 图标。
- 口播页参数区不再被裁切（三张模式卡排一行）。

### 文档
- 归档公众号终版发布稿（逐项截图 + 逐项产物 + 安装命令）。

## v1.0.0 — 重构发布（2026-11-26）

### 兼容性
- **DSH 0.2.2-rc.3 实测通过**；官方包 `^0.1.0-rc.6 || ^0.2.0-rc.1`，Cordis `^4.0.1`
- 客户端注入 5 个 DSH 客户端包；平台 web

### 界面重构
- 15 个页面统一为「左展示 / 右参数」两列骨架（`StudioSplit`），参数列 320px 可收起，窄屏自动叠放
- 表单控件统一：深色玻璃底 + 靛蓝聚焦环；下拉换内联 SVG 箭头
- 文件选择换成自研 `FileField`，文案固定中文「选择文件 / 未选择文件」
- 按钮统一：次要按钮浅色叠加，主按钮强调色渐变，一个页面只留一个主按钮
- **取消浅色主题**：只保留深色一套皮肤（浅色层带 `!important` 白底，是白补丁的根源）
- 参数列去掉「卡片套卡片」；标题里的 ①②③ 圈号清理

### 模型
- 新增「按用途的默认模型」：文本 / 视觉 / 图片 / 视频 / 语音五类
- 解析链：面板显式选择 → 用途默认 → 环境变量 → 内置兜底
- 下拉清单改为三层合并：内置 + 自定义 + 厂商 `/models` 在线返回

### 新增能力
- 素材库（本地优先 + Pexels 可选）
- 歌词时间轴对齐（比例分配 + 静音吸附）
- 动作迁移（reference 模式，模型可配）
- ComfyUI 接入
- 多 KEY 池（轮换 + 冷却）

### 假实现全部替换
- 背景视频 16 处写死字符串 → 真实分幕/分镜/定妆/抽帧/风格/出片
- MTV 304 行空壳 → 分镜 → 逐段出片 → 拼接 → 混原曲
- 公众号 → 真调文本模型写稿、真调微信草稿 API
- 小说工具 → 真读文件、真切章、写 EP、去 AI 味分块改写
- 工具箱 TTS → 真实 MiMo TTS
- 视频反推 → ffmpeg 真切点 + 两阶段视觉 + 报告导出

### 修复
- 短剧/口播引擎缺 `modelFor` import（运行时崩溃）
- 口播素材不支持本地路径
- 去 AI 味结果不显示
- 短剧「确认」不推进流水线
- 出片地址读错字段（`metadata.url`）导致 20 分钟空转
- 视频队列满（503）时不重试
- 深色主题下页签选中态白底白字
- 模型清单 import 缺失导致设置页停在"读取中"
