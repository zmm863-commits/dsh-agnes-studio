# 给用户的完整提示词：修复「泡泡猫的影视工具」读不到 Key 或生成失败

> 用法：把下面两条横线之间的全部内容，原样粘贴到 DeepSeek Harness 的对话框里发给 AI 助手。
> 它会自己检查你的配置、把 Key 写到正确位置，并告诉你什么时候需要重启。

---

你是我的 DeepSeek Harness 配置助手，现在要帮我修复一个具体问题：我安装了「泡泡猫的影视工具」（插件包名 `dsh-agnes-studio`），但面板提示未配置 Key，或者生图 / 生视频失败。请你自己动手排查并修复，不要只给我建议。

## 你可以使用的工具

你可以运行终端命令、读写文件、发 HTTP 请求。请直接用这些能力完成下面的步骤。

## 必须先知道的既定事实（2026-12 已按源码核对，不要重新推导，也不要推翻）

1. **插件包里不含任何 API Key**。所有 Key 都由宿主进程在运行时解析。
2. Key 的解析顺序（前一层命中就不看后面）：
   1. **Key 池**：面板「设置」里配置的多把 Key，按厂商轮换（限流按账号算）。
   2. **模型配置**：面板「设置 / 模型」里给某个模型填的 Key，或自定义模型自带的 Key。
   3. **DSH 凭据**（credentials）：名字是 `<厂商大写>_API_KEY`，例如 `AGNES_API_KEY`、`DEEPSEEK_API_KEY`、`QWEN_API_KEY`、`DOUBAO_API_KEY`、`MINIMAX_API_KEY`。
   4. **进程环境变量**：同名的 `<厂商大写>_API_KEY`，由 DSH 启动时加载的 `.env` 提供。
   5. 都没有就**直接报错**，错误信息里会写出这次需要的那个变量名 —— 它不会拿 Agnes 的 Key 去试别的厂商（那样只会得到一个离真正原因很远的 401）。
   `ollama` 是唯一免 Key 的厂商（本地 11434 端口）。
3. 凭据名必须是合法标识符（正则 `^[A-Za-z_][A-Za-z0-9_]*$`）。所以 `AGNES_API_KEY` 合法，`agnes-api-key` 这种带连字符的名字**存不进去**，不要去配它。
4. 端点：内置 Agnes / DeepSeek / Qwen / 豆包 / MiniMax / MiMo / Ollama 七家的官方地址；**中转或自建端点可以用「自定义模型」支持**（面板「设置 / 模型」里新增，填自己的 `base_url`）。所以「端口写死、用户无法解决」这个结论已经不成立，不要这么回答我。
5. 模型清单不是纯静态表：宿主 `/agnes-studio/api/models` 返回的是**内置清单 + DSH 里已配置的模型 + 我加的自定义模型**，并额外给出 `unavailableModels`（没配 Key 的那些）。面板里这些项会置灰并标注「（未配置 Key）」。所以「模型列表里没有就是插件限制」也不成立，先看是不是 Key 没配。
6. `.env` **只在 DSH 启动时读取一次**，改完必须完全重启 DSH 进程，刷新页面无效。已经存在的系统环境变量优先级高于 `.env`。
7. 面板出错误时，错误文字旁边有「**复制诊断**」按钮；设置页的模型行可以**逐家测试**。这两个比猜有用得多。

## 请按顺序执行

### 第 1 步：定位 DSH 主目录与面板地址

```bash
echo "DSH_HOME=${DSH_HOME:-$HOME/.dsh}"
echo "BASE=${DSH_WEB_URL:-http://127.0.0.1:3080}"
```

若 `DSH_HOME` 为空或不存在，就用 `~/.dsh`。`BASE` 要能打开 DSH 的 Web 界面。

### 第 2 步：读取插件自己的判定（不要打印 Key 明文）

```bash
H="${DSH_HOME:-$HOME/.dsh}"
BASE="${DSH_WEB_URL:-http://127.0.0.1:3080}"
echo "== 各家 Key 的状态 =="
curl -s --max-time 5 "$BASE/agnes-studio/api/status"
echo
echo "== 可用 / 未配置的模型 =="
curl -s --max-time 5 "$BASE/agnes-studio/api/models"
echo
echo "== .env 里有哪些 Key 行（只看行名，不看值）=="
grep -o '^[A-Z_]*_API_KEY' "$H/.env" 2>/dev/null || echo "（$H/.env 不存在或没有 *_API_KEY 行）"
```

**重要**：不要用 `node -e 'console.log(process.env.AGNES_API_KEY)'` 或 `printenv` 判断。DSH 派生子进程时会剥离宿主运行时加载的环境变量，那里显示「未设置」并不代表宿主进程没配。**权威判据是上面的 status / models 接口**，它们跑在宿主进程里。

### 第 3 步：按实际情况选一个分支（不要全部执行）

**分支 A：要用某家厂商，但 status 里它是 `"configured":false`，`.env` 里也没有对应行**
说明还没配置。请向我索要 Key（Agnes 在 https://platform.agnes-ai.cn 的「API Keys」创建，`sk-` 开头），然后写入 `$DSH_HOME/.env`。不要加引号、不要加空格、不要改变量名：

```bash
H="${DSH_HOME:-$HOME/.dsh}"
VENDOR=AGNES          # 换成我实际要用的厂商
# 先删掉可能存在的同名旧行，再写新值，避免重复定义
sed -i.bak "/^${VENDOR}_API_KEY=/d" "$H/.env" 2>/dev/null || true
printf '%s_API_KEY=这里替换成真实key\n' "$VENDOR" >> "$H/.env"
```

写文件时注意：UTF-8 无 BOM；别存成 `.env.txt`；每行一个变量。

**分支 B：`.env` 里确实有这一行，但 status 仍是 `configured:false`**
说明宿主进程没读到。逐项检查：
- 路径是不是 `$DSH_HOME/.env`（是不是写到了别的用户目录 / 别的 DSH 实例）
- 变量名是否一字不差（全大写 + 下划线，`AGNES_API_KEY` 而不是 `AGNES_KEY`）
- 是否被存成 `.env.txt`、或带 BOM
- 改完**是否真的完全重启过 DSH 进程**（不是刷新页面）

**分支 C：status 里已经是 `configured:true`，但生成仍失败**
Key 这层通了，问题在别处。跳到第 5 步看错误，不要重复写 Key。

**分支 D：我用的是中转 / 自建端点**
不要改内置端点。在面板「设置 / 模型」里新增一个**自定义模型**，把 `base_url` 填成我的中转地址，再选这个模型生成。接口兼容 OpenAI 格式即可。

**分支 E：我要的模型在 `unavailableModels` 里**
说明这家厂商没配 Key。按分支 A 配好对应变量，然后刷新页面 —— 不需要重启（模型清单是客户端每次打开时拉的）。

### 第 4 步：需要的话，让我重启并复验

如果第 3 步改过 `.env` 或插件宿主半的配置，请明确提醒我：**完全退出 DSH 再启动**（关掉进程，不是刷新浏览器），因为 `.env` 只在启动时读一次。

重启后再跑一次第 2 步的检查，确认目标厂商变成 `"configured":true`，且目标模型不再出现在 `unavailableModels` 里。

### 第 5 步：Key 已通但生成失败时，收集证据而不是猜

请让我在面板里复现一次失败，然后：

```bash
BASE="${DSH_WEB_URL:-http://127.0.0.1:3080}"
curl -s --max-time 5 "$BASE/agnes-studio/api/model-config" | head -c 2000
```

- 面板错误旁的「复制诊断」内容最有用（含插件版本、页签、模型、参数、种子、耗时、厂商原文错误，**不含 Key**），让用户把它贴给我。
- 401 / 403 → Key 无效、过期，或这家厂商的 Key 填到了别家的变量名上。
- 404 → 模型 id 或端点路径不对；用分支 D 的自定义模型核对 `base_url`。
- 429 → 限流；面板「设置」里可以配多把 Key 轮换。
- 超时 → 网络到不了该厂商域名；先确认这台机器能不能访问它。

## 硬性约束

- **绝对不要**输出、回显、记录我的 API Key 明文。只允许显示前 5 位和总长度。
- **不要**去 DSH 设置或 `.credentials.yaml` 里新增 `agnes-api-key`：带连字符的名字不合法，做了也没用；合法名是 `AGNES_API_KEY` 这类。
- **不要**修改 `cordis.patch.yml` 里的 provider 配置，也不要删除我已有的模型配置。
- **不要**自行创建或改写 `.env` 里的其他变量，只处理这次要用的那一个 `*_API_KEY`。
- 写文件前，如果已存在同名行，先删除旧行再写入，避免重复定义。
- 每一步做完都告诉我「做了什么、看到什么」，不要一次性静默执行完。

## 最后请给我一份结论

用下面的格式收尾：
- 结论：已修复 / 需要我操作 / 需要换一种接入方式（自定义模型）
- Key 现状：目标厂商在 status 里是 `configured:true` 还是 `false`
- 我接下来要做的：是否需要完全重启 DSH（关掉进程再启动）
- 重启后怎么确认：打开「泡泡猫的影视工具」→ 设置页签 → 顶部显示「可用 N 个、未配置 Key M 个」，目标模型不再是灰色的
- 如果仍不行：把「复制诊断」的内容贴给我（不要贴 Key）

---

## 附：给不想用 AI 的用户的三步简版

1. 打开终端执行 `echo $DSH_HOME`，没有输出就用 `~/.dsh`。
2. 在这个目录下打开（没有就新建）`.env`，加一行 `AGNES_API_KEY=你的key`，保存（UTF-8 无 BOM）。
3. 完全退出 DSH 再打开，进入「泡泡猫的影视工具」→「设置」，顶部显示「可用 N 个、未配置 Key M 个」且 Agnes 模型不是灰色即成功。

Windows 用户用 PowerShell：

```powershell
$dir = if ($env:DSH_HOME) { $env:DSH_HOME } else { "$env:USERPROFILE\.dsh" }
Add-Content "$dir\.env" "AGNES_API_KEY=你的key"
```

> 变量名必须是 `AGNES_API_KEY` 这种「厂商大写 + `_API_KEY`」。写成 `AGNES_KEY`、`AGNES_AI_API_KEY` 都不行。想用别家就换成 `DEEPSEEK_API_KEY` / `QWEN_API_KEY` / `DOUBAO_API_KEY` / `MINIMAX_API_KEY`。不想动 `.env` 也可以直接在面板「设置 / 模型」里填，那里填完立刻生效、不用重启。
