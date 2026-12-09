# 更新日志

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
