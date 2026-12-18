/**
 * 1.4.0 · P7 生成工作区与产物库（客户端）静态 + 纯函数冒烟。
 *
 * 无第三方依赖、不触网、不起浏览器：
 *  - 读源码与构建产物 lib/client.js，锁住 P7 交付的 D1 / D2 / D3 / D4 / D5 /
 *    D7 / E1 UI 与 B8 / B9 使用点；
 *  - 用本仓库的 tsdown 把 batch-csv.tsx 临时打成一个 Node 可加载的 bundle，
 *    直接跑 parseCsv / expandVariables / extractVariables / buildCsvJobs 的行为断言。
 *
 * 运行前先构建客户端：`npx tsdown && node build.mjs`。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

console.log('dsh-agnes-studio 1.4.0 P7 workspace / library UI smoke test\n')

// ── 0. 构建产物存在 ─────────────────────────────────────────────────────────
const clientPath = join(root, 'lib', 'client.js')
check('built client bundle exists', existsSync(clientPath), 'run `npx tsdown && node build.mjs` first')
const built = existsSync(clientPath) ? readFileSync(clientPath, 'utf8') : ''

// ── 1. D4 批量变量 + CSV ────────────────────────────────────────────────────
const batchPath = join(root, 'src/client/batch-csv.tsx')
check('新文件 src/client/batch-csv.tsx 存在', existsSync(batchPath))
const batch = existsSync(batchPath) ? read('src/client/batch-csv.tsx') : ''
check('batch-csv 导出 parseCsv / expandVariables / extractVariables',
  /export function parseCsv\b/.test(batch)
  && /export function expandVariables\b/.test(batch)
  && /export function extractVariables\b/.test(batch))
check('CSV 保留列与 200 行上限有定义',
  batch.includes('_model') && batch.includes('_size') && batch.includes('_ratio')
  && batch.includes('_seed') && batch.includes('_seconds') && batch.includes('_mode') && batch.includes('_file')
  && batch.includes('MAX_CSV_ROWS = 200'))
check('CSV 批量走 queue.enqueue（图片 / 视频参数形状）',
  batch.includes("queue.enqueue(kind, row.label, row.params)")
  && batch.includes('ImageJobParams') && batch.includes('VideoJobParams'))
check('CSV 预览只提示次数、不估算金额',
  batch.includes('预计会产生') && !/[¥￥]\s*\d/.test(batch) && !/价格|金额估算/.test(batch))
check('批量入队前做模型能力 / 坏行校验',
  batch.includes('validateVideoParams') && batch.includes('将跳过'))
check('CSV 弹窗为内联样式 fixed 覆盖层（不新增样式层）',
  batch.includes('zIndex: 4200') && batch.includes('position: \'fixed\''))

const workspacePath = join(root, 'src/client/image-video-workspace.tsx')
const workspace = read('src/client/image-video-workspace.tsx')
check('工作区接入变量面板 + CSV 批量按钮 + 弹窗',
  workspace.includes('CsvBatchDialog') && workspace.includes("t('CSV 批量')")
  && workspace.includes('extractVariables') && workspace.includes('变量（提示词里的 {{变量}}'))
check('工作区消费 panelSeed（参考图 / 首帧 / 模式）并回调 onPanelSeedConsumed',
  workspace.includes('panelSeed?: PanelSeed | null')
  && workspace.includes('onPanelSeedConsumed?: () => void')
  && workspace.includes('onFirstFrameChange?: (url: string) => void')
  && workspace.includes('onPanelSeedConsumed?.()')
  && workspace.includes('onFirstFrameChange?.(')
  && workspace.includes('onVideoModeChange(\'keyframe\')')
  && workspace.includes('seed.videoMode'))
check('工作区监听 agnes-fill-prompt 回填 prompt / 模型 / 尺寸 / 比例',
  workspace.includes("addEventListener('agnes-fill-prompt'")
  && workspace.includes('onPromptChange(d.prompt)')
  && workspace.includes('onSelectImageModel(model)')
  && workspace.includes('onImageSizeChange(size)'))
check('工作区 E1：校验模型能力并展示原生音频开关（仅支持时）',
  workspace.includes('validateVideoParams(') && workspace.includes('supportsNativeAudio(')
  && workspace.includes('nativeAudio') && workspace.includes('capabilityBlockReason')
  && workspace.includes('原生音频'))

// ── 2. D2 配方 UI ───────────────────────────────────────────────────────────
const recipePath = join(root, 'src/client/recipe-ui.tsx')
check('新文件 src/client/recipe-ui.tsx 存在', existsSync(recipePath))
const recipe = existsSync(recipePath) ? read('src/client/recipe-ui.tsx') : ''
check('配方 UI 覆盖存为配方 / 配方库 / 套用 / 删除 / 导出 / 导入',
  recipe.includes('存为配方') && recipe.includes('配方库') && recipe.includes('套用')
  && recipe.includes('删除') && recipe.includes('导出 JSON') && recipe.includes('导入 JSON'))
check('配方 UI 调用宿主全部配方接口',
  recipe.includes('/recipe/save') && recipe.includes('/recipe/list') && recipe.includes('/recipe/delete')
  && recipe.includes('/recipe/export') && recipe.includes('/recipe/import'))
check('配方保存带 promptTemplate / variables / params',
  recipe.includes('promptTemplate: prompt') && recipe.includes('variables: extractVariables(prompt)')
  && recipe.includes('params: cleanParams(params)'))
check('配方导入展示 warnings / missingModels',
  recipe.includes('warnings') && recipe.includes('missingModels') && recipe.includes('跳过'))
check('工作区在预设行接入 RecipeActions 且套用只回填',
  workspace.includes('RecipeActions') && workspace.includes('applyRecipe')
  && workspace.includes('onPromptChange(recipe.promptTemplate)')
  && recipe.includes('套用只回填表单，不会自动生成'))

// ── 3. D5 项目栏 + D7/D1/B8/B9 产物库 ───────────────────────────────────────
const projectBarPath = join(root, 'src/client/project-bar.tsx')
check('新文件 src/client/project-bar.tsx 存在', existsSync(projectBarPath))
const projectBar = existsSync(projectBarPath) ? read('src/client/project-bar.tsx') : ''
check('项目栏：选择 / 未归档 / 新建 / 删除 + localStorage 键',
  projectBar.includes('agnes-current-project') && projectBar.includes('未归档')
  && projectBar.includes('新建项目') && projectBar.includes('删除项目')
  && projectBar.includes('/project/create') && projectBar.includes('/project/delete')
  && projectBar.includes('/project/list'))

const libraryPath = join(root, 'src/client/media-library-panel.tsx')
const library = read('src/client/media-library-panel.tsx')
check('产物库接入 ProjectBar 与 projectId 过滤（请求带 projectId）',
  library.includes("from './project-bar.tsx'") && library.includes('ProjectBar')
  && library.includes("params.set('projectId', projectFilter)")
  && library.includes('loadProjects') && library.includes('readStoredProject'))
check('产物库 D7：标签筛选 / 标签备注来源编辑 / 存储统计 / 清理所选',
  library.includes("params.set('tag', tag)")
  && library.includes('/asset/meta') && library.includes('/storage/stats') && library.includes('/storage/cleanup')
  && library.includes('清理所选') && library.includes('window.confirm')
  && library.includes('parseTagInput'))
check('产物库 D1：读取参数 / 复制提示词 / 回填到生图（事件 + 切页）',
  library.includes('/asset/inspect') && library.includes('读取参数')
  && library.includes('复制提示词') && library.includes('回填到生图')
  && library.includes("new CustomEvent('agnes-fill-prompt'")
  && library.includes('openPanelPage(\'image\')'))
check('产物库 B8：用 AgnesImage 渲染产物图片并保留 onError 藏破图',
  library.includes("from './drag-image.tsx'") && library.includes('createElement(AgnesImage')
  && library.includes('onError: () => { markBroken(item.rel) }'))
check('产物库 B9：在右侧栏打开，失败回退页内查看器',
  library.includes("from './sidebar-tab.tsx'")
  && library.includes('openMediaInSidebar(') && library.includes('在右侧栏打开')
  && library.includes('if (!opened)') && library.includes('setZoom(item)'))
check('产物库保留既有质量评分 / 来源 / 搜索 / 双源选择器',
  library.includes('质量评分 / 挑最佳') && library.includes("params.set('source', source)")
  && library.includes("params.set('q', q)") && library.includes('QUALITY_SCORE_API'))

// ── 4. D3 命令面板 + 首启清单 ───────────────────────────────────────────────
const palette = read('src/client/command-palette.tsx')
check('命令面板：⌘/Ctrl+K 打开、↑↓ 选择、Enter 执行、Esc 关闭',
  palette.includes('e.metaKey || e.ctrlKey') && palette.includes("key === 'k' || key === 'K'")
  && palette.includes("key === 'ArrowDown'") && palette.includes("key === 'ArrowUp'")
  && palette.includes("key === 'Enter'") && palette.includes("key === 'Escape'"))
check('命令面板：? 速查（输入框内不触发）',
  palette.includes('isTypingTarget') && palette.includes("key === '?'") && palette.includes('快捷键 / 命令速查'))
const pageIds = [...palette.matchAll(/\{\s*id:\s*'([a-z0-9-]+)',\s*name:/g)].map((m) => m[1])
check('命令面板覆盖 17 个页面',
  pageIds.length === 17
  && ['image', 'video', 'ohstory', 'storyboard', 'bgvideo', 'mv', 'novel-split', 'toolbox', 'videoparse', 'wechat', 'canvas', 'anchor', 'cover', 'expert', 'vpt', 'library', 'settings']
    .every((id) => pageIds.includes(id)),
  JSON.stringify(pageIds))
check('命令面板只经 props 调用 onOpenPage / onOpenSettings 并记录最近使用',
  palette.includes('onOpenPage') && palette.includes('onOpenSettings')
  && palette.includes('agnes-command-recent') && palette.includes('打开设置'))
check('命令面板全局搜索：≥2 字防抖调 /agnes-studio/api/search',
  palette.includes('q.length < 2') && palette.includes("fetch(`/agnes-studio/api/search?q=")
  && palette.includes('setTimeout(') && palette.includes('pageForResult')
  && palette.includes("return 'library'"))
check('命令面板固定覆盖层以内联样式渲染',
  palette.includes('position: \'fixed\'') && palette.includes('zIndex: 5000'))

const onboarding = read('src/client/onboarding.tsx')
check('首启清单三步 + 不再提示 localStorage + 自动检查接口',
  onboarding.includes('agnes-onboarding-dismissed') && onboarding.includes('/agnes-studio/api/status')
  && onboarding.includes('/media/index?limit=1') && onboarding.includes('/project/list')
  && onboarding.includes("onOpenSettings") && onboarding.includes("onOpenPage('image')")
  && onboarding.includes("onOpenPage('library')") && onboarding.includes('不再提示'))
check('首启清单全部完成或关闭后返回 null',
  onboarding.includes('if (hidden || closed || !loaded) return null')
  && onboarding.includes('if (doneCount >= 3) return null'))
check('首启清单挂载时请求一次并缓存（refreshToken 驱动）',
  onboarding.includes('Promise.all([') && onboarding.includes('checkKeyConfigured')
  && onboarding.includes('checkGenerated') && onboarding.includes('checkProject'))

// ── 5. E1 模型配置页只读能力表 ──────────────────────────────────────────────
const mcfg = read('src/client/model-config-panel.tsx')
check('模型配置页新增视频模型能力只读小节（列 MODEL_CAPABILITIES）',
  mcfg.includes("from '../model-capabilities.ts'") && mcfg.includes('MODEL_CAPABILITIES')
  && mcfg.includes('视频模型能力') && mcfg.includes('data-ag-video-caps')
  && mcfg.includes('createElement(VideoCapabilitiesSection)'))

// ── 6. 构建产物断言 ─────────────────────────────────────────────────────────
const builtChecks = [
  ['读取参数', '读取参数'],
  ['在右侧栏打开', '在右侧栏打开'],
  ['配方库 / 存为配方', '配方库'],
  ['配方存为按钮', '存为配方'],
  ['CSV 批量', 'CSV 批量'],
  ['agnes-fill-prompt 事件', 'agnes-fill-prompt'],
  ['首启不再提示键', 'agnes-onboarding-dismissed'],
  ['AgnesImage 组件', 'AgnesImage'],
  ['MODEL_CAPABILITIES / 视频模型能力', '视频模型能力'],
  ['原生音频文案', '原生音频'],
]
for (const [label, needle] of builtChecks) {
  check(`构建产物包含：${label}`, built.includes(needle))
}
check('构建产物包含配方 / 项目 / 存储接口路径与 key',
  built.includes('/recipe/save') && built.includes('/project/create') && built.includes('/storage/cleanup')
  && built.includes('/asset/inspect') && built.includes('agnes-current-project'))
check('构建产物包含命令面板与首启清单实现（非桩）',
  built.includes('agnes-command-recent') && built.includes('三步上手')
  && built.includes('agnes-studio/api/search'))

// ── 7. 纯函数行为测试（临时 bundle 后 import）───────────────────────────────
console.log('\n── 纯函数行为测试 ──')
let mod = null
let tempDir = ''
try {
  tempDir = mkdtempSync(join(tmpdir(), 'agnes-p7-smoke-'))
  const tsdownBin = join(root, 'node_modules', '.bin', 'tsdown')
  execFileSync(tsdownBin, [
    'src/client/batch-csv.tsx',
    '--format', 'esm',
    '--platform', 'node',
    '--out-dir', tempDir,
    '--no-dts',
    '--clean',
  ], { cwd: root, stdio: 'pipe', encoding: 'utf8' })
  const outFile = join(tempDir, 'batch-csv.js')
  check('batch-csv.tsx 可离线打包（无浏览器依赖）', existsSync(outFile))
  if (existsSync(outFile)) {
    mod = await import(pathToFileURL(outFile).href + `?t=${Date.now()}`)
  }
} catch (error) {
  check('batch-csv.tsx 临时 bundle 成功', false, error instanceof Error ? error.message : String(error))
}

if (mod !== null) {
  const { parseCsv, expandVariables, extractVariables, buildCsvJobs, MAX_CSV_ROWS } = mod

  // parseCsv：BOM / 引号 / 内嵌换行 / 双引号转义 / CRLF / 尾随空行
  const csv = '\uFEFF标题,prompt,_seed,_size\r\n'
    + '第一行,"一只猫, 在窗台\n晒太阳",42,1024x1024\r\n'
    + '第二行,"他说""你好""",,\r\n'
    + '\r\n'
  const parsed = parseCsv(csv)
  check('parseCsv 去掉 UTF-8 BOM 并解析表头',
    JSON.stringify(parsed.headers) === JSON.stringify(['标题', 'prompt', '_seed', '_size']),
    JSON.stringify(parsed.headers))
  check('parseCsv 支持引号内逗号与换行、CRLF、尾随空行',
    parsed.rows.length === 2 && parsed.rows[0].prompt === '一只猫, 在窗台\n晒太阳',
    JSON.stringify(parsed.rows))
  check('parseCsv 支持 "" 转义引号并保留空单元格',
    parsed.rows[1].prompt === '他说"你好"' && parsed.rows[1]._seed === '', JSON.stringify(parsed.rows[1]))
  check('parseCsv 无引号包裹时逗号/换行照常分列分行', (() => {
    const p = parseCsv('a,b\n1,2\n3,4')
    return p.rows.length === 2 && p.rows[1].a === '3' && p.rows[1].b === '4'
  })())
  check('parseCsv 引号未闭合给出错误而不是抛异常', (() => {
    const p = parseCsv('a,b\n"oops,1')
    return p.rows.length === 1 && p.errors.some(e => e.includes('引号'))
  })())

  // expandVariables / extractVariables
  check('extractVariables 去重保序并忽略空白',
    JSON.stringify(extractVariables('{{a}} {{ b }} {{a}} {{}}')) === JSON.stringify(['a', 'b']),
    JSON.stringify(extractVariables('{{a}} {{ b }} {{a}} {{}}')))
  check('expandVariables 替换已知变量、保留未知占位符、支持多次出现',
    expandVariables('{{name}} 在 {{ place }}，又说 {{name}}，{{missing}}', { name: '猫', place: '窗台' })
      === '猫 在 窗台，又说 猫，{{missing}}')
  check('expandVariables 空值不变成 "undefined"',
    expandVariables('x={{v}}', { v: undefined }) === 'x=')

  // buildCsvJobs：保留列覆盖、变量填充、坏行跳过、批次数
  const template = '画一只{{animal}}，风格：{{style}}'
  const imageCtx = {
    kind: 'image',
    template,
    variables: { animal: '猫', style: '默认' },
    image: { model: 'img-default', size: '1024x1024', ratio: '1:1', batch: 2, images: [], seedMode: 'random', seed: null, lastSeed: null },
  }
  const built = buildCsvJobs(
    'animal,style,_model,_size,_seed,_file\n'
    + '狗,油画,img-row,512x512,7,a.png\n'
    + '兔,,,,\n'
    + '鸟,水彩,,,, b.png\n',
    imageCtx,
  )
  check('buildCsvJobs 行数 / 有效行 / 生成次数（行数 × 张数）',
    built.totalRows === 3 && built.valid.length === 3 && built.generations === 6,
    JSON.stringify({ totalRows: built.totalRows, valid: built.valid.length, generations: built.generations }))
  check('buildCsvJobs 保留列覆盖参数、非保留列填变量、变量面板兜底',
    built.rows[0].prompt === '画一只狗，风格：油画'
    && built.rows[0].params.model === 'img-row'
    && built.rows[0].params.size === '512x512'
    && built.rows[0].params.seeds.length === 2
    && built.rows[0].params.seeds[0] === 7 && built.rows[0].params.seeds[1] === 7
    && built.rows[1].prompt === '画一只兔，风格：默认'
    && built.rows[1].params.model === 'img-default'
    && built.rows[2].label.includes('b.png'),
    JSON.stringify(built.rows.map(r => ({ p: r.prompt, model: r.params?.model, label: r.label }))))
  check('buildCsvJobs 坏行（非法种子 / 未填变量）列出原因并跳过', (() => {
    const r = buildCsvJobs('style,_seed\n油画,abc\n,12\n', {
      kind: 'image', template: '{{style}}', variables: {},
      image: { model: 'm', size: 's', ratio: '1:1', batch: 1, images: [], seedMode: 'random', seed: null, lastSeed: null },
    })
    return r.rows.length === 2 && r.invalid.length === 2
      && r.rows[0].errors.some(e => e.includes('_seed'))
      && r.rows[1].errors.some(e => e.includes('提示词为空'))
  })())
  check('buildCsvJobs 超过 200 行标记 overLimit 且不产生任务', (() => {
    const lines = ['x']
    for (let i = 0; i < MAX_CSV_ROWS + 1; i++) lines.push('v' + i)
    const r = buildCsvJobs(lines.join('\n'), {
      kind: 'image', template: '{{x}}', variables: {},
      image: { model: 'm', size: 's', ratio: '1:1', batch: 1, images: [], seedMode: 'random', seed: null, lastSeed: null },
    })
    return r.totalRows === MAX_CSV_ROWS + 1 && r.overLimit === true && r.rows.length === MAX_CSV_ROWS
  })())

  // 视频行：能力表校验（Agnes 2.5 只支持 4–12 秒）
  const videoCtx = {
    kind: 'video',
    template: '镜头：{{shot}}',
    variables: { shot: '推近' },
    video: {
      model: 'agnes-video-2.5-flash', size: '720P', ratio: '16:9', seconds: '5', mode: 'text',
      images: [], seedMode: 'random', seed: null, lastSeed: null,
    },
  }
  const videoOk = buildCsvJobs('shot,_seconds,_mode\n推近,8,text\n拉远,99,text\n', videoCtx)
  check('buildCsvJobs 视频行合法入队、超时长按模型能力表跳过',
    videoOk.rows[0].ok && videoOk.rows[0].params.kind === 'video' && videoOk.rows[0].params.seconds === '8'
    && !videoOk.rows[1].ok && videoOk.rows[1].errors.some(e => e.includes('Agnes') || e.includes('秒')),
    JSON.stringify(videoOk.rows.map(r => ({ ok: r.ok, errors: r.errors }))))
  const videoRef = buildCsvJobs('shot\n推近\n', { ...videoCtx, video: { ...videoCtx.video, mode: 'reference', images: [] } })
  check('buildCsvJobs 参考图模式无参考图时跳过并说明原因',
    !videoRef.rows[0].ok && videoRef.rows[0].errors.some(e => e.includes('参考图')))
}

if (tempDir !== '') {
  try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log('All checks passed.')
