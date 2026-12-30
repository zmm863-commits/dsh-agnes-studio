#!/usr/bin/env node
/**
 * 1.5.0 · 全屏图片查看器 + 手机适配 静态冒烟。
 *
 * 不触网、不起浏览器：直接读源码与构建产物 lib/client.js，锁住本包的交付点。
 * 真实浏览器链路见 scripts/e2e-150.mjs（桌面灯箱交互 + 390×844 手机布局）。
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

console.log('dsh-agnes-studio 1.5.0 灯箱 / 手机适配 smoke test\n')

const clientPath = join(root, 'lib', 'client.js')
check('built client bundle exists', existsSync(clientPath), 'run `npm run bundle` first')
const built = existsSync(clientPath) ? readFileSync(clientPath, 'utf8') : ''
const lbPath = join(root, 'src/client/image-lightbox.tsx')
const lb = existsSync(lbPath) ? readFileSync(lbPath, 'utf8') : ''
const workspace = read('src/client/image-video-workspace.tsx')
const library = read('src/client/media-library-panel.tsx')
const css8 = read('src/client/styles/08-workspace.ts')
const css12 = read('src/client/styles/12-library-delivery.ts')
const enD = read('src/client/i18n-en-d.ts')
const pkg = JSON.parse(read('package.json'))

// ── 组件：灯箱 ──────────────────────────────────────────────────────────────
check('灯箱组件存在', lbPath !== '' && lb.includes('export function ImageLightbox'))
check('滚轮缩放用非 passive 原生监听（可 preventDefault）',
  lb.includes("addEventListener('wheel', onWheel, { passive: false })"))
check('支持指针拖动 / 双指捏合', lb.includes('onPointerDown') && lb.includes('onPointerMove') && lb.includes('beginPinch'))
check('双击在适应与放大之间切换', lb.includes('onDoubleClick') && lb.includes('2.5 / view.scale'))
check('键盘 Esc / ← / → / + / - / 0',
  lb.includes("ev.key === 'Escape'") && lb.includes("ev.key === 'ArrowLeft'") && lb.includes("ev.key === 'ArrowRight'")
  && lb.includes("ev.key === '+'") && lb.includes("ev.key === '0'"))
check('键盘监听在 document 捕获阶段并拦下冒泡（Esc 不会连带关掉面板）',
  lb.includes("document.addEventListener('keydown', onKey, true)") && lb.includes('ev.stopPropagation()'))
check('缩放范围 1×–8×', lb.includes('const MIN_SCALE = 1') && lb.includes('const MAX_SCALE = 8'))
check('加载失败有兜底文案', lb.includes('这张图加载失败') && lb.includes('fallbackSrc'))

// ── 工作区接入 ──────────────────────────────────────────────────────────────
check('生图工作区引入并渲染 ImageLightbox',
  workspace.includes("from './image-lightbox.tsx'") && workspace.includes('createElement(ImageLightbox'))
check('点大图打开灯箱（预览图 onClick → openLightbox）',
  workspace.includes('openLightbox(result.url)') && workspace.includes('cursor: \'zoom-in\''))
check('历史缩略图双击打开灯箱',
  workspace.includes('onDoubleClick: () => {') && workspace.includes('openLightbox(h.mediaUrl || h.url)'))
check('历史动作条有「放大」按钮', workspace.includes("t('放大')") && workspace.includes('全屏查看这张图'))
check('灯箱图片列表按 src 去重', workspace.includes('const seen = new Set<string>()') && workspace.includes('lightboxImages'))

// ── 素材库接入 ──────────────────────────────────────────────────────────────
check('产物库图片类条目改用灯箱（可左右切换筛选结果里的图片）',
  library.includes('createElement(ImageLightbox') && library.includes('zoomImageItems')
  && library.includes('onIndexChange'))
check('产物库灯箱保留 插入参考图 / 复制 rel 动作',
  library.includes('插入参考图') && library.includes('复制 rel') && library.includes('renderActions'))

// ── 样式：灯箱 + 手机 ───────────────────────────────────────────────────────
check('灯箱样式在 12 层（fixed 覆盖面板 + 停靠/全屏档退回 absolute）',
  css12.includes('.agnes-lightbox {') && css12.includes('position: fixed;') && css12.includes('.agnes-lightbox-stage')
  && css12.includes('[data-ag-dock="main"] [data-dsh-agnes-studio] .agnes-lightbox'))
check('手机断点 ≤720px：面板铺满视口 + dvh 支持回退',
  css8.includes('@media (max-width: 720px)') && css8.includes('height: 100vh !important')
  && css8.includes('@supports (height: 100dvh)') && css8.includes('height: 100dvh !important'))
check('手机：主体上下单列、参数栏满宽', css8.includes('flex-direction: column !important;') && css8.includes('width: 100% !important;'))
check('手机：去掉主区 perspective（否则全屏灯箱被主区裁住）', css8.includes('perspective: none !important'))
check('手机：标题栏精简（隐藏 浮层/尺寸/模块/免费徽标/更新芯片，保留关闭按钮尺寸）',
  css8.includes('.agnes-titlebar-module,') && css8.includes('.agnes-titlebar-upd,')
  && css8.includes('.agnes-titlebar .agnes-size-toggle,') && css8.includes('.agnes-titlebar .agnes-badge-free')
  && css8.includes('height: 40px !important;'))
check('手机：灯箱按钮触摸区 ≥40px', css12.includes('.agnes-lightbox-btn,') && css12.includes('min-width: 40px; height: 40px;'))

// ── 词典与构建 ──────────────────────────────────────────────────────────────
check('英文词典补齐 1.5.0 新文案',
  enD.includes('"图片查看器": "Image viewer"') && enD.includes('"缩小": "Zoom out"')
  && enD.includes('"适应": "Fit"') && enD.includes('"上一张": "Previous"') && enD.includes('"下一张": "Next"'))
check('构建产物含灯箱与手机适配', built.includes('agnes-lightbox') && built.includes('100dvh') && built.includes('agnes-preview-zoomable'))
check('package.json 版本不低于 1.5.0', Number(pkg.version.split('.')[0]) === 1 && Number(pkg.version.split('.')[1]) >= 5, pkg.version)
check('版本历史含 1.5.0 条目', read('src/client/release-history.ts').includes("version: '1.5.0'"))
check('真实浏览器 E2E 脚本存在且可跳过',
  existsSync(join(root, 'scripts/e2e-150.mjs')) && read('scripts/e2e-150.mjs').includes('SKIP'))

console.log('')
if (failures.length > 0) {
  console.log(`❌ ${failures.length} 项未通过`)
  process.exit(1)
}
console.log('All checks passed.')
