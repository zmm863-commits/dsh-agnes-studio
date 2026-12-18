# 泡泡猫的影视工具

一个 DSH 侧边栏插件：把「生图 → 生视频 → 短剧 / 口播 / 封面 / 提示词」这条创作流水线放进同一个浮层面板，并全量并入 Oh Story 的短剧、网文、视频解说、小说改游戏技能集。

**先说清楚一件事**：插件包里**不含任何 API Key**。包内只有模型清单与厂商端点，Key 由你在对应厂商申请后，写进面板的模型配置、DSH 凭据或本机 `.env`，由宿主进程读取；浏览器不会拿到 Key。

- 需要 DSH `^0.3.0-rc.2`（本机运行环境 `0.3.0-rc.2` 实测；CI 覆盖 `0.3.0-rc.2` / `0.3.0-rc.3` / `0.3.0-rc.4` 的宿主侧兼容检查）。
- 部分页签依赖本机 `ffmpeg` / `ffprobe` 与中文字体（短剧合成、字幕烧录、口播），缺了会明确报错。

---

## 三步上手

### 1. 装

```bash
dsh plugin --profile web add dsh-agnes-studio
```

`dsh plugin` 会在 profile 目录里装包，并维护 `dsh.profile.bundles` 里的 `dsh-agnes-studio` 一行。装完**重启 DSH**（宿主半有变），再刷新浏览器页面。

旧版手工方式（本仓库 README「手动安装」一节的实测写法，在没有 `dsh plugin` 的环境下仍可用）：

```bash
cd /dsh/profiles/web
npm install dsh-agnes-studio
# 然后自己把 "dsh-agnes-studio" 加进 package.json 的 dsh.profile.bundles
# 若 profile 里还留着 "@oh-story/dsh"：从 bundles 与 dependencies 里移除（能力已并入，否则技能重复注册）
```

### 2. 配 Key

至少要配 **一个** 厂商的 Key，否则模型下拉全是灰的。变量名是「厂商名大写 + `_API_KEY`」，三种填法任选其一（优先级从高到低）：

1. 面板 →「设置」→ 厂商密钥：直接填、保存、点「测试」。落盘到数据目录的 `model-config.json`（`DSH_AGNES_STUDIO_CONFIG` 可改路径），**填完立刻生效，不用重启**。
2. DSH 设置页 / 凭据：`AGNES_API_KEY`、`DEEPSEEK_API_KEY`、`QWEN_API_KEY`、`DOUBAO_API_KEY`、`MINIMAX_API_KEY`。
3. 本机 `.env`（`$DSH_HOME/.env` 或启动目录下的 `.env`），写法同上。**`.env` 只在 DSH 启动时读一次**，改完必须完整重启进程。

配置与所有产物都在同一个数据根下，按 `DSH_AGNES_STUDIO_DATA` → `$DSH_PROFILE_DIR/agnes-studio` → `$DSH_HOME/agnes-studio` → `~/.dsh-agnes-studio` 的顺序解析（都不可用时才回落 `/tmp/dsh-agnes-studio`）。1.4.0 起默认数据根已从 `/tmp/dsh-agnes-studio` 迁出：首次启动会自动复制旧数据并写迁移标记，**旧目录保留不删除**；设置页会显示当前数据目录与占用。

各家 Key 的申请入口见下一节；连不上时看文末「失败处置」。

### 3. 验证成功了没有

1. 侧边栏点「🎬 泡泡猫的影视工具」，面板应以浮层打开、对话框仍可用。
2. 进「设置」→「默认模型（按用途）」，顶部写着 `可选模型：可用 N 个、未配置 Key M 个（已置灰）`。
3. 点「刷新模型列表」：配好的厂商会让 M 变小、N 变大。
4. 切到「生图」，输入一句话生成一张图 —— 出图即代表「Key → 宿主代理 → 厂商端点」整条链路通了。视频、短剧、口播都复用同一条链路。

---

## 页签一览

底部导航共 **17 个入口**：常驻 7 个 +「更多」浮层，其中 **16 个功能页 + 1 个设置页**。

| 页签 | 一句话 |
|---|---|
| 🎨 生图 | 文生图 / 图生图 / 多图合成，可选 1K–4K 尺寸。 |
| 🎬 生视频 | 文生视频与图生视频（首帧控制、多模态参考），4–12 秒。 |
| ✍️ 创作台 | 把 Oh Story 的「建工作区 → 建项目 → 按步创作」做成图形界面：识别已有项目、标出下一步、把带上下文的提示词发进当前会话。 |
| 📖 短剧 | 剧本导入 → 生成分镜 → 逐镜头真实生成 → 一键合成成片（可烧中文字幕）。 |
| 🎬 背景视频 | 上传原声或文稿 → 自动分幕 → 角色定妆与锚图 → 分镜与联系表 → 出片验收。 |
| 🎵 MTV | 音乐 + 形象，走「谱曲 → 设计 → 分镜 → 视频 → 合成」五步生成整支 MV。 |
| 📖 小说工具 | 长篇小说按集拆分，拆出来的稿子可接去 AI 味等后续流程。 |
| 🧰 多能宝箱 | 视频链接下载（vidbee）+ 文本转语音（TTS）两件小工具。 |
| 🎬 视频解析 | 视频切场景、抽关键帧，据此生成可复用的画面提示词。 |
| 📱 公众号 | 在面板里写文章、存草稿；AppID / AppSecret 存本机，Secret 不回传明文。 |
| 🕸 画布 | 节点式画布：拖拽平移、滚轮缩放、连线；图片节点连到视频节点即作为参考图。 |
| 🎙 口播 | 文稿自动分段 → TTS 配音 → 画面 → 字幕 → 成片（需 `MIMO_API_KEY`）。 |
| 📕 封面 | 上传 TXT/DOCX 或手填书名，选风格后生成带书名与署名的封面。 |
| ✨ 提示词 | 选专家类型，把中文想法扩写成中英文提示词。 |
| 🔁 转提示词 | 上传图片或视频，逆推出可直接用于其它生成模型的提示词（可指定 Target：Veo / 可灵 / Wan / Midjourney / FLUX 等）。 |
| 🗂 产物库 | 跨页汇总生成的图 / 视频 / 字幕 / 文案，可按标签、备注、来源检索，带智能集合与体积看板。 |
| ⚙ 设置 | 厂商 Key 与端点、自定义模型、按用途的默认模型、DSH 已配置模型的只读展示。 |

> 底部导航：常驻 7 个（生图 / 生视频 / 短剧 / 口播 / 画布 / 产物库 / 设置）+「更多」浮层（创作台 / 背景视频 / MTV / 小说工具 / 多能宝箱 / 视频解析 / 公众号 / 封面 / 提示词 / 转提示词）。标题栏 🪟 切换面板尺寸，✕ / Esc 关闭。

---

## 各厂商 Key 从哪来

| 厂商 | 变量名 | 去哪申请 | 备注 |
|---|---|---|---|
| Agnes | `AGNES_API_KEY` | <https://platform.agnes-ai.cn> 注册后在控制台创建 | 图 / 视频有免费额度；2.5 与 3.0 同属 Agnes 平台，共用一个 Key |
| DeepSeek | `DEEPSEEK_API_KEY` | DeepSeek 开放平台 `platform.deepseek.com` → API keys | 文本模型 |
| Qwen（阿里云百炼） | `QWEN_API_KEY` | 阿里云百炼控制台 `bailian.console.aliyun.com` | 兼容 OpenAI 协议 |
| 豆包 Doubao（火山方舟） | `DOUBAO_API_KEY` | 火山方舟控制台 `console.volcengine.com/ark` | 需先在方舟里开通对应模型 |
| MiniMax | `MINIMAX_API_KEY` | MiniMax 开放平台 `platform.minimaxi.com` | — |
| Ollama | 不需要 Key | 本机跑着 `11434` 端口即可 | 面板里直接可用 |
| MiMo（仅口播 TTS） | `MIMO_API_KEY` | 从小米 MiMo 平台自行申请 | 面板厂商列表暂不含它，用 DSH 凭据 / `.env` 配；插件不内置 Key |

端点默认取官方地址（`src/vendors.ts`）；要接中转 / 自建端点，两种方式：「设置 → 厂商密钥」里改该厂商的 Base URL，或「设置 → 自定义模型」新增一个带自己 baseUrl 与 Key 的模型。

---

## 失败处置说明

社区清单里的四项证据（安装、故障隔离、热重载、卸载）目前都标为「证据待补」，没有可公开的录制链接。下面是按当前代码与实测整理的恢复步骤，出问题时按下面的顺序走，比找证据快。

- **装完点不开 / 侧边栏没有入口**：先确认 profile 的 `dsh.profile.bundles` 里有 `dsh-agnes-studio`，再重启 DSH。历史上「装好了但点不开」多半是客户端注入的服务名与 DSH 版本不匹配（Cordis 在依赖服务缺失时不执行 `apply()`，也不报错），v1.1.3 起已改为按需取服务并降级；若仍无入口，看浏览器控制台是否有 `dsh-agnes-studio` 开头的告警。
- **设置页提示接口未就绪（404 / not ready）**：宿主半没重启。插件改了 `lib/` 下宿主代码必须重启 DSH；只改客户端刷新页面即可。
- **所有厂商都显示「未配置」**：按顺序核对 —— 变量名是否 `厂商大写_API_KEY`（下划线，不能带连字符）；`.env` 是否在 `$DSH_HOME` 或启动目录；系统里是否有更高优先级的同名旧变量；改完是否完整重启。面板里直接填 Key 的那条路不需要重启，先试它来区分「Key 本身没用」还是「读取路径没生效」。
- **单个模型报 401 / 404**：401 多是 Key 无效或过期（回控制台重建）；404 多是端点或模型名不对：插件默认请求各家官方端点，走中转时要在「设置 → 厂商密钥」里把该厂商的 Base URL 一起改掉。
- **跑到一半失败（短剧 / 背景视频 / MTV / 口播）**：任务状态在面板里保留，可只重跑失败的那个镜头或那一步，不必整片从头；缺 ffmpeg 或中文字体时面板会直接说明缺哪一项，而不是输出坏片。
- **卸载与回滚**：`dsh plugin --profile web remove dsh-agnes-studio`（同时移除依赖与层）→ 重启 DSH → 刷新页面。卸载**不会**自动删除数据目录：配置（`model-config.json`）与全部产物仍留在数据根（常见为 `$DSH_PROFILE_DIR/agnes-studio` 或 `$DSH_HOME/agnes-studio`，未设宿主变量时 `~/.dsh-agnes-studio`），确认不需要后手动删除该 `agnes-studio` 目录即可；1.4.0 迁移前的旧目录 `/tmp/dsh-agnes-studio` 如仍在也可一起删除。想保留安装、只清配置：删掉数据目录下的 `model-config.json`（或其 `DSH_AGNES_STUDIO_CONFIG` 指向的文件）即复位厂商 Key 与自定义模型；画布节点存在浏览器 localStorage，清站点数据即可。

更细的排查提示词见同目录的 [agnes-key-troubleshooting.md](agnes-key-troubleshooting.md)（可以直接整段贴给 DSH 助手，让它自己检查并修）。
