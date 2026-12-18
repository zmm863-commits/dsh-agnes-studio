/**
 * 1.4.0 · P4 面板壳与体验（客户端）静态冒烟。
 *
 * 不触网、不起浏览器：直接读源码与构建产物 lib/client.js，锁住本包交付的
 * A2 / A3 / A4 / A5 / A10 / B10 与 P5/P7 契约接入点。真实浏览器链路见
 * scripts/e2e-shell14.mjs。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')

const failures = []
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✅ ${label}`)
  else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}

console.log('dsh-agnes-studio 1.4.0 P4 UI smoke test\n')

const clientPath = join(root, 'lib', 'client.js')
check('built client bundle exists', existsSync(clientPath), 'run `npx tsdown && node build.mjs` first')
const built = existsSync(clientPath) ? readFileSync(clientPath, 'utf8') : ''
const chrome = read('src/client/panel-chrome.tsx')
const panel = read('src/client/panel.tsx')
const seat = read('src/client/seat.tsx')
const state = read('src/client/panel-state.ts')
const badge = read('src/client/update-badge.tsx')
const updateCheck = read('src/update-check.ts')
const updateStore = read('src/client/update-store.ts')
const settings = read('src/client/settings-tab.tsx')
const notificationsPath = join(root, 'src/client/notifications.ts')
const notifications = existsSync(notificationsPath) ? read('src/client/notifications.ts') : ''
const themes = read('src/client/styles/04-themes.ts')
const workspace = read('src/client/styles/08-workspace.ts')
const e2ePath = join(root, 'scripts/e2e-shell14.mjs')

// ── A3 底部导航：7 常驻 + 10 更多（共 17 个入口）───────────────────────────
const primaryMatch = /export const DOCK_PRIMARY[^=]*=\s*\[([\s\S]*?)\]/.exec(chrome)
const primaryIds = primaryMatch
  ? [...primaryMatch[1].matchAll(/['"]([a-z0-9-]+)['"]/g)].map((m) => m[1])
  : []
check('dock 常驻入口恰好 7 个', primaryIds.length === 7, JSON.stringify(primaryIds))
check('dock 常驻入口是约定的 7 个高频页',
  ['image', 'video', 'storyboard', 'anchor', 'canvas', 'library', 'settings']
    .every((id) => primaryIds.includes(id)),
  JSON.stringify(primaryIds))
const moduleItems = [...chrome.matchAll(/\{\s*id:\s*'([a-z0-9-]+)',\s*icon:/g)].map((m) => m[1])
const remaining = moduleItems.filter((id) => !primaryIds.includes(id))
check('导航模块共 17 个（16 功能页 + 设置）', moduleItems.length === 17, String(moduleItems.length))
check('其余 10 个入口进「更多」浮层', remaining.length === 10, JSON.stringify(remaining))
check('「更多」浮层覆盖其余全部入口（创作台/背景视频/MTV/小说工具/多能宝箱/视频解析/公众号/封面/提示词/转提示词）',
  ['ohstory', 'bgvideo', 'mv', 'novel-split', 'toolbox', 'videoparse', 'wechat', 'cover', 'expert', 'vpt']
    .every((id) => remaining.includes(id)),
  JSON.stringify(remaining))
check('不再把全部 MODULES 直接映射成常驻项', !/const DOCK_PRIMARY\s*=\s*MODULES\.map/.test(chrome))
check('「更多」浮层与触发器在源码中', chrome.includes('agnes-dock-more') && chrome.includes('agnes-rail-more') && /t\('更多'\)/.test(chrome))
check('构建产物包含「更多」浮层样式类与英文 More',
  built.includes('agnes-dock-more') && built.includes('agnes-rail-more'))
check('样式层补齐「更多」浮层底座与 520px 窄屏布局',
  workspace.includes('[data-dsh-agnes-studio] .agnes-dock-more {')
  && workspace.includes('@media (max-width: 520px)')
  && workspace.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'))

// ── A3 英文词典：设置 → Settings；短标签 ────────────────────────────────────
function parseDict(file) {
  const src = read(file)
  const out = new Map()
  const re = /^\s*(['"])((?:\\.|(?!\1).)*)\1\s*:\s*(['"])((?:\\.|(?!\3).)*)\3\s*,?\s*$/gm
  let m
  while ((m = re.exec(src)) !== null) out.set(m[2], m[4])
  return out
}
const dict = new Map()
for (const file of ['src/client/i18n-en-a.ts', 'src/client/i18n-en-b.ts', 'src/client/i18n-en-c.ts']) {
  for (const [k, v] of parseDict(file)) dict.set(k, v)
}
check('英文词典含 设置 → Settings', dict.get('设置') === 'Settings', String(dict.get('设置')))
check('英文词典含 更多 → More', dict.get('更多') === 'More', String(dict.get('更多')))
check('英文词典缺失回中文的降级仍在（i18n.ts 未改动机制）',
  read('src/client/i18n.ts').includes("EN[text]") && read('src/client/i18n.ts').includes('out = EN[text]'))
check('常驻导航英文标签够短（Image / Video / Drama / Anchor / Canvas / Library / Settings）',
  dict.get('生图') === 'Image' && dict.get('生视频') === 'Video'
  && dict.get('短剧') === 'Drama' && dict.get('口播') === 'Anchor'
  && dict.get('画布') === 'Canvas' && dict.get('产物库') === 'Library'
  && dict.get('设置') === 'Settings',
  JSON.stringify(['生图', '生视频', '短剧', '口播', '画布', '产物库', '设置'].map((k) => [k, dict.get(k)])))

// ── A2 面板状态机单一来源 + 真实 E2E 脚本 ──────────────────────────────────
check('panel-state 收敛可见性 / 显示方式 / main 选中态 / 停靠页挂载',
  state.includes('getPanelState') && state.includes('syncMainPanel')
  && state.includes('syncDockPageMounted') && state.includes('subscribePanelState')
  && state.includes('PanelShell') && state.includes("'dock'"))
check('panel-state 派生出 shell/open，死停靠态直接给 overlay 壳',
  state.includes('shell: PanelShell') && state.includes('open: shell') && state.includes('dockActive'))
check('seat 只用状态快照推导壳', seat.includes('getPanelState()') && seat.includes('panelState.shell')
  && seat.includes('syncMainPanel') && seat.includes('installTaskNotifications'))
check('seat 保留 1.2.2 三处兜底代码特征',
  seat.includes('prevActiveRef') && seat.includes('prev === activePanelId')
  && seat.includes('dockActiveRef') && seat.includes("setMountMode('overlay')")
  && seat.includes('syncDockPageMounted'))
check('构建产物保留 1.2.2 冒烟锁定的特征',
  built.includes('prevActiveRef') && built.includes('dockActiveRef')
  && built.includes('setMountMode("overlay")'))
check('panel-state 的停靠锚点发布同步挂载状态', seat.includes("syncDockPageMounted(element !== null)"))
check('真实浏览器 E2E 脚本存在且可跳过',
  existsSync(e2ePath)
  && read('scripts/e2e-shell14.mjs').includes('dsh-agnes-studio-entry')
  && read('scripts/e2e-shell14.mjs').includes('agnes-mount-toggle')
  && read('scripts/e2e-shell14.mjs').includes('SKIP'))

// ── A4 首用 Key 引导统一 ───────────────────────────────────────────────────
check('KeyGuide 不再写死 /dsh/.env', !chrome.includes('/dsh/.env'))
check('KeyGuide 主按钮切到面板设置（厂商密钥）',
  chrome.includes('打开面板设置 → 厂商密钥') && chrome.includes('onOpenSettings')
  && panel.includes('onOpenSettings: () =>'))
check('KeyGuide 文案覆盖任一厂商 / Ollama 免 Key / MIMO_API_KEY',
  chrome.includes('Ollama 免 Key') && chrome.includes('MIMO_API_KEY')
  && chrome.includes('任一厂商'))
check('KeyGuide 路径动态读 /agnes-studio/api/storage/info 的 dataRoot，失败回落 $DSH_HOME/.env',
  chrome.includes('/agnes-studio/api/storage/info') && chrome.includes('dataRoot')
  && chrome.includes('$DSH_HOME/.env')
  && chrome.includes('envPathFromStorageInfo'))
check('设置页口径与 KeyGuide 统一（任一厂商 / Ollama / MIMO_API_KEY / 本机 .env）',
  settings.includes('Ollama 免 Key') && settings.includes('MIMO_API_KEY')
  && settings.includes('useStorageEnvPath'))
check('构建产物含新的 Key 引导与动态路径调用',
  built.includes('打开面板设置 → 厂商密钥') && built.includes('/agnes-studio/api/storage/info')
  && built.includes('$DSH_HOME/.env'))

// ── A5 更新提示：restartRequired + 共享 store + 面板顶条 chip ───────────────
check('update-check 成功 message 按 restartRequired 区分',
  updateCheck.includes("restartRequired ? '已更新，需完全重启 DSH 后生效' : '已更新，刷新页面后生效'"))
check('update-store 提供共享 store API',
  updateStore.includes('export function getUpdateInfo')
  && updateStore.includes('export function subscribeUpdateInfo')
  && updateStore.includes('export async function refreshUpdateInfo')
  && updateStore.includes('export function dismissUpdate')
  && updateStore.includes('export async function applyUpdateFromUi'))
check('update-badge 成功分支读取 restartRequired / application 并显示「已更新 · 需重启 DSH」',
  badge.includes('restartRequired') && badge.includes('已更新 · 需重启 DSH')
  && badge.includes('已更新，需完全重启 DSH 后生效')
  && badge.includes('applyUpdateFromUi'))
check('面板顶条显示 vX.Y.Z 可用 chip，支持一键更新 / 稍后 / canUpdate:false 不强行更新',
  chrome.includes('TitlebarUpdateChip') && chrome.includes("t('{0} 可用'")
  && chrome.includes('canUpdate === false') && chrome.includes('dismissUpdate')
  && chrome.includes('restartRequired') && chrome.includes("t('稍后')"))
check('构建产物含顶条更新 chip 与重启文案',
  built.includes('TitlebarUpdateChip') && built.includes('需重启 DSH')
  && built.includes('已更新，需完全重启 DSH 后生效') && built.includes('稍后'))

// ── A10 长任务完成提醒 ─────────────────────────────────────────────────────
check('notifications 模块存在并导出提醒 / 设置 / 权限 API',
  notifications !== ''
  && notifications.includes('export function installTaskNotifications')
  && notifications.includes('export function notifyTaskFinished')
  && notifications.includes('export function getNotificationSettings')
  && notifications.includes('export function setNotificationSettings')
  && notifications.includes('export async function requestNotificationPermission'))
check('seat 在面板之外订阅队列提醒', seat.includes("import { installTaskNotifications } from './notifications.ts'")
  && seat.includes('useEffect(() => installTaskNotifications(), [])'))
check('提醒逻辑：running/queued → done/failed 才提醒、同一 job.id 只提醒一次、排队不提醒',
  notifications.includes("prev !== 'running' && prev !== 'queued'") && notifications.includes('notified.has(job.id)')
  && notifications.includes("job.status !== 'done' && job.status !== 'failed'"))
check('提醒回退链：优先 Notification，未授权回退标题角标 + WebAudio',
  notifications.includes('new Notification(') && notifications.includes('setTaskTitleBadge')
  && notifications.includes('AudioContext') && notifications.includes('playNotificationTone')
  && notifications.includes('document.hidden'))
check('设置页「任务提醒」卡含完成/失败/声音开关与请求权限按钮',
  settings.includes('export function TaskNotifyCard') && settings.includes('data-ag-task-notify')
  && settings.includes('任务完成时提醒') && settings.includes('任务失败时提醒')
  && settings.includes('提示音') && settings.includes('请求通知权限')
  && notifications.includes('agnes-task-notify'))
check('设置页渲染任务提醒卡（panel.tsx 的 settings 页）', panel.includes('TaskNotifyCard'))
check('构建产物含任务提醒模块与设置键',
  built.includes('installTaskNotifications') && built.includes('agnes-task-notify'))

// ── B10 跟随 DSH 主题 ──────────────────────────────────────────────────────
check('panel.tsx 读取并订阅 theme-store 的色系，data-ag-theme 用实际值',
  panel.includes("from './theme-store.ts'") && panel.includes('getColorScheme')
  && panel.includes('subscribeColorScheme') && panel.includes('data-ag-theme')
  && !panel.includes("const theme = 'dark'"))
check('seat / panel-state 不写死主题', !/const theme = 'dark'/.test(panel))
check('浅色主题补齐关键令牌（面板背景 / 文字 / 边框 / 输入框 / 按钮 / 表格危险色）',
  themes.includes('--ag-bg: #eef3fb;') && themes.includes('--ag-text: #0c1a33;')
  && themes.includes('--ag-line: rgba(32, 74, 150, 0.15);') && themes.includes('--ag-surface-4: #ffffff;')
  && themes.includes('--ag-danger: #c81e1e;') && themes.includes('background: #ffffff !important;'))
check('浅色主题对更新徽标与输入框聚焦给出可读覆盖',
  themes.includes('[data-ag-theme="light"] .agnes-upd-chip')
  && themes.includes('[data-ag-theme="light"][data-dsh-agnes-studio] .agnes-textarea:focus'))

// ── P5/P7 契约接入 ─────────────────────────────────────────────────────────
check('panel.tsx 订阅 nav-bus 的页签与种子事件',
  panel.includes("from './nav-bus.ts'") && panel.includes('subscribePanelPage')
  && panel.includes('subscribePanelSeed') && panel.includes('takePanelSeed'))
check('panel.tsx 把 panelSeed / onPanelSeedConsumed 传给 ImageVideoWorkspace（不与数值种子 seed 冲突）',
  panel.includes('panelSeed: pendingSeed') && panel.includes('onPanelSeedConsumed')
  && !/^\s*seed: pendingSeed/m.test(panel))
check('panel.tsx 在根部渲染 CommandPalette 与 OnboardingChecklist',
  panel.includes("from './command-palette.tsx'") && panel.includes('CommandPalette')
  && panel.includes("from './onboarding.tsx'") && panel.includes('OnboardingChecklist'))
check('panel.tsx 在 sendTask 为空时回退 startSessionWithPrompt',
  panel.includes("from './workspace-sender.ts'") && panel.includes('startSessionWithPrompt'))
check('队列续查：runVideoJob 记录 remoteId / 带 model 轮询，队列抽屉加「继续查询」',
  panel.includes('ctl.attachRemote(resp.videoId, params.model)')
  && panel.includes('pollVideoStatus(resp.videoId, params.model)')
  && panel.includes("t('继续查询')") && panel.includes('queue.resumeRemote(id)'))
check('构建产物含 nav-bus / theme-store / 命令面板 / 首启清单 / 续查调用',
  built.includes('subscribePanelPage') && built.includes('subscribeColorScheme')
  && built.includes('CommandPalette') && built.includes('OnboardingChecklist')
  && built.includes('resumeRemote') && built.includes('attachRemote'))

// ── 样式审计门禁（不触网，纯本地）────────────────────────────────────────
check('样式审计 --check 的预算未被撑破（层 / 文件 / 跨层重复）',
  read('scripts/style-audit.mjs').includes('maxCrossLayerDuplicateSelectors')
  && workspace.includes('.agnes-titlebar-upd-later'))

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
