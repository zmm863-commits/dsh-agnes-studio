# 🎬 dsh-agnes-studio — 泡泡猫的影视工具

[![npm version](https://img.shields.io/npm/v/dsh-agnes-studio)](https://www.npmjs.com/package/dsh-agnes-studio)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.2%20tested%20%7C%20CI%20rc.2--rc.4-2ea44f)](#兼容性)
[![License](https://img.shields.io/badge/license-MIT-3b82f6)](LICENSE)

> 收录声明：本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
>
> **实验性功能**：本地生图（ComfyUI；1.8.0 接入、1.9.0 增加一键准备）目前只验证了**极空间容器版 DSH + CPU 档**，NVIDIA / Intel 档与 Windows 流程尚未在真实硬件上验证。未来会增加更多本地大模型；偏好稳定可继续用云端模型。

一个 DSH 侧边栏插件：把**生图 → 生视频 → 短剧 / 口播 / 封面 / 提示词**这条创作流水线放进同一个浮层面板，并全量并入 Oh Story 的短剧、网文、视频解说、小说改游戏技能集（原 `@oh-story/dsh` 不再是独立插件行）。

需要 DSH `^0.4.0-rc.2`（本机运行环境 `0.4.0-rc.2` 实测；CI 覆盖 `0.4.0-rc.2` 的宿主侧兼容检查）。**插件包里不含任何 API Key**，Key 由你在各厂商申请后配置，宿主进程读取，浏览器不接触。

## 3 步上手

### ① 装

```bash
dsh plugin --profile web add dsh-agnes-studio
# 装完重启 DSH（宿主半有变），再刷新浏览器页面
```

`dsh plugin` 会装包并维护 profile 里 `dsh.profile.bundles` 的那一行。旧版 profile 的手工 `npm install` 流程（本仓库长期实测的写法）保留在下方[手动安装](#手动安装旧版-profile)。

### ② 配 Key

至少配**一个**厂商，否则模型下拉全是灰的。变量名是「厂商名大写 + `_API_KEY`」：

| 厂商 | 变量名 | 去哪申请 |
|---|---|---|
| Agnes | `AGNES_API_KEY` | <https://platform.agnes-ai.cn> 注册后在控制台创建（图 / 视频有免费额度） |
| DeepSeek | `DEEPSEEK_API_KEY` | DeepSeek 开放平台 `platform.deepseek.com` → API keys |
| Qwen（阿里云百炼） | `QWEN_API_KEY` | 百炼控制台 `bailian.console.aliyun.com` |
| 豆包（火山方舟） | `DOUBAO_API_KEY` | 方舟控制台 `console.volcengine.com/ark` |
| MiniMax | `MINIMAX_API_KEY` | MiniMax 开放平台 `platform.minimaxi.com` |
| Ollama | 不需要 Key | 本机跑着 `11434` 端口即可 |
| MiMo（仅口播 TTS） | `MIMO_API_KEY` | 从小米 MiMo 平台自行申请 |

填到哪（优先级从高到低）：

1. **面板「设置」→ 厂商密钥**：直接填、保存、点「测试」。填完立刻生效，不用重启。
2. **DSH 设置 / 凭据**：名字同上（`AGNES_API_KEY` 等）。
3. **本机 `.env`**（`$DSH_HOME/.env` 或启动目录）：写法同上；`.env` 只在 DSH 启动时读一次，改完要完整重启。

### ③ 验证

1. 侧边栏点「🎬 泡泡猫的影视工具」，浮层应打开、对话框仍可用。
2. 进「设置」→「默认模型（按用途）」，顶部应显示 `可选模型：可用 N 个、未配置 Key M 个（已置灰）`。
3. 点「刷新模型列表」：配好的厂商会让 M 变小、N 变大。
4. 切到「生图」出一张图 —— 出图即代表「Key → 宿主代理 → 厂商端点」整条链路通了，视频 / 短剧 / 口播复用同一条链路。

## 配置与排错

- **读不到 Key / 生图失败**：`docs/agnes-key-troubleshooting.md` 里的整段提示词可以直接贴给 DSH 助手，它会自己检查 `.env`、调 `/agnes-studio/api/status`、写入 Key，并告诉你何时重启。常见原因见下方[故障排查](#故障排查面板读不到-key--生图失败)。
- **装完点不开 / 某个任务跑到一半失败**：见 `docs/DETAIL.zh.md` 的「失败处置说明」，按安装、宿主重启、Key 读取路径、单模型报错的顺序排查。
- **页签全览与各厂商 Key 细节**（含手动安装、端点覆盖、卸载复位）：[`docs/DETAIL.zh.md`](docs/DETAIL.zh.md)。

## 版本说明

> **v1.0.0 重构版** · 15 个页面统一为「左展示 / 右参数」两列骨架，统一深色皮肤与表单控件，
> 此前的空壳功能（背景视频 / MTV / 公众号 / 小说工具 / 工具箱 TTS / 视频反推）全部换成真实实现。
> 📖 完整发布说明（每项都带截图或成片）：[完整发布说明](https://gitee.com/paopaocat/dsh-agnes-studio/blob/main/docs/release/v1.0.0/README.md)
>
> 各版本修复细节看 [CHANGELOG.md](CHANGELOG.md)。

充分利用 Agnes AI 免费生图/视频大模型的 DSH 插件（内部名：Agnes 创意工作站）。

## 界面

18 个入口（17 个功能页 + 设置页）。以下 39 张为界面截图（桌面 36 张 + 手机 3 张）；其中 38/39 为**极空间容器版 DSH + CPU 档**真实截图（设置页 / 生成产物），35–37 为浏览器 E2E mock 界面预览。含 1.9.0 本地生图一键准备、1.8.0 本地生图（ComfyUI）、1.7.0 角色卡 / 导出 EPUB / 视频截 GIF / 侧栏快捷入口、1.6.0 多模型 PK / 链接解析 / 素材库合成 GIF，1.5.0 全屏图片查看器与手机界面。

| 🎨 生图 | 🎬 生视频 |
|---|---|
| ![🎨 生图](screenshots/01-image.png) | ![🎬 生视频](screenshots/02-video.png) |

| ✍️ 创作台 | 📖 短剧 |
|---|---|
| ![✍️ 创作台](screenshots/03-ohstory.png) | ![📖 短剧](screenshots/04-drama.png) |

| 🎬 背景视频（新） | 🎵 MTV（新） |
|---|---|
| ![🎬 背景视频（新）](screenshots/05-bgvideo.png) | ![🎵 MTV（新）](screenshots/06-mtv.png) |

| 📖 小说工具（新） | 🧰 多能宝箱（新） |
|---|---|
| ![📖 小说工具（新）](screenshots/07-novel.png) | ![🧰 多能宝箱（新）](screenshots/08-toolbox.png) |

| 🎬 视频解析（新） | 📱 公众号（新） |
|---|---|
| ![🎬 视频解析（新）](screenshots/09-videoparse.png) | ![📱 公众号（新）](screenshots/10-wechat.png) |

| 🕸 画布 | 🎙 口播 |
|---|---|
| ![🕸 画布](screenshots/11-canvas.png) | ![🎙 口播](screenshots/12-anchor.png) |

| 📕 封面 | ✨ 提示词 |
|---|---|
| ![📕 封面](screenshots/13-cover.png) | ![✨ 提示词](screenshots/14-prompt.png) |

### 1.9.4 修复：Windows 便携包下载慢（自动测速选最快源）

- 现象：另一台 Windows 机器升级到 1.9.3 后，下载「Intel 便携版（约 1.3GB）」只有 **21 KB/s**，预计剩余 16 小时。
- 根因：1.9.2 加了镜像，但源顺序仍是 GitHub 官方优先；下载器只在报错/超时时换源，**慢但没断**的官方源会一直占着（21KB/s）。
- 修复：
  - 新增 `gh.2i.gs` GitHub 加速源（本机实测约 10MB/s；完整 Intel 便携包 `1,403,003,776` 字节、SHA256 `85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7` 与官方 Release 摘要一致）。
  - **大文件（≥256MB）多源下载前先并发测速**：每个源最多读 256KB / 1.5 秒（随后 cancel），按真实速度从快到慢排序再下载；GitHub 官方 21KB/s 时会被 gh.2i.gs 取代。
  - 默认源顺序：`gh.2i.gs` → GitHub 官方 → gh-proxy.org → gh-proxy.com → ghproxy.net；实际以测速结果为准。
- 手动绕过（1.9.3 及以前）：在另一台机器取消下载，用浏览器/下载器下载  
  `https://gh.2i.gs/https://github.com/Comfy-Org/ComfyUI/releases/latest/download/ComfyUI_windows_portable_intel.7z`  
  把完整文件放到数据目录 `agnes-studio/localgen/downloads/ComfyUI_windows_portable_intel.7z`（NVIDIA 版文件名 `ComfyUI_windows_portable_nvidia.7z`），再点「一键准备」——已有安装包会跳过下载直接解压。
- 测试：`smoke-190-host` 多源夹具（慢源 1KB 后挂住 / 快源正常）验证会选快源；smoke-ui19 增至 55 项。

### 1.9.3 修复：侧栏「工作区」标题栏快捷入口位置

- 修复侧栏「工作区」标题栏里的场记板按钮被固定到窗口正中央的问题（issue #10）：面板根节点的定位 / 网格 / 窄屏全屏规则改用 `:where(.agnes-root)` 限定到真正的面板根，不再误命中侧栏快捷按钮。
- 侧栏插槽节点不再携带 `data-dsh-agnes-studio` 属性，只使用自己的 `.agnes-dsh-quick` 等类名；新建会话行与工作区标题栏两处按钮样式统一。
- 插件样式热重载（HMR）时改为就地更新 `<style>` 内容，改样式不需要整页刷新。

### 1.9.2 优化：本地生图下载提速

- **大文件分段并行**：Python、ComfyUI 便携包、模型等 ≥32MB 的文件自动用 4 个连接分段下载（Range 断点续传）；镜像不支持分段时自动回退单连接，失败/取消保留已下分片。
- **更快换源**：每个下载源 20 秒连接超时，失败自动换下一个源；Windows 便携包在 GitHub 官方之外增加 gh-proxy.org / gh-proxy.com / ghproxy.net 国内镜像回退。
- **Linux 依赖安装加速**：uv 缓存放到安装目录同盘（`.uv-cache`），用硬链接代替 `UV_LINK_MODE=copy` 跨盘逐个复制 1.7 万个文件，依赖安装明显更快；磁盘估算同步增加约 3GB 缓存空间。
- **速度与剩余时间**：下载进度条现在显示实时速度与预计剩余时间（如 `12.3 MB/s · 约剩 1:42`）。
- 本机带宽上限约 10MB/s 时，2GB 模型仍需约 3 分钟；提速主要来自并行减少单连接限速、换源与依赖安装不再复制文件。Windows 便携包国内镜像的自测速度受网络影响，仍建议优先使用国内网络环境。

### 1.9.1 修复与改进：文本模型只列已配置厂商 + 设置页分类

- 提示词专家、视频解析、画布页的文本模型下拉改用 `/api/models` 过滤后的已配置厂商模型列表；不再出现未配置 Key 的 MiniMax / Qwen 等模型。
- 模型列表刷新后自动切到第一个可用模型；设置页仍保留全部模型（用于配置 Key）。
- **设置页按类分为四栏**：模型与密钥（默认模型 / 厂商密钥 / 自定义模型 / DSH 已配置模型）、本地生图（ComfyUI）、高级（任务提醒 / 打开耗时 / KEY 池 / 视频模型能力）、关于（版本历史）。切换保留状态，不再一页到底。

### 1.9 新增：本地生图 · 一键准备（实验性功能）

本地生图（ComfyUI，含 1.8.0 接入）是**实验性功能**，目前只验证了**极空间容器版 DSH + CPU 档**；NVIDIA / Intel 档和 Windows 流程尚未在真实硬件上验证。未来会增加更多本地大模型。

- **一键准备**：在「设置 → ComfyUI（本地生图）」选档位，点「一键准备」。Windows 下载官方 ComfyUI 便携版（NVIDIA 约 1.9GB / Intel 约 1.3GB）；Linux / 容器版安装独立 Python 3.12.16、ComfyUI v0.50、PyTorch 和依赖。两者都会从国内源下载推荐模型；全部装在 `dataRoot/localgen/install`，不动系统 Python。
- **三个档位**：

| 档位 | 装什么 | 推荐模型 | 当前状态 |
|---|---|---|---|
| CPU（无显卡） | 独立 Python 3.12 + PyTorch CPU | SD1.5 + LCM LoRA（4 步、512×512，约 2.2GB） | **已在极空间容器版 DSH（CPU 档）实测** |
| NVIDIA 显卡 | Windows 官方便携版；Linux 装 PyTorch cu130 | FLUX.2 Klein 4B（4 步、1024×1024，下载约 15.4GB，约 13GB 显存） | 路径已接好，未在真实显卡上验证 |
| Intel 核显 | Windows 官方便携版；Linux 装 PyTorch XPU | SD1.5 + LCM LoRA（4 步、512×512） | 路径已接好，未在真实核显上验证 |

- **容器检测**：NVIDIA 需要可用的 `/dev/nvidia0`；Intel 需要 `/dev/dri/renderD*` 且厂商为 `0x8086`；只有 sysfs、没有映射设备节点时按 CPU 处理。Windows 目前只有 NVIDIA / Intel 两个档；Linux 多一个 CPU 档。
- **实测（极空间容器版 DSH，CPU 档）**：一键准备到就绪约 **9 分钟**（546 秒）；512×512 一张约 **1 分钟**（57–62 秒）；1024×1024 本次用时 **4 分 46 秒**。慢盘首次启动等待上限 300 秒并显示已等秒数；下载遇 429 / 5xx 自动重试（3s / 12s / 27s）。SD1.5 只认英文提示词。
- **其他**：启动 / 停止 ComfyUI、查看启动日志、端口占用自动顺延、可填已有 ComfyUI 地址；模型走 ModelScope / hf-mirror，设置页有 GitHub / Gitee / 模型链接。
- **限制**：一键流程仅支持 Windows 与 Linux（x86_64），macOS 及其他架构只给手动说明；FLUX.2 Klein 4B 约 13GB 显存，8GB 显卡不适用，当前只支持文生图；Intel 需 Arc 系 / Core Ultra 的 Arc 核显，老款 Iris Xe 可能只能回退 CPU 或跑不动。

| 极空间容器版 DSH · CPU 档设置页 | 生成产物（1024×1024，4 步，4 分 46 秒） |
|---|---|
| ![CPU 档设置页](screenshots/39-localgen-cpu-settings.png) | ![CPU 档生成产物](screenshots/38-localgen-cpu-result.png) |

<details>
<summary>其他档位界面预览（浏览器 E2E mock，非真实硬件）</summary>

| NVIDIA 预览 | Intel 预览 |
|---|---|
| ![NVIDIA 预览](screenshots/35-localgen-nvidia.png) | ![Intel 预览](screenshots/36-localgen-intel.png) |

![Linux CPU 预览](screenshots/37-localgen-linux.png)

</details>

### 1.8 新增：本地生图（ComfyUI · 实验性功能）

本地生图（ComfyUI）为**实验性功能**（1.8.0 未单独发布 npm，内容随 1.9.0 一并发布）；未来会增加更多本地大模型。

- 设置 → ComfyUI（本地生图）填实例地址（本机默认 `http://127.0.0.1:8188`，支持局域网 / 远程 / 仙宫云；令牌只存本机），点「测试并读取模型」，模型会出现在生图页模型下拉里（`本地 · 模型名`）。
- 支持文生图 / 图生图（参考图上传）；结果保存到 `dataRoot/agent/images`；可与批量、多模型 PK、角色卡、历史回填共用；错误提示可读。

| 本地生图 | ComfyUI 设置 |
|---|---|
| ![本地生图](screenshots/33-local-comfy.png) | ![ComfyUI 设置](screenshots/34-comfy-settings.png) |

### 1.7 新增：角色卡 + 创作台导出 EPUB + GIF 增强 + DSH 0.4 侧栏插槽

- **角色卡**：新增「角色卡」页（更多 → 角色卡）——人物提示词 + 最多 6 张参考图 + 标签存成一张卡；上传的参考图自动压缩到长边 768px 的 JPEG。生图 / 生视频页的「角色卡」下拉选一张即套用：提示词追加进输入框（已在的不重复）、参考图并入参考图列表（去重），不自动提交生成。数据存在 `dataRoot/characters.json`，提示词 ≤ 4000 字，参考图只收上传图或素材库图。
- **创作台导出 EPUB**：选中长篇 / 短篇项目后点「导出 EPUB」——长篇按 `正文/第NNN章.md` 自然排序各成章，短篇按 `## 小节` 切章；作者从总纲 / 设定的「作者：」行找，封面取项目根目录的 `封面.png|jpg` 或 `cover.png|jpg`；纯本地打包 EPUB 3（mimetype 首个且不压缩、OPF、nav、NCX 兼容旧阅读器、章节 XHTML、样式），写到 `项目/导出/<书名>.epub` 并从浏览器下载；没有正文、目录不存在或越界都给可读错误。
- **素材库 GIF 增强**：工具条新增「最长边」（240–960px）与「帧率」（1–12 fps）两个下拉；视频弹层里可直接「截 GIF」：填起始秒与时长（≤ 30 秒），本机 ffmpeg 用 `-ss/-t` + 两遍调色板输出循环 GIF 到 `agent/images/`，完成后刷新产物库。
- **DSH 0.4 官方侧栏插槽**：展开态「新建会话」行右侧与会话区标题栏各多一个「打开影视工具」图标按钮；停靠模式我方面板行尾显示队列任务数；侧栏入口按钮自带队列计数徽标（运行中 + 排队中，关着面板也看得到）。`sidebar.toggle.badge` 已被官方 settings-general 占用（single 槽同优先级会冲突），未去抢用。
- 顺手改进：创作台的操作提示 / 错误提示从页底移到顶部，导出 / 刷新 / 新建后立刻可见。

| 创作台导出 EPUB | 角色卡（编辑表单） |
|---|---|
| ![创作台导出 EPUB](screenshots/29-epub.png) | ![角色卡](screenshots/30-characters.png) |

| 素材库：视频截 GIF | 侧栏快捷入口（新建会话行 + 工作区标题栏） |
|---|---|
| ![视频截 GIF](screenshots/31-video-gif.png) | ![侧栏快捷入口](screenshots/32-sidebar-quick.png) |

### 1.6 新增：多模型同屏 PK + 视频链接解析 + 素材库合成 GIF

- **多模型同屏 PK（生图）**：生图页参数栏新增「多模型同屏 PK（最多 4 个）」，勾选 2–4 个已配置的图片模型后点「生成」：同一提示词、同尺寸、同参考图、**同一个种子**依次各出 1 张，结果在预览区按模型名并排对比，点小样切换大图；单个模型失败不拖累其余（全部失败才报错）；历史记录共用同一 batchId 并带上各自模型，可直接回填参数 / 对比 / 清空重来。顺手修掉批量出图历史 batchId 每次新生成的 bug（新生成的批次现在能正常归组）。
- **视频解析 / VPT 支持在线视频链接**：视频解析页与 VPT 提示词页的输入框都接受 `http(s)` 链接（B 站 / YouTube 等 yt-dlp 可识别的站点），点开始后先用本机 yt-dlp 下载到 `dataRoot/videoparse/downloads/`（单文件上限 800M、10 分钟超时，可用 `AGNES_YTDLP` 指定可执行文件），下载完自动回填本机路径再走原有解析 / 抽帧流程；没装 yt-dlp 时给出明确提示。
- **素材库多选图片合成 GIF**：产物库勾选 ≥2 张图片（按列表顺序、最多 24 张、不含 GIF），点「合成 GIF（N）」由本机 ffmpeg 合成循环 GIF（每帧等比缩到 480×480 居中补边、两遍调色板防闪、2 帧/秒两帧循环示例），输出到 `agent/images/gif-*.gif` 并自动刷新素材库，刷新后可直接在大图查看器里看。
- **DSH 0.4.0-rc.2 兼容**：1.5.1 已声明兼容 0.4.0-rc.2，本周期在其上实测通过（e2e-150 / e2e-160 / e2e-native-audio / e2e-tasks14 均通过）。

| 多模型同屏 PK（模型 chip + 按模型标注的小样条） | 视频解析：在线链接下载后解析 |
|---|---|
| ![多模型 PK](screenshots/26-pk.png) | ![视频链接解析](screenshots/27-video-url.png) |

| 产物库：勾选图片合成 GIF |
|---|
| ![素材库合成 GIF](screenshots/28-library-gif.png) |

### 1.5 新增：全屏图片查看器 + 手机适配

- **全屏图片查看器**：在「生图」页点大图、双击历史缩略图，或点历史动作条的「放大」，即可全屏查看。滚轮以指针为锚点缩放（1×–8×）、双指捏合、放大后拖动平移、双击在适应与 2.5× 间切换、`←/→` 切换图片、`Esc` 关闭（只关查看器，不会连带关掉面板）；工具栏提供 − / 百分比 / ＋ / 适应 / 关闭。产物库的图片类条目也走同一查看器，可左右切换当前筛选结果里的图片，「插入参考图 / 复制 rel」动作保留。
- **手机 / 窄屏适配（≤720px）**：面板成为全屏页（贴边、无圆角、支持 `100dvh` 跟随移动浏览器地址栏）；生图 / 生视频 / 短剧的「展示区 | 参数区」改为上下单列，参数栏满宽，整页纵向滚动；标题栏精简为「图标 + 标题 + 版本 + 关闭」，隐藏浮层/尺寸/模块/免费徽标与更新芯片；底部 dock、标题栏与灯箱按钮的触摸区放大到 40px。

| 1.5.0 全屏图片查看器（桌面） | 手机 · 生图页（390×844） |
|---|---|
| ![全屏图片查看器](screenshots/22-lightbox.png) | ![手机生图页](screenshots/23-mobile-image.png) |

| 手机 · 灯箱（铺满视口） | 手机 · 设置页 |
|---|---|
| ![手机灯箱](screenshots/24-mobile-lightbox.png) | ![手机设置页](screenshots/25-mobile-settings.png) |

### 1.4 新增：第三轮调研 43 条全量

- **数据与面板体验**：数据根从系统临时目录迁出到 `$DSH_PROFILE_DIR/agnes-studio`（或 `$DSH_HOME/agnes-studio`、`~/.dsh-agnes-studio`），首次启动自动迁移旧数据并保留旧目录；设置页显示存储目录与占用。面板入口与停靠切换更稳定（含真实 Chromium E2E）；底部导航改为常驻 7 个 +「更多」浮层（共 17 个入口）；首次使用 Key 引导统一在面板内完成；更新提示按是否需要重启区分，并前移到侧栏入口与面板顶条；长任务完成可用系统通知 / 标题角标 / 提示音提醒。
- **旧遗留与续查**：后台轮询在组件卸载后立即停止；修复 MiMo 配音 401、BGM 循环、逐镜说话人编辑、口播多裁 400；视频任务提交后立即保存远程任务 ID，刷新页面后可「继续查询」——只查结果，不重新提交、不重复扣费；新增 Windows CI 与 DSH `0.4.0-rc.2` 兼容矩阵。
- **接入 DSH 官方能力**：`agnes_generate_image` 专属图片工具卡；生成队列上报会话面板 / 会话岛；聊天图片右键可直接「图生图 / 作为视频首帧」；`/studio` 斜杠命令与全局快捷键；无会话时自动发送到新会话；系统提示词引导 `present` 交付卡片；产物图可拖进输入框、产物可在右侧栏打开；面板颜色跟随 DSH 主题（浅色 / 深色）。
- **声音与表演**：混音总线（BGM 循环、淡入淡出、侧链避让、两遍响度，可上传 BGM）；TTS 新增 MiniMax Speech 2.8 主引擎与 Edge TTS 兜底；角色声线档案、试听与音色设计 / 复刻；配音先行与对白节奏（时长协商、停顿、语速）；逐词字幕、卡拉 OK、样式模板与上传音频句级对齐；逐镜音效与场景听感；对口型（口播 Wan2.2-S2V / 已有视频 Sync.so）；多语言配音与双语字幕；BGM 曲库与 Mureka 生成（可选）；素材音频清洗（降噪、去齿音、响度）。
- **工作流与资产复用**：参数随文件走（PNG iTXt + `.agnes.json` 侧车，可读取外部带参图）；配方包 Recipe 与玩法库；命令面板 ⌘K、跨页搜索与首启清单；批量变量 `{{变量}}` 与 CSV 一行一任务；统一 Project 层串起历史 / 产物 / 短剧 / 画布；审阅批注与版本对比；产物库资产化（标签、备注、来源、智能集合、体积看板与清理）；剧本 / 分镜交换（Fountain / FDX 进，CSV / EDL / FCPXML 出）。
- **市场新面孔**：视频模型能力表与原生音频；短剧 Agent 工具组（对话读写短剧项目，付费走审批）；成片导出剪映草稿（beta）与剪辑素材包；成片质检 3.0（抽帧视觉自检 + 配音回听校验）；视频解析 → 镜头清单 → 一键建复刻项目。
- **1.4.1 体验修复**：首启「三步上手」从浮在面板上的半透明卡片改成状态栏小胶囊（点开才看清单、点外面或 Esc 收起），不再遮挡参数区 /「更多」浮层 / 底部导航，也不再把固定高度的短剧等页面挤出裁切；浅色主题补齐 `--ag-text-1`，命令面板 / 配方库 / CSV 批量 / 首启清单在浅底上清晰可读。

  ![1.4.1 首启清单：状态栏胶囊「三步上手 2/3」+ 点开浮层](screenshots/21-onboarding.png)

### 1.3 新增：C/D 组全量（界面双语、质量与下游）

- **界面语言跟随 DSH**：设置里切到 English，面板全部界面文案变英文（1463 条词典）；中文环境保持原样。
- **生成图进对话**：模型调 `agnes_generate_image` 出图后，会话里直接显示图片卡（不再只是路径文本；模型路由不支持图片时自动退回纯文本）。
- **一键更新 / 官方下载复制**：徽标展开有「一键更新」（宿主 pluginManager）；图片/成片下载与复制走 DSH 官方 fileActions。
- **产物库质量评分**：对可见图片自动打分并挑出「最佳」；单图可看「美学分」与（设了参考图后的）人脸一致性。
- **短剧成片增强**：成片区可「一版多裁」（抖音/快手/视频号/小红书/B站/YouTube/Shorts/方图 8 档）、「插帧 60fps」、「超分 ×2（可选组件）」；投稿包支持 8 平台多选，产出 `publish-copy.json` 分平台文案。
- **视频理解更省 token**：切点越密越自动用宫格拼图 + 时间码清单，逐帧喂图最高 60 张降到个位数。
- **画布导出/导入**：带 type+version+source 信封；版本过新给可读提示。
- **样式层 36→12 收敛** + 层叠审计门禁（视觉不变）。
- **设置 → 版本历史**：设置页里能看每个版本更新了什么（默认最近 3 版，可展开全部 17 版）；底部导航字号 9px→12px。

### 1.2 新增：产物库与批次归组

生成的图、成片、字幕、文案以前散落在磁盘上没有入口 —— 现在有一个页签能看到全部产物，同一批生成也能折叠成一组。

| 产物库（新页签） | 历史批次归组 |
|---|---|
| ![产物库](screenshots/19-library.png) | ![批次归组](screenshots/20-batch-group.png) |

### 1.1.8 新增：停靠模式

面板可以不再是浮层 —— 标题栏「浮层 / 停靠」一键切换，停靠时是 DSH 主区的整页，侧栏走官方图标行。

| 停靠模式（整页贴合主区） |
|---|
| ![停靠模式](screenshots/18-dock.png) |

### 1.1.7 新增：生成阅历

历史不再只是缩略图 —— 每条都带着当时的参数，点开就能回到现场。

| 历史动作条 | A/B 对比 |
|---|---|
| ![历史动作条](screenshots/16-history-actions.png) | ![A/B 对比](screenshots/17-compare.png) |

| ⚙ 设置 |
|---|
| ![⚙ 设置](screenshots/15-settings.png) |
## 核心特性

- **📦 本地生图一键准备（1.9，实验性功能）** — 设置页选档位一键装 ComfyUI（Windows 官方便携版；Linux / 容器版独立 Python + PyTorch），模型走国内源；极空间容器版 DSH + CPU 档实测，未来会增加更多本地大模型
- **🖥 本地生图（1.8，实验性功能）** — 接本机 / 局域网 / 仙宫云 ComfyUI：模型自动出现在生图页（本地 · 模型名），文生图 / 图生图
- **🧑‍🎤 角色卡（1.7）** — 人物提示词 + 参考图存成卡片，生图 / 生视频页一键套用（追加提示词 + 并入参考图）
- **📚 创作台导出 EPUB（1.7）** — 长篇按章 / 短篇按小节打包电子书，写到 `项目/导出/` 并下载（封面 / 目录 / 作者）
- **🎞 GIF 增强（1.7）** — 可选最长边与帧率；素材库视频弹层直接截取一段成循环 GIF
- **🧭 DSH 0.4 侧栏入口（1.7）** — 新建会话行与会话区标题栏快捷打开影视工具，侧栏入口显示生成队列计数
- **⚖️ 多模型同屏 PK（1.6）** — 生图页勾选 2–4 个图片模型，同提示词/同种子各出 1 张并排对比，单模型失败不拖累其余
- **🔗 视频链接解析（1.6）** — 视频解析 / VPT 支持 B 站 / YouTube 等链接（yt-dlp 下载到本机后再解析）
- **🎞 素材库合成 GIF（1.6）** — 产物库勾选多张图片一键生成循环 GIF（本地 ffmpeg，免费）
- **🔍 全屏图片查看器（1.5）** — 点大图 / 双击历史缩略图打开：滚轮锚点缩放、双指捏合、拖动平移、双击复位、←/→ 切换、Esc 关闭；产物库同样可用
- **📱 手机 / 窄屏适配（1.5）** — ≤720px 面板全屏、展示区与参数区上下单列、标题栏精简、按钮触摸区 40px
- **🎨 文生图** — Image 2.5 Flash，支持 1K-4K 尺寸，免费
- **✨ 质量评分（1.3）** — 批量出图后一键评分子比、自动挑最佳；可看美学分与人脸一致性（vision API）
- **📐 一版多裁 / 插帧 / 超分（1.3）** — 成片一键裁 8 个平台尺寸、minterpolate 插帧 60fps、Real-ESRGAN 超分（可选组件，本机无 GPU 时如实提示）
- **📤 多平台投稿包（1.3）** — 封面 ×2 + 各平台标题/简介/标签，一键产出 `publish-copy.json` 与 `publish-copy.txt`
- **🌐 界面双语（1.3）** — 跟随 DSH 语言设置（中文 / English）
- **🖼 图生图** — 风格迁移、场景变换、多图合成
- **🎬 文生视频** — Video 2.5 Flash，4-12 秒，免费
- **📹 图生视频** — 首帧控制、多模态参考
- **🎬 背景视频**（新）— 上传原声/文稿 → 自动分幕（33 幕）→ 角色定妆与锚图 → 分镜与联系表 → 出片验收
- **🎵 MTV**（新）— 音乐 + 形象，走「谱曲 → 设计 → 分镜 → 视频 → 合成」五步生成整支 MV
- **📖 小说工具**（新）— 长篇小说一键按集拆分；写出的稿子可一键**去 AI 味**
- **🧰 多能宝箱**（新）— 视频链接下载（vidbee）+ 文本转语音（TTS）
- **🎬 视频解析**（新）— 视频切场景、抽关键帧，据此生成可复用的画面提示词（VPT）
- **📱 公众号**（新）— 面板内写文章存草稿；**AppID / AppSecret 配置入口**（凭据存本机，Secret 不回传明文）
- **📖 短剧流水线** — 剧本导入 → 分镜 → 逐镜头真实生成 → **自动合成成片**（可烧中文字幕）
- **🎙 数字人口播** — 文稿自动分段 → TTS 配音 → 画面 → 字幕 → 成片
  - 三种画面模式：静态形象图 / 视频素材 / AI 生成画面
  - AI 模式支持**逐段生成画面**（每段台词配一段画面，更贴合内容）
- **🕸 无限画布** — 节点化编排（文本/图片/视频），缩放拖拽、连线传参考图、逐节点真实生成，自动保存
- **📕 小说封面** — 上传 TXT/DOCX 自动提取书名/作者/简介，一键生成 3:4 标准封面
- **✨ 提示词专家** — 中文想法一键扩写成专业中英文提示词
- **✍️ 创作台** — 把 Oh Story 的创作流程搬进面板：选工作区 → 一键建项目（长篇/短篇）→
  **创作流程逐步引导**（总纲 / 世界观 / 正文…，每步显示文件是否已写、自动标出下一步）→
  文件树与编辑器 → **从面板发起创作任务**（写下一章 / 拆文 / 去 AI 味）。
  - 写完后**不用切到对话框**：面板每 3 秒自己检查目标文件，直接显示「正在生成 → ✅ 已完成」
  - 章节步骤是**动态**的：写完一章，按钮自动变成「✍️ 写下一章」，可以一直往下续
- **🧩 模型清单（已并入设置页）** — 设置页直接列出**全部可用模型与数量**：文本 8 个 · 图像 6 个 · 视频 6 个；每行标注**厂商**与「**内置 / 需 Key**」「**免费 / 按量**」，并可增删自定义 API 兼容模型
- **🕘 生成历史** — 最近 24 条生成结果的缩略图走马灯，刷新页面、重启浏览器都不丢
- **🎚 面板尺寸三档** — 标题栏 🪟 按钮循环切换 **紧凑 / 标准 / 全屏**，选择写进 localStorage
- **📚 Oh Story 创作技能（宿主半）** — 原 `@oh-story/dsh` 的**宿主半**（技能 + 工具）静态并入本包，不再是独立插件行；技能在会话里直接可用。**面板侧的「✦ 创作套件」页签已撤销**（功能不完善），不再占用面板空间：
  - **小说 / 短剧 / 游戏 / 视频** 四个板块，直接读写当前 DSH 会话工作区里的项目文件
  - **短剧 11 技能**：`short-drama` 路由 + develop / write / assets / image-prompts / storyboard / video-prompts / produce / edit / review / novel-analyze
  - **网文 13 技能**：`story` 路由 + long/short 拆文与写作、封面、去 AI 味、导入、审查、扫榜
  - **视频解说 6 技能**：understanding / script / cut / voiceover / assemble / recap
  - **小说改游戏 7 技能**：novel-to-game 及 analyze / concept / world-design / art-direction / build / qa
  - 另含 `oh_story_role`、`oh_story_production`、`oh_story_bundled_reference` 三个工具


## 与 Oh Story 的合并方式（v0.6.0）

合并不是把两份代码混着改，而是**两个 half 各自保持原样、在入口处组合**：

```
lib/host-entry.js   ← build.mjs 生成：agnes 宿主半 + vendor/oh-story 宿主半，apply() 依次调用，
                       inject 取并集（webServer/systemPrompt/credentials + skills/subagents/tools/typert）
lib/index.js        ← tsdown 产物，Agnes 宿主半本身，未改动
lib/client.js       ← build.mjs 生成：同一个文件里两个 __ModuleLoader__ 注册
                       （dsh-agnes-studio 与私有的 dsh-agnes-studio/oh-story），
                       Agnes 工厂用 require() 取到对方工厂并组合 apply()/inject
vendor/oh-story/    ← 上游 ~23MB 原样存放（index.js/client.js/四套技能与角色树），
                       Oh Story 靠自身目录解析技能根，所以必须整树同放
```

两处设计上的取舍：

1. **宿主半没有塞进 `src/index.ts`**：两边都导出 `name`/`apply`，且 vendored 文件必须与其自身目录保持相对关系（技能根 = `dirname(import.meta.url)/<pack>/skills`）。因此新增一个 `lib/host-entry.js` 作为 `main`。
2. **客户端注册用私有 id**：DSH 把全部插件的客户端 bundle 拼成一个 combo 脚本，模块系统禁止重复注册同一 id。若某个 profile 尚未重启、仍把 `@oh-story/dsh` 当独立行加载，原样注册会直接冲突。用 `dsh-agnes-studio/oh-story` 这个私有 id 后，两种 profile 都能正常启动。

> 宿主半改动需要**重启 DSH** 才生效；客户端半刷新页面即可。
> 已并入的实例请把 `@oh-story/dsh` 从 profile 的 `dsh.profile.bundles` 与 `dependencies` 中移除，避免技能重复注册。


## 兼容性

| 项目 | 要求 |
|---|---|
| **DSH 版本** | **0.4.0-rc.2（本机实测运行）**；CI 覆盖 `0.4.0-rc.2` 的宿主侧兼容检查（真实 WebServer 挂载 + `apply()`）；声明范围 `^0.4.0-rc.2`（`engines.dsh`） |
| 官方包范围 | `dsh-host-webserver`：`^0.4.0-rc.2`（`dsh-client-runtime` 已从 DSH 移除，客户端上下文类型改用 `@deepseek-ai/cordis` 的 `Context`） |
| Cordis | `^4.0.1` |
| 客户端注入 | ui-conversation / ui-layout / ui-tool（缺一不可） |
| 平台 | web（桌面版与 `dsh web` 均可） |
| 本机依赖 | ffmpeg + ffprobe、任一 CJK 字体；口播另需 `MIMO_API_KEY` |
| CI | GitHub Actions：`ubuntu-latest` / `windows-latest`（Node 22）构建 + 跨平台冒烟；`0.4.0-rc.2` 宿主侧兼容矩阵 |

> 宿主半改动需**重启 DSH**；客户端半刷新页面即可。

## 环境依赖

短剧合成与口播需要本机具备：

| 依赖 | 用途 | 缺失时 |
|---|---|---|
| **ffmpeg + ffprobe** | 视频拼接、字幕烧录、音画合成 | 面板顶部提示安装方法；可设 `AGNES_FFMPEG` 指定路径 |
| **中文字体** | 烧录中文字幕 | 明确报错（不会静默输出豆腐块）；可设 `AGNES_SUBTITLE_FONT` |
| **MIMO_API_KEY** | 口播 TTS 配音 | 口播页提示配置（凭据 `MIMO_API_KEY` 或同名环境变量） |

安装 ffmpeg：
```bash
# Linux
apt-get install -y ffmpeg fonts-wqy-zenhei
# macOS
brew install ffmpeg && brew install --cask font-noto-sans-cjk-sc
# Windows: 安装 ffmpeg 加入 PATH（或设 AGNES_FFMPEG），系统自带微软雅黑即可
```

## 数据目录与卸载

插件配置（`model-config.json`）与全部产物（短剧 / 口播 / 背景视频 / 产物库等）都放在同一个数据根下，按以下顺序解析（1.4.0 起）：

1. `DSH_AGNES_STUDIO_DATA`（测试 / 多实例显式覆盖）
2. `$DSH_PROFILE_DIR/agnes-studio`
3. `$DSH_HOME/agnes-studio`
4. `~/.dsh-agnes-studio`
5. 以上都不可用时才回落系统临时目录（`/tmp/dsh-agnes-studio`）

1.4.0 已把默认数据根从 `/tmp/dsh-agnes-studio` 迁出：首次使用新目录且旧目录有内容时，会自动递归复制到新目录并写迁移标记（幂等）；**旧目录保留、不删除**，确认新目录正常后可手动清理。设置页会显示当前数据目录与占用。

卸载：`dsh plugin --profile web remove dsh-agnes-studio` → 重启 DSH → 刷新页面。卸载**不会**自动删除数据根，需要彻底清理时请手动删除上面解析到的 `agnes-studio` 目录（常见为 `$DSH_PROFILE_DIR/agnes-studio` 或 `$DSH_HOME/agnes-studio`；旧的 `/tmp/dsh-agnes-studio` 如仍在也可一起删）。画布节点等浏览器端数据存在 localStorage，清站点数据即可。

## 技术亮点

- **不堵对话框** — 使用 `shell.overlay` 浮层，对话框完全可用
- **API Key 安全** — 走 Host 端代理，浏览器不暴露 Key
- **真实可用性验证** — 生图/生视频/拼接/TTS/字幕全部有端到端实测脚本
- **字幕按真实像素排版** — 用 ASS + `PlayResY` 声明分辨率，字号/边距不受 libass 默认 288 行缩放影响
- **拼接自动归一化** — 镜头分辨率或帧率不一致时逐个归一化再拼，避免时间轴错乱


## 手动安装（旧版 profile）

没有 `dsh plugin` 命中的环境里，按 profile 手工装（这也是本仓库长期实测的路径）：

```bash
cd /dsh/profiles/web
npm install dsh-agnes-studio
# 编辑 package.json 的 dsh.profile.bundles 添加 "dsh-agnes-studio"
# 编辑 package.json 的 dependencies 添加 "dsh-agnes-studio": "^1.1.0"（按 npm 上的最新版本填）
# 若 profile 里还有 "@oh-story/dsh"：从 bundles 和 dependencies 中移除（能力已并入），否则技能会重复注册
# 重启 DSH 容器
```

也可以从源码目录安装：`npm install /path/to/dsh-agnes-studio`（换成你自己的克隆路径）。

## 首次使用：获取 Agnes API Key

1. 打开 <https://platform.agnes-ai.cn> 注册 / 登录（免费）
2. 在控制台「API Keys」创建密钥，复制 `sk-` 开头的那串
3. 填到本机（任选一种）：
   - 在 DSH 主目录的 `.env` 写入 `AGNES_API_KEY=sk-...`（主目录即 `echo $DSH_HOME`，默认 `~/.dsh`）
   - 或设为同名系统环境变量 `AGNES_API_KEY`（已存在的环境变量优先，`.env` 不会覆盖它）
   - 或写进 DSH 凭据文件 `.credentials.yaml`，ref 名同样用 `AGNES_API_KEY`

> 名字必须是 `AGNES_API_KEY` 这种**下划线**形态。DSH 凭据的 ref 只接受 `[A-Za-z_][A-Za-z0-9_]*`，带连字符的名字（如 `agnes-api-key`）不但存不进去，写进 `.credentials.yaml` 还会让整份文件解析失败，连带影响其它插件。环境变量只在 DSH 启动时读取一次，改完需完全重启 DSH 进程。

面板首屏会显示同样的指引；Key 只由宿主进程读取，浏览器不会接触。

## 故障排查：面板读不到 Key / 生图失败

把 [`docs/agnes-key-troubleshooting.md`](docs/agnes-key-troubleshooting.md) 里的整段提示词发给 DSH 助手，它会自行检查 `.env`、调用 `/agnes-studio/api/status` 确认状态、写入 Key，并告诉你何时重启。

典型原因：

| 现象 | 原因 | 处理 |
|---|---|---|
| 面板显示未配置，但 `.env` 里已经写了 | 未重启 DSH，或变量名不是 `AGNES_API_KEY` | 完全重启；核对变量名一字不差 |
| 同上，且改 `.env` 后仍无效 | `.env` 不在 `$DSH_HOME` 或启动目录，或系统里已有同名旧变量 | 放到 `$DSH_HOME/.env`；清除更高优先级的同名变量 |
| 401 | Key 无效或过期 | 到控制台重新创建 |
| 404 / 请求打到了错误域名 | 配置的是中转 / 自建端点（插件端点写死为官方地址） | 改用官方端点，或等插件支持自定义端点 |
| 模型下拉里没有想用的模型 | 插件模型表是静态的，不读取 DSH 的 provider 配置 | 等插件更新 |

## 使用

1. 侧边栏点击「🎬 泡泡猫的影视工具」
2. **生图 / 生视频**：输入提示词（或点「试试：」下的示例一键填入），选模型与尺寸，点击生成
3. **短剧**：剧本导入 → 生成分镜 → 「一键生成全部镜头」→「合成成片」（可选烧字幕）→ 下载
4. **口播**：切到「🎙 口播」→ 输入文稿 → 选形象图 → 开始生成 → 预览/下载
5. **画布**：切到「🕸 画布」→ 拖空白平移、滚轮缩放、节点右圆点拖到左圆点连线（图片节点连到视频节点即作为参考图）→ 节点上直接生成
6. **封面**：切到「📕 封面」→ 上传 TXT/DOCX 或手填书名 → 选风格 → 生成封面
7. **提示词**：切到「✨ 提示词」→ 选专家类型 → 中文想法 → 生成中英文提示词
8. **创作台**：切到「✍️ 创作台」→ 选工作区 → 输入名字建项目 → 照流程逐步点「✨ 生成」→ 点「🔄 刷新进度」看结果
9. **转提示词**：切到「🔁 转提示词」→ 上传图片或视频 → 选 Target（通用 / Veo / 可灵 / Wan / Midjourney / FLUX 等）→ 得到可复用的提示词
10. **设置**：切到「⚙ 设置」→ 各厂商 Key 与 Base URL、自定义模型、按用途的默认模型、DSH 已配置模型；模型清单已并入这一页
11. 关闭：标题栏 ✕、Esc，或再次点击侧边栏入口

> **底部导航**：常驻 7 个（生图 / 生视频 / 短剧 / 口播 / 画布 / 产物库 / 设置）+「更多」浮层（角色卡 / 创作台 / 背景视频 / MTV / 小说工具 / 多能宝箱 / 视频解析 / 公众号 / 封面 / 提示词 / 转提示词），共 18 个入口。
> **标题栏 🪟** 切换面板尺寸；**生图/生视频右侧参数栏**可点「⇥ 收起参数」让预览占满。

> ⚠️ 改动了插件**宿主半**（`lib/index.js`）后需**重启 DSH** 才生效；只改客户端刷新页面即可。
> 画布状态保存在浏览器 localStorage，无需后端。
