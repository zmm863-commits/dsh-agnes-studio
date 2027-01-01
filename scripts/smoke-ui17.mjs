#!/usr/bin/env node
/**
 * 1.7.0 · 新功能静态冒烟（不触网、不起浏览器）：
 *   A. 创作台 → EPUB（纯本地 ZIP/OPF/XHTML 打包）
 *   B. 素材库 GIF 增强（最长边 / 帧率参数 + 视频截 GIF）
 *   C. 角色卡（宿主 JSON 存储 + 管理页 + 生图 / 生视频套用）
 *   D. DSH 0.4 官方侧栏插槽（新建会话行 / 工作区标题栏 / 面板行尾）
 * 真实运行链路由 smoke-170-host.mjs（宿主）与 e2e-170.mjs（真实浏览器）覆盖。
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

console.log('dsh-agnes-studio 1.7.0 smoke test（EPUB / GIF 增强 / 角色卡 / 侧栏插槽）\n')
const built = existsSync(join(root, 'lib/client.js')) ? read('lib/client.js') : ''
const hostBuilt = existsSync(join(root, 'lib/index.js')) ? read('lib/index.js') : ''
const pkg = JSON.parse(read('package.json'))
const epub = existsSync(join(root, 'src/epub-engine.ts')) ? read('src/epub-engine.ts') : ''
const gif = read('src/gif-engine.ts')
const charStore = existsSync(join(root, 'src/character-store.ts')) ? read('src/character-store.ts') : ''
const charClientStore = existsSync(join(root, 'src/client/character-store.ts')) ? read('src/client/character-store.ts') : ''
const charPanel = existsSync(join(root, 'src/client/characters-panel.tsx')) ? read('src/client/characters-panel.tsx') : ''
const shellSlots = existsSync(join(root, 'src/client/shell-slots.tsx')) ? read('src/client/shell-slots.tsx') : ''
const index = read('src/index.ts')
const clientIndex = read('src/client/index.ts')
const ohstory = read('src/client/ohstory-panel.tsx')
const library = read('src/client/media-library-panel.tsx')
const workspace = read('src/client/image-video-workspace.tsx')
const panel = read('src/client/panel.tsx')
const chrome = read('src/client/panel-chrome.tsx')
const icons = read('src/client/icons.ts')
const css = read('src/client/styles/11-shell-host.ts') + '\n' + read('src/client/styles/12-library-delivery.ts')
const en = read('src/client/i18n-en-d.ts')

// ── A. EPUB ──────────────────────────────────────────────────────────────
check('epub-engine 导出 markdownToXhtml / buildEpub / exportProjectEpub', /export function markdownToXhtml/.test(epub) && /export function buildEpub/.test(epub) && /export function exportProjectEpub/.test(epub))
check('EPUB 不依赖第三方 zip 库（自写 STORE ZIP + CRC32）', /0x04034b50/.test(epub) && /0x02014b50/.test(epub) && /0x06054b50/.test(epub) && !/from ['"](jszip|archiver|adm-zip)/i.test(epub))
check('EPUB 结构：mimetype 首个 + container + OPF + nav + ncx + 章节 XHTML', /name: 'mimetype'/.test(epub) && /META-INF\/container\.xml/.test(epub) && /OEBPS\/content\.opf/.test(epub) && /OEBPS\/nav\.xhtml/.test(epub) && /OEBPS\/toc\.ncx/.test(epub) && /chap-\$\{n\}\.xhtml/.test(epub))
check('EPUB 章节：长篇按 正文/第NNN章.md 自然排序；短篇按 ## 小节切章', /第\\s\*\(\\d\+\)\\s\*章/.test(epub) && /第NNN章/.test(epub) && /\^##\\s\+\(\.\*\)\$/.test(epub))
check('EPUB 元数据：书名取项目名、作者从总纲/设定找「作者：」、封面取 封面/cover 图片', /作者\\s\*\[:：\]/.test(epub) && /封面\.png/.test(epub) && /cover\.jpg/.test(epub))
check('EPUB Markdown 覆盖：标题/加粗/斜体/引用/列表/代码块/链接/分隔线', ['<h${level}>', '<strong>$1</strong>', '<em>$2</em>', '<blockquote>', '<ul>', '<ol>', '<pre><code>', '<a href=', '<hr/>'].every(s => epub.includes(s)))
check('EPUB 输出写到 项目/导出/<书名>.epub 并返回二进制', /导出/.test(epub) && /writeFileSync\(outAbs, data\)/.test(epub) && /safeJoin\(root, relDir\)/.test(epub))
check('宿主路由 GET /ohstory/export-epub：Content-Type、附件头、章节数头', /sub === 'export-epub'/.test(index) && /'Content-Type': 'application\/epub\+zip'/.test(index) && /Content-Disposition/.test(index) && /X-Agnes-Epub-Chapters/.test(index) && /exportProjectEpub\(root, dir\)/.test(index))
check('创作台：导出 EPUB 按钮 + fetch + 下载 + 成功提示 + 错误展示',
  /导出 EPUB/.test(ohstory) && /\/agnes-studio\/api\/ohstory\/export-epub\?root=/.test(ohstory) && /URL\.createObjectURL/.test(ohstory) && /已导出 EPUB：\{0\}（\{1\} 章）/.test(ohstory) && /EPUB 导出失败/.test(ohstory))
check('创作台：提示/错误已移到页面顶部（导出等按钮在上半屏可见）', /className: 'agnes-ohstory-notice'/.test(ohstory) && /className: 'agnes-ohstory-error'/.test(ohstory))

// ── B. GIF 增强 ──────────────────────────────────────────────────────────
check('gif-engine 导出 buildGifFromVideo（视频截取 → 循环 GIF）', /export async function buildGifFromVideo/.test(gif) && /VIDEO_EXT/.test(gif))
check('视频截 GIF：-ss/-t 在 -i 前、fps 先降帧、两遍调色板、时长/帧率/边长上限', /'-ss', String\(start\), '-t', String\(duration\), '-i', abs/.test(gif) && /fps=\$\{fps\}/.test(gif) && /palettegen=stats_mode=diff/.test(gif) && /Math\.min\(30, Math\.max\(0\.2, durRaw\)\)/.test(gif) && /Math\.min\(24, Math\.max\(1, Math\.round\(fpsRaw\)\)\)/.test(gif))
check('宿主 /media/gif 路由：带 video 走视频截取，否则仍走多图合成', /typeof body\.video === 'string'/.test(index) && /buildGifFromVideo\(body\.video/.test(index) && /buildGifFromRels\(rels/.test(index) && /startSec: Number\(body\.start\)/.test(index) && /durationSec: Number\(body\.duration\)/.test(index))
check('素材库：gifFps / gifSide 状态 + 工具条两个下拉 + 请求带 fps/maxSide',
  /const \[gifFps, setGifFps\] = useState\(2\)/.test(library) && /const \[gifSide, setGifSide\] = useState\(480\)/.test(library)
  && /agnes-lib-gif-opt/.test(library) && /\[240, 360, 480, 640, 960\]/.test(library) && /\[1, 2, 4, 8, 12\]/.test(library)
  && /body: JSON\.stringify\(\{ rels: targets\.map\(\(it: MediaLibraryItem\) => it\.rel\), fps: gifFps, maxSide: gifSide \}\)/.test(library))
check('素材库：视频弹层出现起止输入 + 截取 GIF 按钮，请求带 video/start/duration/fps/maxSide',
  /const gifFromVideo = async/.test(library) && /agnes-lib-gif-row/.test(library) && /body: JSON\.stringify\(\{ video: item\.rel, start, duration, fps: gifFps, maxSide: gifSide \}\)/.test(library)
  && /已合成视频 GIF：\{0\}（\{1\}s 起 \{2\}s，\{3\} fps）/.test(library))
check('GIF 新样式（.agnes-lib-gif-opt / .agnes-lib-gif-row / .agnes-lib-gif-num）已入样式层', /\.agnes-lib-gif-opt/.test(css) && /\.agnes-lib-gif-row/.test(css) && /\.agnes-lib-gif-num/.test(css))

// ── C. 角色卡 ────────────────────────────────────────────────────────────
check('character-store：dataRoot/characters.json + 列表/保存/删除 + 校验', /FILE_NAME = 'characters\.json'/.test(charStore) && /export function listCharacters/.test(charStore) && /export function saveCharacter/.test(charStore) && /export function deleteCharacter/.test(charStore))
check('角色卡校验：名字必填、提示词 ≤4000、提示词/参考图至少一个、参考图 ≤6、只收上传图或素材库图', /角色名不能为空/.test(charStore) && /最多 4000 字/.test(charStore) && /至少填写角色提示词或上传一张参考图/.test(charStore) && /CHARACTER_MAX_REFS = 6/.test(charStore) && /data:image\\\//.test(charStore) && /参考图只支持上传的图片或素材库图片/.test(charStore))
check('宿主角色路由：GET/POST /characters、DELETE /characters/<id>、405、id 校验', /path === '\/agnes-studio\/api\/characters'/.test(index) && /saveCharacter\(\{/.test(index) && /deleteCharacter\(id\)/.test(index) && /method: 'DELETE'|method === 'DELETE'/.test(index) && /405/.test(index))
check('客户端角色 store：/api/characters + 订阅 + 刷新 + 保存/删除', /const API = '\/agnes-studio\/api\/characters'/.test(charClientStore) && /export function subscribeCharacters/.test(charClientStore) && /export async function saveCharacter/.test(charClientStore) && /export async function removeCharacter/.test(charClientStore))
check('角色卡管理页：新建/编辑表单、上传参考图压缩（长边 768 / JPEG）、标签、保存/删除', /export function CharactersPanel/.test(charPanel) && /compressImage/.test(charPanel) && /maxSide = 768/.test(charPanel) && /toDataURL\('image\/jpeg'/.test(charPanel) && /保存角色卡/.test(charPanel) && /window\.confirm/.test(charPanel))
check('生图 / 生视频页：角色卡选择器 + 套用（追加提示词 + 并入参考图 + 行内提示）', /agnes-char-apply-select/.test(workspace) && /const applyCharacter = \(id: string\)/.test(workspace) && /onPromptChange\(/.test(workspace) && /onRefImagesChange\(\[\.\.\.refImages, \.\.\.missing\]\)/.test(workspace) && /已套用「\{0\}」：\{1\}/.test(workspace))
check('导航：角色卡进「生成」组（更多菜单），图标 character 已定义，面板挂 CharactersPanel', /id: 'characters', icon: 'character', name: '角色卡'/.test(chrome) && /character: '<circle/.test(icons) && /'characters'/.test(panel) && /case 'characters':/.test(panel) && /createElement\(CharactersPanel\)/.test(panel))
check('角色卡样式与英文词典', /\.agnes-char-grid/.test(css) && /\.agnes-char-apply-select/.test(css) && /"角色卡": "Character cards"/.test(en) && /"已套用「\{0\}」：\{1\}"/.test(en))

// ── D. DSH 0.4 侧栏插槽 ─────────────────────────────────────────────────
check('shell-slots：新建会话 HOC / 工作区标题栏 / 面板行尾 + 注入打开函数', /export function AgnesNewSessionAction/.test(shellSlots) && /export function AgnesWorkspaceHeaderAction/.test(shellSlots) && /export function AgnesPanelTrailing/.test(shellSlots) && /export function setStudioOpener/.test(shellSlots))
check('index 注册三个侧栏插槽：sidebar.session.action / sidebar.workspaces.header.action / sidebar.panellist.trailing',
  /slots\.inject\('sidebar\.session\.action'/.test(clientIndex) && /slots\.inject\('sidebar\.workspaces\.header\.action'/.test(clientIndex) && /slots\.inject\('sidebar\.panellist\.trailing'/.test(clientIndex))
check('不抢用 sidebar.toggle.badge（官方 settings-general 已占用 single 槽）', !/name:\s*'sidebar\.toggle\.badge'/.test(clientIndex) && /toggle\.badge/.test(shellSlots) === true && /settings-general/.test(shellSlots))
check('侧栏入口自带队列计数徽标（agnes-entry-queue，订阅 queue.counts）', /agnes-entry-queue/.test(clientIndex) && /queue\.subscribe\(syncQueueBadge\)/.test(clientIndex) && /const syncQueueBadge/.test(clientIndex))
check('侧栏快捷样式（.agnes-dsh-quick / .agnes-dsh-trailing）已入 11 层', /\.agnes-dsh-quick\b/.test(css) && /\.agnes-dsh-quick-wrap/.test(css) && /\.agnes-dsh-trailing/.test(css))
check('侧栏插槽组件使用 DSH 的 --dsw-alias-* 变量（面板外不依赖 --ag-*）', /--dsw-alias-label-secondary/.test(read('src/client/styles/11-shell-host.ts')))
check('队列徽标文案（中/英）与快捷入口文案已入词典', /"打开影视工具": "Open the studio"/.test(en) && /"打开影视工具（生图 \/ 生视频 \/ 短剧）"/.test(en) && /\{0\} 个生成任务进行中 \/ 排队中/.test(en))

// ── E. issue #10 回归：面板根作用域不误伤侧栏快捷入口 ────────────────────
{
  // 侧栏插槽的节点（快捷按钮 / 包裹层 / 行尾计数）不得再带 data-dsh-agnes-studio：
  // 那是面板根节点的作用域标记，面板根布局规则会命中它，把按钮 fixed 到视口中央。
  check('issue #10：侧栏插槽节点不带 data-dsh-agnes-studio 属性（只带自己的 .agnes-dsh-* 类）',
    !/['"]data-dsh-agnes-studio['"]\s*:/.test(shellSlots) && /agnes-dsh-quick-wrap/.test(shellSlots) && /'data-agnes-workspace-action': ''/.test(shellSlots))
  check('issue #10：侧栏快捷样式直接匹配 .agnes-dsh-quick（工作区按钮自身也能命中，不依赖 data 属性）',
    /(^|\n)\.agnes-dsh-quick \{/.test(css) && !/\[data-dsh-agnes-studio\]\s*\.agnes-dsh-quick/.test(css) && !/\[data-dsh-agnes-studio\]\.agnes-dsh-quick-wrap/.test(css))

  // 所有「面板根节点」布局/主题规则都必须限定到 .agnes-root（:where 不改变优先级），
  // 否则任何带 data-dsh-agnes-studio 的节点都会吃到 position: fixed / 网格伪元素 / 100dvh。
  const rootFiles = ['01-tokens', '04-themes', '07-spatial', '08-workspace']
  const unguarded = []
  for (const name of rootFiles) {
    for (const line of read(`src/client/styles/${name}.ts`).split('\n')) {
      const t = line.trimStart()
      if (!/^\[data-dsh-agnes-studio\]/.test(t) && !/^\[data-ag-theme="(dark|light)"\]\[data-dsh-agnes-studio\]/.test(t)) continue
      const rest = t.replace(/^(\[data-dsh-agnes-studio\]|\[data-ag-theme="(?:dark|light)"\]\[data-dsh-agnes-studio\])/, '')
      // 只看根级选择器（其后的第一个有效记号是 { / ::after / [data-ag-size=...]）；后代选择器（有空格）不受影响
      if (/^\s*(\{|::after|\[data-ag-size=)/.test(rest) && !rest.includes(':where(.agnes-root)')) unguarded.push(`${name}: ${t.slice(0, 60)}`)
    }
  }
  check('issue #10：面板根节点的布局/主题规则全部限定到 :where(.agnes-root)', unguarded.length === 0, unguarded.join(' | '))
  const stylesTs = read('src/client/styles.ts')
  check('issue #10：injectStyles 对已存在的 <style> 就地更新（HMR 重载后无需整页刷新）',
    /existing\.textContent !== CSS/.test(stylesTs) && /existing\.textContent = CSS/.test(stylesTs))
}

// ── 构建产物与版本 ─────────────────────────────────────────────────────────
check('client 构建产物含角色卡 / EPUB / GIF 参数 / 侧栏插槽标记',
  built.includes('agnes-char-apply-select') && built.includes('导出 EPUB') && built.includes('agnes-lib-gif-opt')
  && built.includes('sidebar.session.action') && built.includes('sidebar.workspaces.header.action') && built.includes('agnes-entry-queue'))
check('host 构建产物含 export-epub / characters / buildGifFromVideo',
  hostBuilt.includes('export-epub') && hostBuilt.includes('characters.json') && hostBuilt.includes('buildGifFromVideo'))
check('package 版本不低于 1.7.0', Number(pkg.version.split('.')[0]) === 1 && Number(pkg.version.split('.')[1]) >= 7, pkg.version)
check('asset-meta / release-history 同步当前版本', read('src/asset-meta.ts').includes(`PLUGIN_VERSION = '${pkg.version}'`) && read('src/client/release-history.ts').includes(`version: '${pkg.version}'`))
check('宿主集成测试与浏览器 E2E 存在', existsSync(join(root, 'scripts/smoke-170-host.mjs')) && existsSync(join(root, 'scripts/e2e-170.mjs')))

console.log('')
if (failures.length > 0) { console.log(`❌ ${failures.length} 项未通过：${failures.join('；')}`); process.exit(1) }
console.log('All checks passed.')
