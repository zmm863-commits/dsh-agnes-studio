#!/usr/bin/env node
/**
 * P8 · 1.4.0 短剧与音频客户端 UI 冒烟测试（无第三方依赖）。
 *
 * 构建后读取 lib/client.js 断言关键界面文案与宿主路由都已进包，并检查三处轮询
 * 清理（mv / toolbox / videoparse）确实不再使用裸 setTimeout 自循环。
 * 运行：npx tsdown && node build.mjs && node scripts/smoke-p8.mjs
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
const failures = []
let passed = 0

function check(label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  ✅ ${label}`)
  } else {
    failures.push(label + (detail ? ` (${detail})` : ''))
    console.log(`  ❌ ${label}${detail ? ` (${detail})` : ''}`)
  }
}

function has(text) {
  return client.includes(text)
}

function readIfExists(rel) {
  try {
    return readFileSync(join(root, rel), 'utf8')
  } catch {
    return ''
  }
}

console.log('\nP8 smoke · 短剧与音频客户端 UI\n')

// ── C1 BGM / 混音 ────────────────────────────────────────────────────────
check('C1 BGM 上传入口与混音控件', has('上传 BGM') && has('BGM 与混音') && has('当前 BGM：'))
check('C1 循环/淡入/淡出/避让/响度目标', has('循环') && has('淡入(s)') && has('淡出(s)') && has('避让') && has('响度目标(LUFS)'))
check('C1 设置走 /drama/:id/bgm 与 voice settings', has('/bgm`') || has('/bgm"'))
check('C1 混音字段随 voice settings 发送', has('bgm_loop') && has('bgm_fade_in') && has('bgm_fade_out') && has('bgm_ducking') && has('loudness_target'))

// ── C2 配音引擎 + 试听 ───────────────────────────────────────────────────
check('C2 配音引擎下拉（/audio/providers）', has('/audio/providers') && has('配音引擎'))
check('C2 未配置引擎置灰并注明 keyEnv', has('未配置（需要 {0}）') || has('keyEnv'))
check('C2 试听按钮走 /audio/preview', has('试听') && has('/audio/preview') && has('audioDataUrl'))
check('C2 试听音频元素', has('controls:!0') || has('controls: true') || has('controls:!0,src'))

// ── C3 角色声线档案 + 音色库 ─────────────────────────────────────────────
check('C3 角色声线档案编辑器', has('角色声线档案') && has('保存声线'))
check('C3 声线包含 provider / voice_id / 语速 / 情绪', has('voice_id') && has('语速') && has('情绪') && has('音高'))
check('C3 音色库弹窗：保存当前声线 / 删除', has('音色库') && has('保存当前声线') && has('套用') && has('删除'))
check('C3 音色设计走 /audio/voice-design', has('音色设计') && has('/audio/voice-design'))
check('C3 音色复刻走 /audio/voice-clone 并显示可读错误', has('音色复刻') && has('/audio/voice-clone') && has('音色复刻失败'))
check('C3 音色库持久化接口', has('/audio/voice/save') && has('/audio/voice/delete'))
check('C3 anchor 面板含 provider 下拉与声线档案/试听', has('声线档案') && has('自定义声线…') && has('试听'))

// ── C4 配音先行 ──────────────────────────────────────────────────────────
check('C4 配音先行按钮与接口', has('配音先行') && has('/voice-first'))
check('C4 展示 durationMs/videoSec/overSec/suggestedSec', has('durationMs') && has('videoSec') && has('overSec') && has('suggestedSec'))
check('C4 超出标红并显示 suggestedSec', has('超出 {0}s · 建议 {1}s'))
check('C4 停顿/语速字段随设置保存', has('pause_ms') && has('speech_rate') && has('reaction_tail'))

// ── C5 字幕样式 ──────────────────────────────────────────────────────────
check('C5 字幕样式下拉', has('字幕样式') && has('竖排') && has('影院') && has('双语') && has('卡拉 OK'))
check('C5 字幕样式走 /subtitle-style', has('/subtitle-style') && has('karaoke'))

// ── C6 逐镜音频编辑 ──────────────────────────────────────────────────────
check('C6 逐镜 audio_fx 下拉', has('对白滤镜') && has('audio_fx') && has('telephone') && has('auditorium') && has('echo') && has('robot'))
check('C6 逐镜 sfx 简易编辑', has('音效') && has('whoosh') && has('riser') && has('impact') && has('heartbeat') && has('ambience') && has('添加音效'))
check('C6 保存走 /drama/:id/shot', has('shot_index') && has('/shot'))
check('C6 / A8 逐镜说话人输入', has('说话人') && has('保存说话人') && has('dialogue_speaker'))

// ── C7 对口型 ────────────────────────────────────────────────────────────
check('C7 对口型开关 + provider wan/sync', has('开启对口型') && has('lipsync_provider') && has('Wan2.2-S2V') && has('Sync.so'))
check('C7 公网图片/视频 URL 输入与提示', has('lipsync_image_url') && has('lipsync_video_url') && has('形象图公网 URL') && has('视频公网 URL'))
check('C7 缺公网 URL / Key 的明确提示', has('未提供公网 URL 会明确失败') && has('QWEN_API_KEY') && has('SYNC_API_KEY'))
check('C7 任务失败显示 task.error', has('taskError') && has('status.error || taskError'))

// ── C8 多语言 ────────────────────────────────────────────────────────────
check('C8 语言选择 zh/en/ja/ko/es', has('zh') && has('en') && has('ja') && has('ko') && has('es') && has('语言'))
check('C8 翻译台词按钮与结果行', has('翻译台词') && has('/translate') && has('未返回译文'))
check('C8 配音设置带 language', has('language: next') && has('language: lang'))

// ── C9 曲库 + 音乐生成 ───────────────────────────────────────────────────
check('C9 曲库列表 /music/library', has('/music/library') && has('曲库为空') && has('使用曲库 BGM'))
check('C9 上传到曲库 /music/upload', has('上传到曲库') && has('/music/upload'))
check('C9 生成音乐弹窗 + 轮询 /music/status', has('生成音乐') && has('/music/generate') && has('/music/status') && has('纯音乐'))

// ── D6 批注 + 版本对比 ───────────────────────────────────────────────────
check('D6 版本批注面板', has('版本批注') && has('添加批注') && has('保存批注') && has('批注内容不能为空'))
check('D6 解决/删除批注走 /comment', has('重新打开') && has('/comment') && has('comment_id'))
check('D6 批注时间码/分类/严重级', has('timecodeStart') && has('timecodeEnd') && has('严重级') && has('分类') && has('阻断'))
check('D6 点击批注尝试 seek（data-agdr-video）', has('data-agdr-video') && has('currentTime') && has('seekShotVideo'))
check('D6 导出批注 CSV', has('导出批注 CSV') && has('/comments/export') && has('downloadTextFile'))
check('D6 版本对比：勾选两个版本并排视频 + 差异字段', has('版本对比') && has('勾选两个版本并排对比') && has('种子') && has('模型') && has('提示词') && has('模式') && has('versionMediaUrl'))
check('D6 批注按版本挂载（VideoVersion.comments）', has('comments') && has('versions'))

// ── D8 交换格式 ──────────────────────────────────────────────────────────
check('D8 导出镜头表 CSV / EDL / FCPXML', has('导出镜头表 CSV') && has('导出 EDL') && has('导出 FCPXML') && has('/exchange/export'))
check('D8 导入 Fountain/FDX', has('导入 Fountain / FDX') && has('导入 Fountain/FDX') && has('/exchange/import'))
check('D8 导入 scenes 填入剧本', has('填入剧本编辑框') && has('scenesToScriptText'))

// ── E3 剪映导出 ──────────────────────────────────────────────────────────
check('E3 导出剪映草稿（beta）', has('导出剪映草稿（beta）') && has('/jianying/export') && has('draft'))
check('E3 导出剪辑素材包', has('导出剪辑素材包') && has('clip-pack'))
check('E3 下载走 downloadViaFileActions 并显示 note/beta 提示', has('downloadViaFileActions') && has('剪映草稿为 beta'))
check('E3 导出请求带 drama_id', has('drama_id: dramaId') || has('drama_id:task.drama_id') || has('drama_id:task'))

// ── E4 成片质检 ──────────────────────────────────────────────────────────
check('E4 成片质检按钮 + 轻确认（费用提示）', has('成片质检') && has('确认质检') && has('会调用视觉/语音模型，可能产生费用'))
check('E4 质检走 /recon/check', has('/recon/check'))
check('E4 展示 issues 徽标/镜号/描述/skipped/summary', has('阻断 {0} · 警告 {1} · 提示 {2} · 已检查 {3} 镜') && has('已跳过（{0}）') && has('质检结果只作建议'))
check('E4 镜号可点击定位镜头', has('data-agdr-shot') && has('locateShot') && has('scrollIntoView'))

// ── E5 视频解析镜头清单 → 复刻项目 ──────────────────────────────────────
check('E5 镜头清单区块', has('镜头清单') && has('已勾选 {0}/{1} 镜'))
check('E5 起止 ±0.1s 微调', has('起点') && has('终点') && has('0.1') && has('adjustDraftTime'))
check('E5 勾选：全选/反选/合并相邻/删除所选', has('全选') && has('反选') && has('合并相邻') && has('删除所选') && has('mergeAdjacentDrafts'))
check('E5 导出 JSON/CSV（客户端生成下载）', has('导出 JSON') && has('导出 CSV') && has('remakeDraftsToCsv'))
check('E5 用此清单新建复刻项目 → /remake/create', has('用此清单新建复刻项目') && has('/remake/create') && has('shots:') && has('duration_sec'))
check('E5 成功后 openPanelPage("storyboard")', has('openPanelPage') && has('storyboard'))

// ── A8 轮询清理 ──────────────────────────────────────────────────────────
for (const rel of ['src/client/mv-panel.tsx', 'src/client/toolbox-panel.tsx', 'src/client/videoparse-panel.tsx']) {
  const src = readIfExists(rel)
  check(`${rel} 轮询带 alive/seq/定时器清理`, src.includes('pollSeq') && src.includes('alive.current') && src.includes('clearTimeout') && src.includes('pollTimer'))
  check(`${rel} 无裸 setTimeout(pollStatus) 自循环`, src.includes('setTimeout(pollStatus') === false && src.includes('pollTimer.current = setTimeout'))
}

// ── C10 素材音频清洗 ─────────────────────────────────────────────────────
check('C10 音频清洗区块（preset 三档 / audio/clean）', has('素材音频清洗') && has('音频清洗') && has('/audio/clean') && has('轻度') && has('标准') && has('强力'))
check('C10 显示结果链接/audio 播放', has('清洗结果') && has('result.url') && has('下载结果'))
check('C10 明确不支持去混响与人声分离', has('去混响与人声分离明确不支持'))

// ── 宿主接口接线核对（客户端确实调了这些路由）─────────────────────────────
const endpoints = [
  '/audio/providers', '/audio/preview', '/audio/voice/save', '/audio/voice/delete', '/audio/voice-design',
  '/audio/voice-clone', '/audio/clean', '/music/library', '/music/upload', '/music/generate', '/music/status',
  '/voice-first', '/translate', '/subtitle-style', '/comment', '/comments/export',
  '/exchange/export', '/exchange/import', '/jianying/export', '/recon/check', '/remake/create',
]
const missingEndpoints = endpoints.filter((e) => !client.includes(e))
check('P8 客户端接齐全部宿主路由', missingEndpoints.length === 0, missingEndpoints.join(', '))

console.log('')
if (failures.length > 0) {
  console.log(`FAILED: ${failures.length} check(s) — ${failures.join('; ')}`)
  process.exit(1)
}
console.log(`P8 smoke: ${passed} checks passed.`)
