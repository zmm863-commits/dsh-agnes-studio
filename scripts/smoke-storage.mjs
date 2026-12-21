#!/usr/bin/env node
/**
 * 1.4.0 P1（存储与项目底座）冒烟测试 —— 无第三方依赖。
 *
 * 隔离方式：脚本第一步把 `DSH_AGNES_STUDIO_DATA` 指到临时目录（A1 的显式覆盖会
 * 关闭旧 /tmp 自动迁移），之后所有读写都落在该目录，不碰真实 ~/.dsh-agnes-studio。
 *
 * 测试入口：
 *  1. 用本地 tsdown 把 `src/routes-storage.ts` 单独打成临时 ESM bundle；
 *  2. 从 bundle 导出调用 `handleStorageRoute`（模拟 V14 路由上下文）与各引擎纯函数；
 *  3. 再断言主构建产物 `lib/index.js` 已包含关键路由/常量（需要先跑过 `npx tsdown`）。
 *
 * 覆盖：A1 数据根解析与迁移 / D1 侧车与 PNG iTXt / D5 Project / D7 资产元数据与
 * 清理 / D2 配方包 / D8 Fountain·FDX 导入与 CSV·EDL·FCPXML 导出 / D3 跨页搜索。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PKG_VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const workRoot = mkdtempSync(join(tmpdir(), 'agnes-smoke-storage-'))
const dataDir = join(workRoot, 'data')
process.env.DSH_AGNES_STUDIO_DATA = dataDir

const failures = []
let passed = 0
const check = (label, ok, detail) => {
  if (ok) {
    passed += 1
    console.log(`  ✅ ${label}`)
  } else {
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
    failures.push(label)
  }
}

console.log('dsh-agnes-studio 1.4.0 storage/project smoke test\n')

// ── 构建测试 bundle ──────────────────────────────────────────────────────
const bundleDir = join(workRoot, 'bundle')
const tsdownBin = join(root, 'node_modules', '.bin', 'tsdown')
const build = spawnSync(
  tsdownBin,
  ['src/routes-storage.ts', '--out-dir', bundleDir, '--format', 'esm', '--no-config'],
  { cwd: root, encoding: 'utf8' },
)
if (build.status !== 0) {
  console.error('❌ 测试 bundle 构建失败：')
  console.error(build.stdout?.slice(-2000))
  console.error(build.stderr?.slice(-2000))
  process.exit(1)
}
const bundleName = readdirSync(bundleDir).find(name => name.startsWith('routes-storage.') && name.endsWith('.mjs'))
if (bundleName === undefined) {
  console.error('❌ 未找到构建出的 routes-storage bundle')
  process.exit(1)
}
const mod = await import(pathToFileURL(join(bundleDir, bundleName)).href)

// ── 路由调用辅助 ─────────────────────────────────────────────────────────
async function call(method, path, body) {
  const url = new URL(path, 'http://127.0.0.1')
  return mod.handleStorageRoute({
    method,
    path: url.pathname,
    url,
    readJson: async () => body,
    host: {},
  })
}
const api = (suffix) => `/agnes-studio/api${suffix}`

// ── 测试数据构造辅助 ─────────────────────────────────────────────────────
const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
  return Buffer.concat([length, typeBuf, data, crc])
}
function pngWithChunks(chunks) {
  const iendStart = BASE_PNG.length - 12
  return Buffer.concat([BASE_PNG.subarray(0, iendStart), ...chunks, BASE_PNG.subarray(iendStart)])
}
function textChunk(keyword, text, type = 'tEXt') {
  return pngChunk(type, Buffer.from(`${keyword}\u0000${text}`, 'utf8'))
}
const imgDir = join(dataDir, 'agent', 'images')
mkdirSync(imgDir, { recursive: true })

// ═════════════════════════════════════════════════════════════════════════
// A1 · 数据根解析与迁移
// ═════════════════════════════════════════════════════════════════════════
console.log('A1 数据根')
const dr = mod.dataRoot()
check('dataRoot 使用 DSH_AGNES_STUDIO_DATA 隔离目录', dr === resolve(dataDir), `${dr} != ${resolve(dataDir)}`)
check('DSH_AGNES_STUDIO_DATA 覆盖最先生效（显式标记）', (() => {
  const r = mod.resolveDataRootFromEnv(
    { DSH_AGNES_STUDIO_DATA: '/x/data', DSH_PROFILE_DIR: '/x/profile', DSH_HOME: '/x/home' },
    '/x/userhome',
  )
  return r.dir === resolve('/x/data') && r.explicit === true
})())
check('DSH_PROFILE_DIR 优先于 DSH_HOME', (() => {
  const r = mod.resolveDataRootFromEnv({ DSH_PROFILE_DIR: '/x/profile', DSH_HOME: '/x/home' }, '/x/userhome')
  return r.dir === join(resolve('/x/profile'), 'agnes-studio') && r.explicit === false
})())
check('DSH_HOME 次之', (() => {
  const r = mod.resolveDataRootFromEnv({ DSH_HOME: '/x/home' }, '/x/userhome')
  return r.dir === join(resolve('/x/home'), 'agnes-studio')
})())
check('无环境变量时落到 ~/.dsh-agnes-studio', (() => {
  const r = mod.resolveDataRootFromEnv({}, '/x/userhome')
  return r.dir === join('/x/userhome', '.dsh-agnes-studio')
})())
check('连 homedir 都没有才回落 tmpdir', (() => {
  const r = mod.resolveDataRootFromEnv({}, '')
  return r.dir === join(tmpdir(), 'dsh-agnes-studio')
})())

const legacyFrom = join(workRoot, 'legacy-tmp')
const legacyTo = join(workRoot, 'migrated-home')
mkdirSync(join(legacyFrom, 'agent', 'images'), { recursive: true })
writeFileSync(join(legacyFrom, 'agent', 'images', 'old.png'), 'OLD-PNG')
writeFileSync(join(legacyFrom, 'model-config.json'), '{"version":1,"vendors":{}}')
const m1 = mod.migrateLegacyDataRoot(legacyFrom, legacyTo)
check('首次迁移：递归复制旧目录内容到新目录', m1.migrated === true
  && readFileSync(join(legacyTo, 'agent', 'images', 'old.png'), 'utf8') === 'OLD-PNG'
  && existsSync(join(legacyTo, 'model-config.json')), JSON.stringify(m1))
check('迁移写标记文件（幂等）', existsSync(join(legacyTo, '.migration-from-tmp.json')))
check('迁移绝不删除旧目录', existsSync(join(legacyFrom, 'agent', 'images', 'old.png')))
const m2 = mod.migrateLegacyDataRoot(legacyFrom, legacyTo)
check('再次迁移是幂等的（不再复制）', m2.migrated === false && m2.files === 0, JSON.stringify(m2))
const m3From = join(workRoot, 'legacy-conflict')
const m3To = join(workRoot, 'existing-home')
mkdirSync(m3From, { recursive: true })
mkdirSync(m3To, { recursive: true })
writeFileSync(join(m3From, 'model-config.json'), '{"from":"old"}')
writeFileSync(join(m3To, 'model-config.json'), '{"from":"new"}')
mod.migrateLegacyDataRoot(m3From, m3To)
check('迁移不覆盖新目录里已存在的文件', readFileSync(join(m3To, 'model-config.json'), 'utf8') === '{"from":"new"}')

// ═════════════════════════════════════════════════════════════════════════
// D5 · Project
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD5 统一 Project 层')
const createdRes = await call('POST', api('/project/create'), { name: '烟雾测试项目', color: '#3366ff' })
check('POST /project/create 返回项目', createdRes?.status === 200 && createdRes.data.ok === true
  && typeof createdRes.data.project?.id === 'string', JSON.stringify(createdRes))
const projectId = createdRes.data.project.id
const listRes = await call('GET', api('/project/list'))
check('GET /project/list 包含新项目', listRes.data.ok === true && listRes.data.projects.some(p => p.id === projectId))
const updateRes = await call('POST', api('/project/update'), { id: projectId, name: '改名后的项目', color: '' })
check('POST /project/update 改名并清除颜色', updateRes.data.ok === true
  && updateRes.data.project.name === '改名后的项目' && updateRes.data.project.color === undefined)
const stamped = mod.projectEngine.stampProjectRef(projectId, { dramaId: 'ep_smoke', studioProjectId: 'st_1', creativeRoot: '/root/works' })
check('stampProjectRef 写入 refs（且幂等）', Array.isArray(stamped.refs?.dramaIds) && stamped.refs.dramaIds.includes('ep_smoke')
  && stamped.refs.studioProjectIds.includes('st_1') && stamped.refs.creativeRoots.includes('/root/works'))
const stampedAgain = mod.projectEngine.stampProjectRef(projectId, { dramaId: 'ep_smoke' })
check('stampProjectRef 重复调用不产生重复项', stampedAgain.refs.dramaIds.filter(id => id === 'ep_smoke').length === 1)
check('create 空名称被拒绝', (await call('POST', api('/project/create'), { name: '   ' }))?.status === 400)

// ═════════════════════════════════════════════════════════════════════════
// D1 · 侧车 + PNG iTXt + 外部图读取
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD1 参数随文件走')
const imgFile = join(imgDir, 'smoke-1.png')
writeFileSync(imgFile, BASE_PNG)
const sidecar = mod.assetMeta.writeAssetSidecar(imgFile, {
  kind: 'image',
  recipe: { kind: 'image', prompt: '一只猫', model: 'agnes-image-2.5-flash', size: '1024x1024', seed: 42 },
  params: { prompt: '一只猫', model: 'agnes-image-2.5-flash', size: '1024x1024' },
  projectId,
  user: { tags: ['角色'], note: '备注一', sourceUrl: 'https://example.com/a.png' },
})
check('writeAssetSidecar 写 <basename>.agnes.json', existsSync(join(imgDir, 'smoke-1.agnes.json')))
check('侧车含 schema/sha256/插件版本/projectId/user', sidecar.schema === 'dsh-agnes-studio/asset-meta'
  && sidecar.sha256.length === 64 && sidecar.pluginVersion === PKG_VERSION
  && sidecar.projectId === projectId && sidecar.user.tags.includes('角色') && sidecar.user.note === '备注一')
check('PNG 内嵌 iTXt 成功', mod.assetMeta.embedPngMetadata(imgFile, sidecar) === true)
const pngRead = mod.assetMeta.readPngMetadata(imgFile)
check('readPngMetadata 读回 AgnesStudio JSON', pngRead.agnes?.recipe?.prompt === '一只猫', JSON.stringify(pngRead.error ?? ''))
check('PNG 嵌入后仍是有效 PNG（签名 + IEND）', (() => {
  const buf = readFileSync(imgFile)
  return buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && buf.subarray(buf.length - 8, buf.length - 4).toString('latin1') === 'IEND'
})())

const inspect1 = await call('POST', api('/asset/inspect'), { rel: 'agent/images/smoke-1.png' })
check('POST /asset/inspect(rel) 识别 agnes 侧车', inspect1?.status === 200 && inspect1.data.ok === true
  && inspect1.data.source === 'agnes' && inspect1.data.meta?.recipe?.prompt === '一只猫', JSON.stringify(inspect1))
const embeddedOnlyFile = join(imgDir, 'embedded-only.png')
writeFileSync(embeddedOnlyFile, readFileSync(imgFile))
const inspect2 = await call('POST', api('/asset/inspect'), { rel: 'agent/images/embedded-only.png' })
check('无侧车时仅凭 PNG iTXt 也识别为 agnes', inspect2.data.ok === true && inspect2.data.source === 'agnes'
  && inspect2.data.meta?.recipe?.prompt === '一只猫')

// A1111 parameters
const a1111File = join(imgDir, 'a1111.png')
writeFileSync(a1111File, pngWithChunks([
  textChunk('parameters', 'a cat, sunset\nNegative prompt: blurry\nSteps: 20, Sampler: Euler'),
]))
const a1111Res = await call('POST', api('/asset/inspect'), {
  dataUrl: `data:image/png;base64,${readFileSync(a1111File).toString('base64')}`,
})
check('识别 A1111 parameters（只展示不映射）', a1111Res.data.ok === true && a1111Res.data.source === 'a1111'
  && a1111Res.data.meta?.parameters?.includes('a cat') && a1111Res.data.meta?.prompt === 'a cat, sunset'
  && a1111Res.data.meta?.negativePrompt === 'blurry' && a1111Res.data.meta?.recipe === undefined, JSON.stringify(a1111Res.data))

// ComfyUI prompt / workflow
const comfyFile = join(imgDir, 'comfy.png')
writeFileSync(comfyFile, pngWithChunks([
  textChunk('prompt', JSON.stringify({ 1: { class_type: 'KSampler' } })),
  textChunk('workflow', JSON.stringify({ nodes: [] })),
]))
const comfyRes = await call('POST', api('/asset/inspect'), { rel: 'agent/images/comfy.png' })
check('识别 ComfyUI prompt/workflow', comfyRes.data.ok === true && comfyRes.data.source === 'comfyui'
  && comfyRes.data.meta?.prompt?.['1']?.class_type === 'KSampler' && Array.isArray(comfyRes.data.meta?.workflow?.nodes),
  JSON.stringify(comfyRes.data))

// 损坏数据 / 超长 / 安全
const brokenRes = await call('POST', api('/asset/inspect'), {
  dataUrl: `data:image/png;base64,${Buffer.from('not a png').toString('base64')}`,
})
check('坏 PNG 不抛错，返回 unknown + error', brokenRes?.status === 200 && brokenRes.data.ok === true
  && brokenRes.data.source === 'unknown' && typeof brokenRes.data.error === 'string')
const malformed = Buffer.concat([BASE_PNG.subarray(0, 8), Buffer.from([0x7f, 0xff, 0xff, 0xff, 0x49, 0x45, 0x4e, 0x44])])
check('坏块/超长长度字段被限长，不抛错', (() => {
  try {
    const out = mod.assetMeta.parsePngMetadata(malformed)
    return out.agnes === undefined && typeof out.error === 'string'
  } catch { return false }
})())
const traversal = await call('POST', api('/asset/inspect'), { rel: '../../etc/passwd' })
check('rel 路径穿越被拒绝', traversal.data.ok === false && traversal.status === 400)
check('非图片无侧车时返回 unknown', (() => {
  const txt = join(dataDir, 'note.txt')
  writeFileSync(txt, 'plain')
  return mod.assetMeta.embedPngMetadata(txt, {}) === false && mod.assetMeta.readPngMetadata(txt).agnes === undefined
})())

// ═════════════════════════════════════════════════════════════════════════
// D7 · 产物库资产化（meta / stats / cleanup / info）
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD7 产物库资产化')
const historyFile = join(dataDir, 'agent', 'history.json')
writeFileSync(historyFile, JSON.stringify([
  {
    kind: 'image', rel: 'agent/images/smoke-1.png', absolutePath: '/tmp/dsh-agnes-studio/agent/images/smoke-1.png',
    prompt: '一只猫', model: 'agnes-image-2.5-flash', at: Date.now(), bytes: BASE_PNG.length, projectId,
  },
  {
    kind: 'image', rel: 'agent/images/history-only.png', absolutePath: '/tmp/dsh-agnes-studio/agent/images/history-only.png',
    prompt: '只有历史没有侧车', model: 'agnes-image-2.5-flash', at: Date.now() - 1000, bytes: 10, projectId,
  },
], null, 2))
writeFileSync(join(imgDir, 'history-only.png'), BASE_PNG)

const listed = mod.agentTools.listMediaIndex({})
const smokeItem = listed.find(item => item.rel === 'agent/images/smoke-1.png')
check('listMediaIndex 跳过 *.agnes.json 侧车', listed.every(item => !item.rel.endsWith('.agnes.json')))
check('listMediaIndex 合并侧车 tags/note/sourceUrl/projectId/params', smokeItem !== undefined
  && smokeItem.tags.includes('角色') && smokeItem.note === '备注一'
  && smokeItem.sourceUrl === 'https://example.com/a.png' && smokeItem.projectId === projectId
  && smokeItem.params?.model === 'agnes-image-2.5-flash' && smokeItem.params?.prompt === '一只猫', JSON.stringify(smokeItem))
const byProject = mod.agentTools.listMediaIndex({ projectId })
check('listMediaIndex 按 projectId 过滤（含 history 兜底）', byProject.some(i => i.rel === 'agent/images/smoke-1.png')
  && byProject.some(i => i.rel === 'agent/images/history-only.png') && byProject.every(i => i.projectId === projectId))
const byTag = mod.agentTools.listMediaIndex({ tag: '角色' })
check('listMediaIndex 按 tag 过滤', byTag.length === 1 && byTag[0].rel === 'agent/images/smoke-1.png')

const metaRes = await call('POST', api('/asset/meta'), {
  rel: 'agent/images/smoke-1.png', tags: ['夜晚', '角色'], note: '更新后的备注', projectId,
})
check('POST /asset/meta 更新侧车 user 字段', metaRes?.status === 200 && metaRes.data.ok === true
  && metaRes.data.meta.user.tags.includes('夜晚') && metaRes.data.meta.user.note === '更新后的备注'
  && metaRes.data.meta.user.sourceUrl === 'https://example.com/a.png', JSON.stringify(metaRes?.data))
const metaBad = await call('POST', api('/asset/meta'), { rel: '../outside.png', tags: [] })
check('POST /asset/meta 拒绝越界 rel', metaBad.status === 400 && metaBad.data.ok === false)
const metaNonMedia = await call('POST', api('/asset/meta'), { rel: 'agent/history.json', tags: [] })
check('POST /asset/meta 拒绝非媒体文件', metaNonMedia.status === 400 && metaNonMedia.data.ok === false)

const statsRes = await call('GET', api('/storage/stats'))
const statsSum = statsRes.data.bySource.reduce((sum, item) => sum + item.bytes, 0)
check('GET /storage/stats 汇总 total 与 bySource', statsRes.data.ok === true && statsRes.data.total.files >= 3
  && statsRes.data.total.bytes > 0 && statsSum === statsRes.data.total.bytes
  && statsRes.data.bySource.some(item => item.source === 'agent'), JSON.stringify(statsRes.data))
const infoRes = await call('GET', api('/storage/info'))
check('GET /storage/info 返回数据根与占用', infoRes.data.ok === true && infoRes.data.dataRoot === resolve(dataDir)
  && infoRes.data.files === statsRes.data.total.files && infoRes.data.bytes === statsRes.data.total.bytes)

const trashMe = join(imgDir, 'trash-me.png')
writeFileSync(trashMe, BASE_PNG)
mod.assetMeta.writeAssetSidecar(trashMe, { kind: 'image', user: { tags: [], note: '' } })
const cleanupRes = await call('POST', api('/storage/cleanup'), {
  rels: ['agent/images/trash-me.png', '../escape.png', 'agent/images/missing.png', 'projects.json'],
})
check('POST /storage/cleanup 只移动、不删除', cleanupRes.data.ok === true
  && cleanupRes.data.moved.length === 1 && cleanupRes.data.moved[0] === 'agent/images/trash-me.png'
  && cleanupRes.data.failed.length === 3 && !existsSync(trashMe) && existsSync(join(dataDir, 'projects.json')),
  JSON.stringify(cleanupRes.data))
const trashRoot = join(dataDir, '.trash')
const trashFiles = existsSync(trashRoot)
  ? readdirSync(trashRoot).flatMap(stamp => {
    const base = join(trashRoot, stamp, 'agent', 'images')
    return existsSync(base) ? readdirSync(base).map(name => join(base, name)) : []
  })
  : []
check('清理产物连同侧车移入 .trash/<timestamp>/', trashFiles.some(f => f.endsWith('trash-me.png'))
  && trashFiles.some(f => f.endsWith('trash-me.agnes.json')), JSON.stringify(trashFiles))
check('清理后 stats 不含 .trash', (() => {
  const stats = mod.storageEngine.storageStats()
  return stats.bySource.every(item => item.source !== '.trash')
})())

// history 绝对路径迁移（A1）：读时按 rel 重算 → listMediaIndex 的 history 兜底仍能找到文件
check('history 相对路径重算后仍可用于 projectId 兜底（absolutePath 不指向旧 /tmp）', (() => {
  const raw = JSON.parse(readFileSync(historyFile, 'utf8'))
  const entry = raw.find(e => e.rel === 'agent/images/history-only.png')
  return entry.absolutePath.startsWith('/tmp/dsh-agnes-studio')
    && mod.agentTools.listMediaIndex({ projectId }).some(i => i.rel === 'agent/images/history-only.png')
})())

// project/delete 只解绑不删文件
const deleteRes = await call('POST', api('/project/delete'), { id: projectId })
const historyAfter = JSON.parse(readFileSync(historyFile, 'utf8'))
check('POST /project/delete 解绑 history.projectId 且保留文件', deleteRes.data.ok === true
  && historyAfter.every(e => e.projectId === undefined) && existsSync(imgFile) && existsSync(join(imgDir, 'smoke-1.agnes.json')))
check('删除后 project/list 不再包含该项目', (await call('GET', api('/project/list'))).data.projects.every(p => p.id !== projectId))

// ═════════════════════════════════════════════════════════════════════════
// D2 · 配方包
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD2 配方包')
const saveRecipeRes = await call('POST', api('/recipe/save'), {
  recipe: {
    name: '配方A', kind: 'image', promptTemplate: '{{subject}} 站在雨夜街头',
    variables: ['subject'], params: { model: 'smoke-unknown-model', size: '1024x1024', seed: 7 },
    tags: ['夜景'], notes: '测试用', origin: 'smoke',
    apiKey: 'sk-should-not-leak', baseUrl: 'https://evil.example', base_url: 'https://evil.example',
  },
})
check('POST /recipe/save 返回配方且剔除敏感字段', saveRecipeRes?.status === 200 && saveRecipeRes.data.ok === true
  && saveRecipeRes.data.recipe.id !== undefined && saveRecipeRes.data.recipe.apiKey === undefined
  && saveRecipeRes.data.recipe.baseUrl === undefined, JSON.stringify(saveRecipeRes?.data))
const recipeA = saveRecipeRes.data.recipe
const recipeListRes = await call('GET', api('/recipe/list'))
check('GET /recipe/list 返回已保存配方', recipeListRes.data.ok === true && recipeListRes.data.recipes.some(r => r.id === recipeA.id))
const exportRes = await call('GET', api('/recipe/export'))
const pack = exportRes.data.pack
check('GET /recipe/export 包结构与来源信息', exportRes.data.ok === true
  && pack.type === 'dsh-agnes-studio/recipe-pack' && pack.version === 1
  && pack.source?.app === 'dsh-agnes-studio' && pack.source?.version === PKG_VERSION
  && typeof pack.source?.exportedAt === 'string' && pack.items.length >= 1)
check('导出包不带 base_url / api_key', (() => {
  const text = JSON.stringify(pack)
  return !/api[_-]?key/i.test(text) && !/base[_-]?url/i.test(text) && !text.includes('sk-should-not-leak')
})())

const importPack = {
  type: 'dsh-agnes-studio/recipe-pack',
  version: 1,
  source: { app: 'dsh-agnes-studio', version: '1.4.0', exportedAt: new Date().toISOString() },
  items: [
    {
      id: 'rcp_dup_name', name: '配方A', kind: 'image', promptTemplate: 'dup by name',
      params: { model: 'smoke-unknown-model' },
    },
    {
      id: 'rcp_new', name: '新配方', kind: 'video', promptTemplate: '{{p}} 的镜头',
      variables: ['p'], params: { model: 'smoke-unknown-model', seconds: 5, weird: 1 },
      unknownField: 'oops', api_key: 'sk-evil', base_url: 'http://evil.example',
    },
  ],
}
const importRes = await call('POST', api('/recipe/import'), { pack: importPack, availableModels: ['agnes-video-2.5-flash'] })
check('POST /recipe/import 校验后写入：新配方导入、重名跳过', importRes?.status === 200 && importRes.data.ok === true
  && importRes.data.imported.length === 1 && importRes.data.imported[0].id === 'rcp_new'
  && importRes.data.skipped.length === 1 && importRes.data.skipped[0].reason.includes('同名同类型'),
  JSON.stringify(importRes?.data))
check('导入警告未知字段与敏感字段', importRes.data.warnings.some(w => w.includes('未知字段'))
  && importRes.data.warnings.some(w => w.includes('敏感字段')), JSON.stringify(importRes.data.warnings))
check('导入列出 missingModels', importRes.data.missingModels.length === 1 && importRes.data.missingModels[0] === 'smoke-unknown-model')
check('导入后 params 未知字段被剔除、敏感字段未落盘', importRes.data.imported[0].params.weird === undefined
  && importRes.data.imported[0].unknownField === undefined && importRes.data.imported[0].api_key === undefined)
const listAfterImport = await call('GET', api('/recipe/list'))
check('导入结果已持久化', listAfterImport.data.recipes.some(r => r.id === 'rcp_new'))
const importMissingRes = await call('POST', api('/recipe/import'), {
  pack: {
    type: 'dsh-agnes-studio/recipe-pack', version: 1, source: pack.source,
    items: [{ id: 'rcp_new2', name: '新配方2', kind: 'video', promptTemplate: 'x', params: { model: 'agnes-video-2.5-flash' } }],
  },
  availableModels: ['agnes-video-2.5-flash'],
})
check('availableModels 命中时 missingModels 为空', importMissingRes.data.ok === true && importMissingRes.data.missingModels.length === 0)
const futureRes = await call('POST', api('/recipe/import'), {
  pack: { type: 'dsh-agnes-studio/recipe-pack', version: 2, source: pack.source, items: [] },
})
check('版本过新的配方包被拒绝', futureRes?.status === 400 && futureRes.data.ok === false
  && futureRes.data.error.includes('版本过新'), JSON.stringify(futureRes?.data))
const badPackRes = await call('POST', api('/recipe/import'), { pack: { type: 'something-else', version: 1, items: [] } })
check('非法配方包被拒绝', badPackRes?.status === 400 && badPackRes.data.ok === false)
const deleteRecipeRes = await call('POST', api('/recipe/delete'), { id: 'rcp_new' })
check('POST /recipe/delete 删除配方', deleteRecipeRes.data.ok === true
  && (await call('GET', api('/recipe/list'))).data.recipes.every(r => r.id !== 'rcp_new'))

// ═════════════════════════════════════════════════════════════════════════
// D8 · 剧本/分镜交换
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD8 剧本/分镜交换')
const dramaDir = join(dataDir, 'dramas', 'ep_smoke')
mkdirSync(dramaDir, { recursive: true })
const task = {
  drama_id: 'ep_smoke', prompt: '测试短剧', status: 'completed', shot_duration: 3, global_seed: 7,
  shots: [
    {
      shot_index: 1, shot_id: 'SHOT-EP001-001', source_scene: 'EP001-SC001',
      action: '主角推门,\n"你好"', dialogue: '你好', duration_sec: 4, seed: 11,
    },
    {
      shot_index: 2, shot_id: 'SHOT-EP001-002', source_scene: 'EP001-SC001',
      action: '转身离开', dialogue: '', duration_sec: 2.5,
    },
  ],
  video_results: [
    {
      shot_index: 1, review_status: 'approved', approved_version_id: 'v2',
      versions: [
        { id: 'v1', file: 'shot-1.mp4', status: 'completed' },
        { id: 'v2', file: 'shot-1-2.mp4', status: 'completed' },
      ],
    },
    { shot_index: 2, review_status: 'rework', versions: [{ id: 'v1', file: 'shot-2.mp4', status: 'failed' }] },
  ],
}
const taskFile = join(dramaDir, 'task.json')
const taskText = JSON.stringify(task, null, 2)
writeFileSync(taskFile, taskText)

const csvRes = await call('POST', api('/exchange/export'), { drama_id: 'ep_smoke', format: 'csv' })
const csv = csvRes?.data?.content ?? ''
check('CSV 导出：BOM + 表头 + 行数', csvRes?.status === 200 && csvRes.data.ok === true
  && csv.charCodeAt(0) === 0xfeff
  && csv.includes('镜号,场次,动作,对白,时长,seed,审核状态,视频相对路径')
  && csv.includes('SHOT-EP001-001,EP001-SC001,"主角推门,\n""你好""",你好,4,11,通过,dramas/ep_smoke/shot-1-2.mp4')
  && csv.includes('SHOT-EP001-002,EP001-SC001,转身离开,,2.5,7,需重做,'), csv.slice(0, 300))
check('CSV 文件名', csvRes.data.filename === 'drama-ep_smoke-shots.csv')
const edlRes = await call('POST', api('/exchange/export'), { drama_id: 'ep_smoke', format: 'edl' })
const edl = edlRes?.data?.content ?? ''
check('EDL 导出：CMX3600 头 + reel + 事件 + 注释', edlRes?.status === 200
  && edl.includes('TITLE: DRAMA_EP_SMOKE') && edl.includes('FCM: NON-DROP FRAME')
  && /^001\s+R001\s+V\s+C\s+00:00:00:00 00:00:04:00 00:00:00:00 00:00:04:00/m.test(edl)
  && edl.includes('* FROM CLIP NAME: SHOT-EP001-001') && /^[\x00-\x7f]*$/.test(edl), edl.slice(0, 300))
const fcpxmlRes = await call('POST', api('/exchange/export'), { drama_id: 'ep_smoke', format: 'fcpxml' })
const fcpxml = fcpxmlRes?.data?.content ?? ''
check('FCPXML 导出：基础 XML + asset-clip + 25fps 时基 + 未实机验证标注', fcpxmlRes?.status === 200
  && fcpxml.includes('<fcpxml version="1.9">') && fcpxml.includes('frameDuration="1/25s"')
  && (fcpxml.match(/<asset-clip /g) ?? []).length === 2
  && fcpxml.includes('<asset id="r2"') && fcpxml.includes('未在 Final Cut Pro')
  && fcpxml.trim().endsWith('</fcpxml>'), fcpxml.slice(0, 300))
const missingDramaRes = await call('POST', api('/exchange/export'), { drama_id: 'no_such_drama', format: 'csv' })
check('导出不存在的短剧返回 404', missingDramaRes?.status === 404 && missingDramaRes.data.ok === false)
const badFormatRes = await call('POST', api('/exchange/export'), { drama_id: 'ep_smoke', format: 'srt' })
check('导出未知格式返回 400', badFormatRes?.status === 400)
const badDramaIdRes = await call('POST', api('/exchange/export'), { drama_id: '../ep_smoke', format: 'csv' })
check('导出非法 drama_id 返回 400', badDramaIdRes?.status === 400)
check('导出不改写 task.json 也不新增文件', readFileSync(taskFile, 'utf8') === taskText
  && readdirSync(dramaDir).length === 1)

const fountain = `Title: 雨夜
Author: 测试

INT. 咖啡馆 - 夜

林夏推门而入。

@林夏
（低声）
你来了。

CUT TO:

EXT. 街道 - 夜

雨还在下。
`
const fountainRes = await call('POST', api('/exchange/import'), { format: 'fountain', text: fountain })
const fs1 = fountainRes?.data?.scenes?.[0]
check('Fountain 导入：标题页 + 场景 + 动作 + 对白', fountainRes?.status === 200 && fountainRes.data.ok === true
  && fountainRes.data.title === '雨夜' && fountainRes.data.scenes.length === 2
  && fs1.heading === 'INT. 咖啡馆 - 夜' && fs1.action.includes('林夏推门而入。')
  && fs1.dialogue.includes('林夏：') && fs1.dialogue.includes('你来了。'),
  JSON.stringify(fountainRes?.data))
check('Fountain 导入：转场被跳过、第二场正确', fountainRes.data.scenes[1].heading === 'EXT. 街道 - 夜'
  && fountainRes.data.scenes[1].action === '雨还在下。')

const fdx = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Version="1">
  <Content>
    <Paragraph Type="Scene Heading"><Text>INT. CAFE - NIGHT</Text></Paragraph>
    <Paragraph Type="Action"><Text>Rain &amp; wind. &lt;beat&gt;</Text></Paragraph>
    <Paragraph Type="Character"><Text>LIN</Text></Paragraph>
    <Paragraph Type="Parenthetical"><Text>(quietly)</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text>You came.</Text></Paragraph>
    <Paragraph Type="Transition"><Text>CUT TO:</Text></Paragraph>
    <Paragraph Type="Scene Heading"><Text>EXT. STREET - NIGHT</Text></Paragraph>
    <Paragraph Type="Action"><Text>It rains.</Text></Paragraph>
  </Content>
</FinalDraft>`
const fdxRes = await call('POST', api('/exchange/import'), { format: 'fdx', text: fdx })
check('FDX 导入：按 Paragraph Type 映射 + XML 实体解码', fdxRes?.status === 200 && fdxRes.data.ok === true
  && fdxRes.data.scenes.length === 2
  && fdxRes.data.scenes[0].heading === 'INT. CAFE - NIGHT'
  && fdxRes.data.scenes[0].action === 'Rain & wind. <beat>'
  && fdxRes.data.scenes[0].dialogue === 'LIN：（quietly）You came.'
  && fdxRes.data.scenes[1].heading === 'EXT. STREET - NIGHT', JSON.stringify(fdxRes?.data))
const badFdxRes = await call('POST', api('/exchange/import'), { format: 'fdx', text: 'not xml at all' })
check('坏 FDX 返回 400 可读错误', badFdxRes?.status === 400 && badFdxRes.data.ok === false
  && typeof badFdxRes.data.error === 'string')
const badFountainRes = await call('POST', api('/exchange/import'), { format: 'fountain', text: 'Title: Only\n' })
check('空 Fountain 内容返回 400 可读错误', badFountainRes?.status === 400 && badFountainRes.data.ok === false)
const emptyImportRes = await call('POST', api('/exchange/import'), { format: 'fountain', text: '   ' })
check('空文本被拒绝', emptyImportRes?.status === 400)

// ═════════════════════════════════════════════════════════════════════════
// D3 · 跨页搜索
// ═════════════════════════════════════════════════════════════════════════
console.log('\nD3 跨页搜索')
const searchCat = await call('GET', api('/search?q=' + encodeURIComponent('一只猫')))
const catResults = searchCat?.data?.results ?? []
check('GET /search 聚合 history 与 media', searchCat?.status === 200 && searchCat.data.ok === true
  && catResults.some(r => r.type === 'history' && r.title.includes('一只猫'))
  && catResults.some(r => r.type === 'media' && r.rel === 'agent/images/smoke-1.png'),
  JSON.stringify(catResults))
const searchDrama = await call('GET', api('/search?q=' + encodeURIComponent('测试短剧')))
check('搜索命中短剧任务', searchDrama.data.results.some(r => r.type === 'drama' && r.id === 'ep_smoke'
  && r.page === 'drama'))
const searchRecipe = await call('GET', api('/search?q=' + encodeURIComponent('配方A')))
check('搜索命中配方', searchRecipe.data.results.some(r => r.type === 'recipe' && r.id === recipeA.id))
const searchEmpty = await call('GET', api('/search?q='))
check('空 q 返回空列表', searchEmpty.data.ok === true && searchEmpty.data.results.length === 0)
const searchAllA = mod.searchEngine.searchAll('a', { limitPerType: 1, totalLimit: 10 })
const typeCounts = {}
for (const item of searchAllA) typeCounts[item.type] = (typeCounts[item.type] ?? 0) + 1
check('每类条数受 limitPerType 约束且总数 ≤ totalLimit', searchAllA.length <= 10
  && Object.values(typeCounts).every(count => count <= 1), JSON.stringify(typeCounts))
const manyResults = mod.searchEngine.searchAll('a')
check('总上限 30 条', manyResults.length <= 30, String(manyResults.length))

// ═════════════════════════════════════════════════════════════════════════
// 路由契约 + 主构建产物断言
// ═════════════════════════════════════════════════════════════════════════
console.log('\n路由契约与主构建产物')
check('不匹配的路径返回 null（不抢别的处理器）', (await call('GET', api('/not-a-storage-route'))) === null)
check('方法不匹配返回 null', (await call('GET', api('/project/create'))) === null)
const indexJs = readFileSync(join(root, 'lib', 'index.js'), 'utf8')
const expectedMarkers = [
  '/project/list', '/project/create', '/project/update', '/project/delete',
  '/asset/inspect', '/asset/meta',
  '/storage/stats', '/storage/cleanup', '/storage/info',
  '/recipe/list', '/recipe/export', '/recipe/import', '/recipe/save', '/recipe/delete',
  '/exchange/export', '/exchange/import', '/search',
  '.agnes.json', 'AgnesStudio', 'migration-from-tmp',
]
const missingMarkers = expectedMarkers.filter(marker => !indexJs.includes(marker))
check('lib/index.js 包含全部关键路由/常量（已接入 v14 分发）', missingMarkers.length === 0, missingMarkers.join(', '))

// ── 汇总 ─────────────────────────────────────────────────────────────────
try { rmSync(workRoot, { recursive: true, force: true }) } catch {}
console.log(`\n${failures.length === 0 ? '✅ 全部通过' : '❌ 存在失败'}：${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  console.log('失败项：\n  - ' + failures.join('\n  - '))
  process.exit(1)
}
