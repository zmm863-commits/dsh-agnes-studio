#!/usr/bin/env node
/**
 * 1.4.0 D5 · 统一 Project 层接入验证（短剧 / 队列 / 画布 / 历史 / 产物索引）。
 *
 * 用 tsdown 打一个临时入口，直接调宿主函数：
 *  - 短剧任务（remake 创建、/drama/:id/project 归属/移出）写 project_id 并回写 projects.json；
 *  - listMediaIndex 按 projectId 过滤时能命中短剧目录里的产物；
 *  - 客户端接线（队列参数/历史保存/画布保存）用源码与构建产物字符串断言。
 * 不触网；数据目录用 DSH_AGNES_STUDIO_DATA 隔离到临时目录。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const workRoot = mkdtempSync(join(tmpdir(), 'agnes-smoke-project-'))
const dataDir = join(workRoot, 'data')
process.env.DSH_AGNES_STUDIO_DATA = dataDir

let passed = 0
const failures = []
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log(`  ✅ ${label}`) } else { console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`); failures.push(label) }
}

console.log('dsh-agnes-studio 1.4.0 project-layer smoke test\n')

const entryFile = join(root, 'scripts', 'tmp-project-entry.ts')
writeFileSync(entryFile, [
  "export { handleDramaRoute, rehydrateDramas } from '../src/drama-engine.js'",
  "export { createRemakeProject } from '../src/remake-engine.js'",
  "export { listMediaIndex } from '../src/agent-tools.js'",
  "export { handleStorageRoute } from '../src/routes-storage.js'",
  "export { loadProjects } from '../src/project-engine.js'",
].join('\n'), 'utf8')
const bundleDir = join(workRoot, 'bundle')
const build = spawnSync(join(root, 'node_modules', '.bin', 'tsdown'), ['scripts/tmp-project-entry.ts', '--out-dir', bundleDir, '--format', 'esm', '--no-config', '--no-dts'], { cwd: root, encoding: 'utf8' })
try { rmSync(entryFile, { force: true }) } catch { /* ignore */ }
if (build.status !== 0) {
  console.error('bundle build failed:', (build.stdout || '') + (build.stderr || ''))
  process.exit(1)
}
const bundle = (await import('node:fs')).readdirSync(bundleDir).find(n => n.startsWith('tmp-project-entry') && n.endsWith('.mjs'))
if (!bundle) { console.error('bundle not found'); process.exit(1) }
const mod = await import(pathToFileURL(join(bundleDir, bundle)).href)

const fakeHost = {
  resolveKey: async () => 'fake-key',
  call: async () => { throw new Error('should not call upstream') },
  resolveCredential: async () => 'fake-key',
}
const v14host = { resolveKey: async () => 'fake-key', call: async () => ({}), resolveCredential: async () => 'fake-key', callVision: async () => '{}', callSpeech: async () => '' }
const callStorage = async (method, path, body) => {
  const res = await mod.handleStorageRoute({ method, path: '/agnes-studio/api' + path, url: new URL('http://x/agnes-studio/api' + path), readJson: async () => body ?? {}, host: v14host })
  return res
}

// 1) 建项目
const created = await callStorage('POST', '/project/create', { name: '项目层冒烟' })
const projectId = created?.data?.project?.id
check('创建统一项目', typeof projectId === 'string' && projectId !== '', JSON.stringify(created))

// 2) remake 创建任务时直接带 project_id
const remake = mod.createRemakeProject({ title: '复刻测试', source_name: 'src.mp4', shots: [{ start: 0, end: 2, prompt: 'p1' }, { start: 2, end: 4, prompt: 'p2' }], project_id: projectId })
check('remake 创建任务成功', remake.ok === true, JSON.stringify(remake))
const dramaId = remake.drama_id
const got = await mod.handleDramaRoute('GET', `/agnes-studio/api/drama/${dramaId}`, undefined, fakeHost)
check('短剧任务落盘 project_id', got?.data?.project_id === projectId, JSON.stringify(got?.data?.project_id))
let projects = mod.loadProjects()
check('projects.json 回写 dramaIds 引用', projects.find(p => p.id === projectId)?.refs?.dramaIds?.includes(dramaId) === true, JSON.stringify(projects.find(p => p.id === projectId)?.refs))

// 3) 已有任务归入 / 移出项目
const remake2 = mod.createRemakeProject({ title: '无项目', shots: [{ start: 0, end: 2 }] })
const dramaId2 = remake2.drama_id
const assign = await mod.handleDramaRoute('POST', `/agnes-studio/api/drama/${dramaId2}/project`, { project_id: projectId }, fakeHost)
check('POST /drama/:id/project 归入项目', assign?.data?.project_id === projectId, JSON.stringify(assign))
projects = mod.loadProjects()
check('归入后 projects.json 引用两条任务', (projects.find(p => p.id === projectId)?.refs?.dramaIds ?? []).length >= 2)
const unassign = await mod.handleDramaRoute('POST', `/agnes-studio/api/drama/${dramaId2}/project`, { project_id: '' }, fakeHost)
const got2 = await mod.handleDramaRoute('GET', `/agnes-studio/api/drama/${dramaId2}`, undefined, fakeHost)
check('空 project_id 移出项目', unassign?.data?.project_id === null && got2?.data?.project_id === undefined, JSON.stringify({ unassign: unassign?.data, task: got2?.data?.project_id }))

// 4) 产物索引：短剧目录里的文件按 task.project_id 过滤
const { mkdirSync } = await import('node:fs')
const dramaDir = join(dataDir, 'dramas', dramaId)
mkdirSync(dramaDir, { recursive: true })
writeFileSync(join(dramaDir, 'shot-1.mp4'), Buffer.from('fake-video-bytes'))
writeFileSync(join(dramaDir, 'shot-2.mp4'), Buffer.from('fake-video-bytes-2'))
const filtered = mod.listMediaIndex({ projectId, limit: 50 })
const hit = filtered.filter(i => i.source === 'dramas' && i.rel.startsWith(`dramas/${dramaId}/`))
check('产物索引按 projectId 命中短剧产物', hit.length >= 2 && hit.every(i => i.projectId === projectId), JSON.stringify(hit.map(i => ({ rel: i.rel, projectId: i.projectId }))))
const other = mod.listMediaIndex({ projectId: 'proj_not_exist', limit: 50 })
check('其它项目过滤不误伤', other.every(i => i.projectId === 'proj_not_exist'))

// 5) 客户端接线（源码/构建产物断言）
const client = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
const panelSrc = readFileSync(join(root, 'src', 'client', 'panel.tsx'), 'utf8')
const queueSrc = readFileSync(join(root, 'src', 'client', 'queue.ts'), 'utf8')
const canvasSrc = readFileSync(join(root, 'src', 'client', 'canvas.ts'), 'utf8')
check('队列参数含 projectId（图片/视频）', /projectId\?: string/.test(queueSrc) && (queueSrc.match(/projectId\?: string/g) || []).length >= 2)
check('panel 入队时快照当前统一项目', /projectId: currentUnifiedProjectId\(\)/.test(panelSrc) && /audio: supportsNativeAudio/.test(panelSrc))
check('历史保存请求带 projectId', /projectId: currentUnifiedProjectId\(\)/.test(panelSrc))
check('画布保存跟随当前项目并保留 projectId', /agnes-current-project/.test(canvasSrc) && /projectId\?: string/.test(canvasSrc) && /raw\.projectId/.test(canvasSrc))
check('client bundle 含统一项目接线', client.includes('agnes-current-project') && client.includes('projectId'))

await import('node:fs').then(fs => { try { fs.rmSync(workRoot, { recursive: true, force: true }) } catch { /* ignore */ } })
if (failures.length > 0) { console.log(`\n${failures.length} 项失败：${failures.join(' / ')}`); process.exit(1) }
console.log(`\n全部通过：${passed} passed, 0 failed`)
