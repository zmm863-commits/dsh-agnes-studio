#!/usr/bin/env node
/**
 * 1.4.0 V2 · 格式验证包（剪映草稿 / EDL / FCPXML / CSV）
 *
 * 目标：本机没有剪映专业版、Final Cut Pro、Premiere、DaVinci Resolve，用「公开真实草稿结构对照
 * + 开源解析库实际加载 + OpenTimelineIO 回读」做到没有桌面 NLE 时最硬的验证。
 *
 * 验证内容：
 *   E3 剪映草稿：
 *     - 用 exportJianyingDraft() 生成真实感任务（2 个已通过镜头 + 配音 + BGM + 字幕）的 zip；
 *     - Node 侧按真实剪映草稿（pyJianYingDraft 模板 + GitHub 真实 draft_content.json 样例）
 *       做字段/类型/引用/时间线断言（不依赖 Python）；
 *     - 若装了 pyJianYingDraft：解压草稿文件夹后用 DraftFolder.load_template() 实际加载，
 *       校验轨道/片段/素材引用，再 dumps() 往返一次。
 *   E3 剪辑素材包：zip 条目、CRC、时间线.edl（CMX3600 30fps）用 OTIO 回读。
 *   D8 交换导出：真实感 3 镜头任务导出 CSV / EDL / FCPXML；
 *     - Node 侧断言 CMX3600 头、事件行、时码、ASCII、FCPXML 结构；
 *     - 若装了 opentimelineio + cmx_3600/fcpx_xml 适配器：回读并断言轨道/片段/时长/媒体引用。
 *
 * 可选 Python 依赖（本脚本不会联网安装；缺失时该步骤 SKIP 并说明）：
 *   python3 -m pip install opentimelineio opentimelineio-plugins otio-fcpx-xml-adapter
 *   python3 -m pip install pymediainfo pyjianyingdraft
 *   （PyPI 不可达时也可克隆源码：
 *     git clone --depth 1 https://github.com/GuanYixuan/pyJianYingDraft /tmp/pyJianYingDraft
 *     python3 -m pip install --no-deps /tmp/pyJianYingDraft && python3 -m pip install pymediainfo
 *    本脚本会自动把 /tmp/pyJianYingDraft 加入 PYTHONPATH；也可设 PYJIANYINGDRAFT_SRC=<仓库路径>）
 *   注意：pyJianYingDraft 导入时依赖 pymediainfo（即使只做草稿加载）。
 *
 * ffmpeg 缺失时：用非空占位文件，时长走版本时长/镜头时长兜底；草稿结构验证仍然有效。
 * 环境变量：KEEP_VALIDATE_TMP=1 保留临时目录；PYTHON 指定 Python；AGNES_FFMPEG 指定 ffmpeg。
 *
 * 运行：node scripts/validate-formats.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const baseTmp = mkdtempSync(join(tmpdir(), 'dsh-format-validate-'))
const dataRoot = join(baseTmp, 'agnes-data')
// 隔离 dataRoot（必须在加载引擎模块之前设置），不碰用户真实产物库。
process.env.DSH_AGNES_STUDIO_DATA = dataRoot
process.env.TMPDIR = baseTmp
process.env.TMP = baseTmp
process.env.TEMP = baseTmp

const stats = { passed: 0, failed: 0, skipped: 0 }
const failures = []
const check = (label, ok, detail) => {
  if (ok) { stats.passed += 1; console.log(`  ✅ ${label}`) }
  else {
    stats.failed += 1
    failures.push(label)
    console.log(`  ❌ ${label}${detail !== undefined && detail !== '' ? ' — ' + String(detail).slice(0, 700) : ''}`)
  }
}
const skip = (label, reason) => {
  stats.skipped += 1
  console.log(`  ⏭️  ${label}（SKIP：${String(reason).slice(0, 500)}）`)
}
const section = title => console.log(`\n— ${title} —`)
const run = (cmd, args, timeout = 180000, env = process.env) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout, cwd: root, env })
  if (r.error) return { status: -1, stdout: r.stdout || '', stderr: String(r.error.message || r.error) }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const ffmpegBin = process.env.AGNES_FFMPEG || 'ffmpeg'

// ── 最小 ZIP 读取器（只读我们自己的包，同时校验 CRC 与解压大小）────────────────
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}
function readZipEntries(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 结束记录')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  const entries = new Map()
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('中央目录损坏')
    const method = buf.readUInt16LE(off + 10)
    const crc = buf.readUInt32LE(off + 16)
    const compSize = buf.readUInt32LE(off + 20)
    const uncompSize = buf.readUInt32LE(off + 24)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8')
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`本地文件头损坏：${name}`)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    const data = method === 8 ? inflateRawSync(comp) : Buffer.from(comp)
    if (data.length !== uncompSize) throw new Error(`解压大小不符：${name}`)
    if (crc32(data) !== crc) throw new Error(`CRC 不符：${name}`)
    entries.set(name, data)
    off += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

// ── Python 辅助 ───────────────────────────────────────────────────────────────
const pyFallback = process.env.PYJIANYINGDRAFT_SRC
  || (existsSync('/tmp/pyJianYingDraft/pyJianYingDraft') ? '/tmp/pyJianYingDraft' : '')
const pyEnv = { ...process.env }
if (pyFallback) pyEnv.PYTHONPATH = [pyFallback, pyEnv.PYTHONPATH].filter(Boolean).join(delimiter)
const pythonBin = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

function runPython(code, args = [], timeout = 120000) {
  const r = spawnSync(pythonBin, ['-c', code, ...args], {
    encoding: 'utf8',
    cwd: root,
    env: pyEnv,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (r.error) return { error: r.error, status: -1, stdout: r.stdout || '', stderr: String(r.error.message || r.error) }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}
function parseJsonOutput(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/).filter(l => l.trim() !== '')
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]) } catch { /* try previous line */ }
  }
  return null
}

const PY_PROBE = String.raw`
import json
out = {}
try:
    import pyJianYingDraft  # noqa: F401
    out['pyJianYingDraft'] = True
except Exception as e:
    out['pyJianYingDraft'] = False
    out['pyError'] = type(e).__name__ + ': ' + str(e)[:200]
try:
    import opentimelineio as otio
    names = set(otio.adapters.available_adapter_names())
    out['otio'] = True
    out['cmx_3600'] = 'cmx_3600' in names
    out['fcpx_xml'] = 'fcpx_xml' in names
except Exception as e:
    out['otio'] = False
    out['otioError'] = type(e).__name__ + ': ' + str(e)[:200]
print(json.dumps(out, ensure_ascii=False))
`

const PY_DRAFT_LOAD = String.raw`
import importlib.metadata, json, os, sys
root, name, expected_path = sys.argv[1], sys.argv[2], sys.argv[3]
expected = json.load(open(expected_path, encoding='utf-8'))

def need(cond, msg):
    if not cond:
        raise AssertionError(msg)

try:
    from pyJianYingDraft import DraftFolder
    import pyJianYingDraft
    try:
        version = importlib.metadata.version('pyjianyingdraft')
    except Exception:
        version = 'unknown'
    script = DraftFolder(root).load_template(name)
    need(script.width == expected['width'], 'width: %r != %r' % (script.width, expected['width']))
    need(script.height == expected['height'], 'height: %r != %r' % (script.height, expected['height']))
    need(float(script.fps) == float(expected['fps']), 'fps: %r != %r' % (script.fps, expected['fps']))
    need(script.duration == expected['duration'], 'duration: %r != %r' % (script.duration, expected['duration']))
    tracks = script.imported_tracks
    need(len(tracks) == len(expected['trackTypes']), 'track count: %d != %d' % (len(tracks), len(expected['trackTypes'])))
    need([t.track_type.name for t in tracks] == expected['trackTypes'], 'track types mismatch: %r' % ([t.track_type.name for t in tracks],))
    need([t.name for t in tracks] == expected['trackNames'], 'track names mismatch: %r' % ([t.name for t in tracks],))
    need([len(t.segments) for t in tracks] == expected['segmentCounts'], 'segment counts mismatch: %r' % ([len(t.segments) for t in tracks],))
    mats = script.imported_materials
    for kind, count in expected['materialCounts'].items():
        need(len(mats.get(kind, [])) == count, 'materials.%s: %d != %d' % (kind, len(mats.get(kind, [])), count))
    buckets = {kind: {m['id'] for m in items} for kind, items in mats.items() if isinstance(items, list)}
    kind_of = {'video': 'videos', 'audio': 'audios', 'text': 'texts'}
    for ti, track in enumerate(tracks):
        need([seg.target_timerange.start for seg in track.segments] == expected['trackTargetStarts'][ti], 'track %d target starts mismatch' % ti)
        need([seg.target_timerange.duration for seg in track.segments] == expected['trackTargetDurations'][ti], 'track %d target durations mismatch' % ti)
        for seg in track.segments:
            bucket = kind_of[track.track_type.name]
            need(seg.material_id in buckets.get(bucket, set()), 'segment material_id %r not in materials.%s' % (seg.material_id, bucket))
            for ref in seg.raw_data.get('extra_material_refs', []):
                need(ref in buckets.get('speeds', set()), 'dangling extra_material_ref %r' % (ref,))
    for tm in mats.get('texts', []):
        content = json.loads(tm['content'])
        need(isinstance(content.get('styles'), list) and len(content['styles']) > 0, 'text material content has no styles')
        need(content['styles'][0]['range'][1] == len(content['text']), 'text style range mismatch')
    dumped = json.loads(script.dumps())
    need(len(dumped.get('tracks', [])) == len(tracks), 'dumps() lost tracks')
    need(len(dumped.get('materials', {}).get('videos', [])) == expected['materialCounts']['videos'], 'dumps() lost video materials')
    evidence = [
        'pyJianYingDraft ' + version + ' DraftFolder.load_template 加载成功',
        'width=%d height=%d fps=%s duration=%d' % (script.width, script.height, script.fps, script.duration),
        'tracks=' + ', '.join('%s:%s(%d)' % (t.track_type.name, t.name, len(t.segments)) for t in tracks),
        'materials=' + ', '.join('%s:%d' % (k, len(mats[k])) for k in ['videos', 'audios', 'texts', 'speeds'] if k in mats),
        'dumps() 往返 OK：tracks=%d' % len(dumped.get('tracks', [])),
    ]
    print(json.dumps({'ok': True, 'evidence': evidence}, ensure_ascii=False))
except SystemExit:
    raise
except Exception as e:
    print('FAIL: ' + type(e).__name__ + ': ' + str(e), file=sys.stderr)
    sys.exit(1)
`

const PY_OTIO_CHECK = String.raw`
import json, re, sys, xml.etree.ElementTree as ET
expected = json.load(open(sys.argv[1], encoding='utf-8'))
edl_path, fcpxml_path, pack_edl_path = sys.argv[2], sys.argv[3], sys.argv[4]

def need(cond, msg):
    if not cond:
        raise AssertionError(msg)

def timecode(frames, fps):
    frames = max(0, int(frames))
    f = frames % fps
    total_seconds = frames // fps
    return '%02d:%02d:%02d:%02d' % ((total_seconds // 3600) % 100, (total_seconds // 60) % 60, total_seconds % 60, f)

try:
    import opentimelineio as otio
    names = set(otio.adapters.available_adapter_names())
    need('cmx_3600' in names, 'OTIO cmx_3600 adapter missing')
    need('fcpx_xml' in names, 'OTIO fcpx_xml adapter missing')
    ev = []

    # ── EDL（exchange-engine，25fps，3 镜头）──
    edl_text = open(edl_path, encoding='utf-8').read()
    need(edl_text.isascii(), 'EDL should be ASCII-only')
    lines = edl_text.splitlines()
    need(lines[0] == 'TITLE: ' + expected['edl']['title'], 'EDL TITLE mismatch: %r' % lines[0])
    need(lines[1] == 'FCM: NON-DROP FRAME', 'EDL FCM mismatch')
    event_re = re.compile(r'^(\d{3})\s+(\S+)\s+V\s+C\s+(\d{2}:\d{2}:\d{2}:\d{2})\s+(\d{2}:\d{2}:\d{2}:\d{2})\s+(\d{2}:\d{2}:\d{2}:\d{2})\s+(\d{2}:\d{2}:\d{2}:\d{2})\s*$', re.M)
    events = event_re.findall(edl_text)
    need(len(events) == len(expected['edl']['shots']), 'EDL event line count: %d' % len(events))
    exp_events = []
    total = 0
    for i, shot in enumerate(expected['edl']['shots']):
        exp_events.append(('%03d' % (i + 1), 'R%03d' % (i + 1), timecode(0, 25), timecode(shot['frames'], 25), timecode(total, 25), timecode(total + shot['frames'], 25)))
        total += shot['frames']
    need(events == exp_events, 'EDL event/timecode mismatch: %r != %r' % (events, exp_events))
    need(total == expected['edl']['totalFrames'], 'EDL total frames mismatch')
    need(edl_text.count('* FROM CLIP NAME:') == len(expected['edl']['shots']), 'EDL FROM CLIP NAME count')
    need(edl_text.count('* FROM FILE:') == sum(1 for s in expected['edl']['shots'] if s.get('mediaRel')), 'EDL FROM FILE count')
    edl_tl = otio.adapters.read_from_string(edl_text, adapter_name='cmx_3600', rate=25)
    need(edl_tl.name == expected['edl']['title'], 'OTIO EDL timeline name: %r' % edl_tl.name)
    need(len(edl_tl.tracks) == 1, 'OTIO EDL track count: %d' % len(edl_tl.tracks))
    edl_track = edl_tl.tracks[0]
    need(edl_track.kind == otio.schema.TrackKind.Video, 'OTIO EDL track kind: %r' % edl_track.kind)
    need(len(edl_track) == len(expected['edl']['shots']), 'OTIO EDL clip count: %d' % len(edl_track))
    for clip, shot in zip(list(edl_track), expected['edl']['shots']):
        need(clip.name == shot['name'], 'OTIO EDL clip name: %r != %r' % (clip.name, shot['name']))
        need(abs(clip.source_range.duration.value - shot['frames']) < 1e-6, 'OTIO EDL clip duration: %r' % clip.source_range.duration)
        need(abs(clip.source_range.duration.rate - 25) < 1e-9, 'OTIO EDL clip rate: %r' % clip.source_range.duration.rate)
        if shot.get('mediaRel'):
            need(isinstance(clip.media_reference, otio.schema.ExternalReference), 'OTIO EDL media ref type for %s' % shot['name'])
            need(clip.media_reference.target_url == shot['mediaRel'], 'OTIO EDL media url: %r != %r' % (clip.media_reference.target_url, shot['mediaRel']))
        else:
            need(isinstance(clip.media_reference, otio.schema.MissingReference), 'OTIO EDL media ref should be missing for %s' % shot['name'])
    need(abs(edl_tl.duration().value - expected['edl']['totalFrames']) < 1e-6 and abs(edl_tl.duration().rate - 25) < 1e-9, 'OTIO EDL duration: %r' % edl_tl.duration())
    ev.append('EDL(CMX3600/25fps): tracks=%d clips=%d duration=%s/%s media_refs=%d' % (
        len(edl_tl.tracks), len(edl_track), edl_tl.duration().value, edl_tl.duration().rate,
        sum(1 for c in edl_track if isinstance(c.media_reference, otio.schema.ExternalReference))))

    # ── FCPXML（exchange-engine，25fps，3 镜头）──
    xml_text = open(fcpxml_path, encoding='utf-8').read()
    need('<!DOCTYPE fcpxml>' in xml_text, 'FCPXML DOCTYPE missing')
    xml_root = ET.fromstring(xml_text)
    need(xml_root.tag == 'fcpxml' and xml_root.get('version') == '1.9', 'FCPXML root/version: %r' % xml_root.get('version'))
    resources = xml_root.find('resources')
    need(resources is not None, 'FCPXML resources missing')
    fmt = resources.find('format')
    need(fmt is not None and fmt.get('frameDuration') == '1/25s' and fmt.get('width') == '1920' and fmt.get('height') == '1080', 'FCPXML format mismatch')
    assets = resources.findall('asset')
    need(len(assets) == len(expected['edl']['shots']), 'FCPXML asset count: %d' % len(assets))
    need([a.get('id') for a in assets] == ['r%d' % (i + 2) for i in range(len(assets))], 'FCPXML asset ids')
    for asset, shot in zip(assets, expected['edl']['shots']):
        need(asset.get('start') == '0s', 'FCPXML asset start')
        need(asset.get('duration') == '%d/25s' % shot['frames'], 'FCPXML asset duration: %r' % asset.get('duration'))
        need(asset.get('hasVideo') == '1', 'FCPXML asset hasVideo')
        if shot.get('src'):
            need(asset.get('src') == shot['src'], 'FCPXML asset src: %r != %r' % (asset.get('src'), shot['src']))
        else:
            need(asset.get('src') is None, 'FCPXML asset src should be absent for shot without file')
    sequence = xml_root.find('./library/event/project/sequence')
    need(sequence is not None, 'FCPXML sequence missing')
    need(sequence.get('duration') == '%d/25s' % expected['edl']['totalFrames'], 'FCPXML sequence duration: %r' % sequence.get('duration'))
    need(sequence.get('format') == 'r1' and sequence.get('tcFormat') == 'NDF', 'FCPXML sequence format/tcFormat')
    spine = sequence.find('spine')
    need(spine is not None, 'FCPXML spine missing')
    asset_clips = spine.findall('asset-clip')
    need(len(asset_clips) == len(expected['edl']['shots']), 'FCPXML asset-clip count: %d' % len(asset_clips))
    need([c.get('ref') for c in asset_clips] == ['r%d' % (i + 2) for i in range(len(asset_clips))], 'FCPXML asset-clip refs')
    offset_frames = 0
    for clip_el, shot in zip(asset_clips, expected['edl']['shots']):
        need(clip_el.get('name') == shot['name'], 'FCPXML asset-clip name: %r' % clip_el.get('name'))
        need(clip_el.get('offset') == ('0s' if offset_frames == 0 else '%d/25s' % offset_frames), 'FCPXML asset-clip offset: %r' % clip_el.get('offset'))
        need(clip_el.get('duration') == '%d/25s' % shot['frames'], 'FCPXML asset-clip duration: %r' % clip_el.get('duration'))
        need(clip_el.get('start') == '0s' and clip_el.get('tcFormat') == 'NDF', 'FCPXML asset-clip start/tcFormat')
        offset_frames += shot['frames']
    fcpx_result = otio.adapters.read_from_string(xml_text, adapter_name='fcpx_xml')
    fcpx_timeline = fcpx_result[0] if isinstance(fcpx_result, otio.schema.SerializableCollection) else fcpx_result
    need(isinstance(fcpx_timeline, otio.schema.Timeline), 'OTIO fcpx_xml result is not a Timeline: %r' % type(fcpx_result))
    need(len(fcpx_timeline.tracks) == 1, 'OTIO FCPXML track count: %d' % len(fcpx_timeline.tracks))
    fcpx_track = fcpx_timeline.tracks[0]
    need(len(fcpx_track) == len(expected['edl']['shots']), 'OTIO FCPXML clip count: %d' % len(fcpx_track))
    for clip, shot in zip(list(fcpx_track), expected['edl']['shots']):
        need(clip.name == shot['name'], 'OTIO FCPXML clip name: %r != %r' % (clip.name, shot['name']))
        need(abs(clip.source_range.duration.value - shot['frames']) < 1e-6, 'OTIO FCPXML clip duration: %r' % clip.source_range.duration)
        need(abs(clip.source_range.duration.rate - 25) < 1e-9, 'OTIO FCPXML clip rate: %r' % clip.source_range.duration.rate)
        if shot.get('src'):
            need(isinstance(clip.media_reference, otio.schema.ExternalReference), 'OTIO FCPXML media ref type for %s' % shot['name'])
            need(clip.media_reference.target_url == shot['src'], 'OTIO FCPXML media url: %r != %r' % (clip.media_reference.target_url, shot['src']))
        else:
            need(isinstance(clip.media_reference, otio.schema.MissingReference), 'OTIO FCPXML media ref should be missing for %s' % shot['name'])
    need(abs(fcpx_timeline.duration().value - expected['edl']['totalFrames']) < 1e-6 and abs(fcpx_timeline.duration().rate - 25) < 1e-9, 'OTIO FCPXML duration: %r' % fcpx_timeline.duration())
    ev.append('FCPXML(1.9/25fps): timelines=1 tracks=%d clips=%d duration=%s/%s assets=%d src_refs=%d' % (
        len(fcpx_timeline.tracks), len(fcpx_track), fcpx_timeline.duration().value, fcpx_timeline.duration().rate,
        len(assets), sum(1 for c in fcpx_track if isinstance(c.media_reference, otio.schema.ExternalReference))))

    # ── 剪辑素材包里的 时间线.edl（30fps，2 镜头）──
    pack_text = open(pack_edl_path, encoding='utf-8').read()
    pack_lines = pack_text.splitlines()
    need(pack_lines[0] == 'TITLE: ' + expected['pack']['edl']['title'], 'pack EDL TITLE mismatch: %r' % pack_lines[0])
    need(pack_lines[1] == 'FCM: NON-DROP FRAME', 'pack EDL FCM mismatch')
    pack_events = event_re.findall(pack_text)
    need(len(pack_events) == len(expected['pack']['edl']['shots']), 'pack EDL event line count: %d' % len(pack_events))
    pack_total = 0
    for i, shot in enumerate(expected['pack']['edl']['shots']):
        need(pack_events[i][0] == '%03d' % (i + 1), 'pack EDL event number')
        need(pack_events[i][1] == 'R%03d' % (i + 1), 'pack EDL reel name: %r' % pack_events[i][1])
        need(pack_events[i][2] == timecode(0, 30) and pack_events[i][3] == timecode(shot['frames'], 30), 'pack EDL source timecode')
        need(pack_events[i][4] == timecode(pack_total, 30) and pack_events[i][5] == timecode(pack_total + shot['frames'], 30), 'pack EDL record timecode')
        need(('* FROM CLIP NAME: ' + shot['name']) in pack_text, 'pack EDL clip name %s' % shot['name'])
        need(('* FROM FILE: ' + shot['media']) in pack_text, 'pack EDL FROM FILE %s' % shot['media'])
        pack_total += shot['frames']
    need(pack_total == expected['pack']['edl']['totalFrames'], 'pack EDL total frames mismatch')
    pack_tl = otio.adapters.read_from_string(pack_text, adapter_name='cmx_3600', rate=30)
    need(pack_tl.name == expected['pack']['edl']['title'], 'OTIO pack EDL timeline name: %r' % pack_tl.name)
    need(len(pack_tl.tracks) == 1, 'OTIO pack EDL track count')
    pack_track = pack_tl.tracks[0]
    need(len(pack_track) == len(expected['pack']['edl']['shots']), 'OTIO pack EDL clip count')
    for clip, shot in zip(list(pack_track), expected['pack']['edl']['shots']):
        need(clip.name == shot['name'], 'OTIO pack EDL clip name: %r != %r' % (clip.name, shot['name']))
        need(abs(clip.source_range.duration.value - shot['frames']) < 1e-6, 'OTIO pack EDL clip duration: %r' % clip.source_range.duration)
        need(abs(clip.source_range.duration.rate - 30) < 1e-9, 'OTIO pack EDL clip rate: %r' % clip.source_range.duration.rate)
        need(isinstance(clip.media_reference, otio.schema.ExternalReference), 'OTIO pack EDL media ref type')
        need(clip.media_reference.target_url == shot['media'], 'OTIO pack EDL media url: %r != %r' % (clip.media_reference.target_url, shot['media']))
    need(abs(pack_tl.duration().value - expected['pack']['edl']['totalFrames']) < 1e-6 and abs(pack_tl.duration().rate - 30) < 1e-9, 'OTIO pack EDL duration: %r' % pack_tl.duration())
    ev.append('pack 时间线.edl(CMX3600/30fps): tracks=%d clips=%d duration=%s/%s media_refs=%d' % (
        len(pack_tl.tracks), len(pack_track), pack_tl.duration().value, pack_tl.duration().rate,
        sum(1 for c in pack_track if isinstance(c.media_reference, otio.schema.ExternalReference))))

    print(json.dumps({'ok': True, 'evidence': ev}, ensure_ascii=False))
except SystemExit:
    raise
except Exception as e:
    print('FAIL: ' + type(e).__name__ + ': ' + str(e), file=sys.stderr)
    sys.exit(1)
`

async function main() {
  console.log('dsh-agnes-studio 格式验证（剪映草稿 / EDL / FCPXML / CSV）\n')

  // ── 0. 编译 ──────────────────────────────────────────────────────────────
  section('编译 src 模块（tsdown 临时 bundle）')
  const entryFile = join(baseTmp, 'format-entry.ts')
  const srcAbs = name => JSON.stringify(join(root, 'src', name).replace(/\\/g, '/'))
  writeFileSync(entryFile, [
    `export * as exchange from ${srcAbs('exchange-engine.ts')}`,
    `export * as jianying from ${srcAbs('jianying-engine.ts')}`,
    '',
  ].join('\n'), 'utf8')
  const buildDir = join(baseTmp, 'build')
  const build = run(npx, ['tsdown', entryFile, '--out-dir', buildDir, '--format', 'esm', '--no-dts'], 180000)
  const outFile = join(buildDir, 'format-entry.js')
  check('tsdown 打包 exchange-engine + jianying-engine', build.status === 0 && existsSync(outFile), (build.stderr || build.stdout).slice(-400))
  if (!existsSync(outFile)) return
  const mod = await import(pathToFileURL(outFile).href)
  check('导出函数可用（exportDramaExchange / exportJianyingDraft / exportClipPack）',
    typeof mod.exchange.exportDramaExchange === 'function'
    && typeof mod.jianying.exportJianyingDraft === 'function'
    && typeof mod.jianying.exportClipPack === 'function')

  // ── 1. 夹具：真实感 3 镜头任务 ──────────────────────────────────────────
  section('生成夹具（3 镜头，4s / 2.5s / 3s；2 个已通过镜头 + 配音 + BGM + 字幕）')
  const dramaId = 'ep_fmt'
  const dramaDir = join(dataRoot, 'dramas', dramaId)
  mkdirSync(dramaDir, { recursive: true })
  const video1 = join(dramaDir, 'shot-1__v1.mp4')
  const video2 = join(dramaDir, 'shot-2__v1.mp4')
  const voice1 = join(dramaDir, 'voice-1.wav')
  const voice2 = join(dramaDir, 'voice-2.wav')
  const bgm = join(dramaDir, 'bgm.wav')
  const srtText = [
    '1',
    '00:00:00,200 --> 00:00:01,200',
    '第一个镜头',
    '',
    '2',
    '00:00:04,200 --> 00:00:05,200',
    '第二个镜头',
    '',
  ].join('\n')
  writeFileSync(join(dramaDir, 'final.srt'), srtText, 'utf8')

  const ffmpegProbe = run(ffmpegBin, ['-version'], 15000)
  let realMedia = false
  if (ffmpegProbe.status === 0) {
    let mediaOk = true
    const mediaCalls = [
      ['-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=4:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video1],
      ['-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2.5:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video2],
      ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-ar', '16000', '-ac', '1', voice1],
      ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-ar', '16000', '-ac', '1', voice2],
      ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=6.5', '-ar', '16000', '-ac', '1', bgm],
    ]
    for (const args of mediaCalls) {
      const r = run(ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], 60000)
      if (r.status !== 0) { mediaOk = false; console.log('    ffmpeg 失败：' + (r.stderr || '').slice(-300)) }
    }
    realMedia = mediaOk
    check('ffmpeg 生成 4s/2.5s 视频与 4s/2.5s/6.5s 音频夹具', mediaOk)
  } else {
    skip('ffmpeg 生成真实媒体夹具', '未找到 ffmpeg：改用非空占位文件，时长走 version.duration/镜头时长兜底；草稿 JSON 结构验证仍有效')
  }
  // 无论 ffmpeg 是否可用，保证五个素材文件存在且非空（导出器要求文件存在）
  for (const file of [video1, video2, voice1, voice2, bgm]) {
    if (!existsSync(file) || statSync(file).size === 0) writeFileSync(file, Buffer.alloc(2048, 0))
  }

  const now = Date.now()
  const shots = [
    {
      shot_index: 1, shot_id: 'SHOT-EP001-001', scene_desc: '红色背景画面', characters: ['女主'], action: '主角推门',
      camera: '中景', camera_movement: { type: '固定', intent: '稳定' }, dialogue: '第一个镜头', prompt_en: 'red frame',
      transition: { type: '', description: '' }, duration_sec: 4, audio_file: 'voice-1.wav',
    },
    {
      shot_index: 2, shot_id: 'SHOT-EP001-002', scene_desc: '蓝色背景画面', characters: ['女主'], action: '转身离开',
      camera: '近景', camera_movement: { type: '平移', intent: '跟随' }, dialogue: '第二个镜头', prompt_en: 'blue frame',
      transition: { type: '', description: '' }, duration_sec: 2.5, audio_file: 'voice-2.wav',
    },
    {
      shot_index: 3, shot_id: 'SHOT-EP001-003', scene_desc: '第三镜（无通过版本）', characters: [], action: '远景收束',
      camera: '远景', camera_movement: { type: '固定', intent: '收束' }, dialogue: '', prompt_en: 'green frame',
      transition: { type: '', description: '' }, duration_sec: 3, audio_file: '',
    },
  ]
  const version = (id, file, duration) => ({
    id, file, prompt: 'fixture', mode: 'text', req_mode: 'text', model: 'fixture-model',
    started_at: now - 2000, finished_at: now - 1000, duration, attempts: 1, status: 'completed',
  })
  const result = (shotIndex, shotId, approved, versions) => ({
    shot_index: shotIndex, shot_id: shotId,
    status: approved ? 'completed' : 'pending',
    review_status: approved ? 'approved' : 'pending',
    ...(approved ? { approved_version_id: 'v1' } : {}),
    versions, attempts: versions.length, ...(approved ? { elapsed_ms: 1000, billed_seconds: 1, est_cost: 0.1 } : {}),
  })
  const task = {
    drama_id: dramaId, prompt: '格式验证任务', status: 'paused_video', step: 'step4', message: '等待逐镜生成',
    text_model: 'fixture-model', image_model: 'fixture-model', video_model: 'fixture-model',
    shot_duration: 3, created_at: now, updated_at: now, aspect_ratio: '9:16',
    shots, storyboard: { shots },
    video_results: [
      result(1, 'SHOT-EP001-001', true, [version('v1', 'shot-1__v1.mp4', 4)]),
      result(2, 'SHOT-EP001-002', true, [version('v1', 'shot-2__v1.mp4', 2.5)]),
      result(3, 'SHOT-EP001-003', false, []),
    ],
    bgm_file: 'bgm.wav', bgm_volume: 0.3,
  }
  writeFileSync(join(dramaDir, 'task.json'), JSON.stringify(task, null, 2), 'utf8')
  check('夹具 task.json 写入隔离 dataRoot', existsSync(join(dramaDir, 'task.json')))

  // ── 2. E3 剪映草稿导出 + 结构断言 ────────────────────────────────────────
  section('E3 剪映草稿（exportJianyingDraft）')
  console.log('  对照来源：pyJianYingDraft assets/draft_content_template.json（version 360000 / new_version 110.0.0）')
  console.log('  + GitHub 真实草稿样例（new_version 71/103/110：draft_content.json / draft_meta_info.json）')
  const draftRes = await mod.jianying.exportJianyingDraft(dramaId)
  check('exportJianyingDraft 返回 ok / beta / note',
    draftRes?.ok === true && draftRes.kind === 'draft' && draftRes.beta === true
    && draftRes.note.includes('剪映 11.9.1+') && draftRes.filename === 'jianying-draft.zip',
    JSON.stringify(draftRes)?.slice(0, 300))
  const draftZipPath = join(dramaDir, 'delivery', 'jianying-draft.zip')
  let draftEntries = new Map()
  try {
    draftEntries = readZipEntries(readFileSync(draftZipPath))
    check('jianying-draft.zip 可读，CRC/解压大小全部正确', true)
  } catch (e) {
    check('jianying-draft.zip 可读，CRC/解压大小全部正确', false, String(e))
  }
  const expectedDraftEntries = [
    'draft_content.json', 'draft_meta_info.json', 'README.txt',
    '素材/镜头01.mp4', '素材/镜头02.mp4',
    '素材/配音/voice-1.wav', '素材/配音/voice-2.wav', '素材/BGM/bgm.wav',
    '素材/字幕.srt', '素材/分镜表.csv', '素材/分镜表.md',
  ]
  check('草稿 zip 条目齐全（JSON + 素材/配音/BGM/字幕/分镜表）',
    expectedDraftEntries.every(name => draftEntries.has(name)), expectedDraftEntries.filter(n => !draftEntries.has(n)).join(', '))
  check('草稿 zip 内视频/字幕字节与源文件一致',
    Buffer.compare(draftEntries.get('素材/镜头01.mp4') ?? Buffer.alloc(0), readFileSync(video1)) === 0
    && Buffer.compare(draftEntries.get('素材/镜头02.mp4') ?? Buffer.alloc(0), readFileSync(video2)) === 0
    && draftEntries.get('素材/字幕.srt')?.toString('utf8') === srtText)

  let draftContent = null
  let draftMeta = null
  try { draftContent = JSON.parse(draftEntries.get('draft_content.json')?.toString('utf8') ?? '') } catch { draftContent = null }
  try { draftMeta = JSON.parse(draftEntries.get('draft_meta_info.json')?.toString('utf8') ?? '') } catch { draftMeta = null }
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  check('draft_content.json 可解析且 id 为标准 UUID', draftContent !== null && uuidRe.test(String(draftContent.id ?? '')))

  if (draftContent !== null) {
    const REQUIRED_TOP = [
      'canvas_config', 'color_space', 'config', 'cover', 'create_time', 'duration', 'extra_info', 'fps',
      'free_render_index_mode_on', 'group_container', 'id', 'is_drop_frame_timecode', 'keyframe_graph_list',
      'keyframes', 'last_modified_platform', 'materials', 'mutable_config', 'name', 'new_version', 'platform',
      'relationships', 'render_index_track_mode_on', 'retouch_cover', 'source', 'static_cover_image_path',
      'time_marks', 'tracks', 'update_time', 'version',
    ]
    const missingTop = REQUIRED_TOP.filter(k => !(k in draftContent))
    check('顶层字段齐全（真实 pyJianYingDraft 模板字段集）', missingTop.length === 0, '缺少：' + missingTop.join(', '))
    check('顶层关键取值对齐真实模板',
      draftContent.version === 360000 && draftContent.new_version === '110.0.0'
      && draftContent.fps === 30 && draftContent.duration === 6500000
      && draftContent.extra_info === null && draftContent.cover === null
      && draftContent.source === 'default' && draftContent.render_index_track_mode_on === false
      && draftContent.name === draftMeta?.draft_name && String(draftContent.name).includes(dramaId)
      && draftContent.canvas_config?.width === 1080 && draftContent.canvas_config?.height === 1920
      && draftContent.canvas_config?.ratio === 'original'
      && draftContent.platform?.app_id === 3704 && draftContent.platform?.app_source === 'lv'
      && draftContent.platform?.os === 'windows'
      && draftContent.last_modified_platform?.app_version === '5.9.0'
      && draftContent.config?.maintrack_adsorb === true
      && draftContent.config?.multi_language_mode === 'none'
      && draftContent.config?.system_font_list !== undefined
      && draftContent.config?.export_quality === undefined,
      JSON.stringify({ version: draftContent.version, new: draftContent.new_version, fps: draftContent.fps, duration: draftContent.duration, canvas: draftContent.canvas_config }))
    check('关系/关键帧/extra 字段结构（relationships/keyframes/extra_info）',
      Array.isArray(draftContent.relationships) && draftContent.relationships.length === 0
      && draftContent.keyframes && Array.isArray(draftContent.keyframes.videos) && Array.isArray(draftContent.keyframes.texts)
      && Array.isArray(draftContent.keyframe_graph_list)
      && draftContent.extra_info === null)

    const materials = draftContent.materials ?? {}
    const REQUIRED_BUCKETS = [
      'ai_translates', 'audio_balances', 'audio_effects', 'audio_fades', 'audio_track_indexes', 'audios', 'beats',
      'canvases', 'chromas', 'color_curves', 'digital_humans', 'drafts', 'effects', 'flowers', 'green_screens',
      'handwrites', 'hsl', 'images', 'log_color_wheels', 'loudnesses', 'manual_deformations', 'masks',
      'material_animations', 'material_colors', 'multi_language_refs', 'placeholders', 'plugin_effects',
      'primary_color_wheels', 'realtime_denoises', 'shapes', 'smart_crops', 'smart_relights', 'sound_channel_mappings',
      'speeds', 'stickers', 'tail_leaders', 'text_templates', 'texts', 'time_marks', 'transitions', 'video_effects',
      'video_trackings', 'videos', 'vocal_beautifys', 'vocal_separations',
    ]
    const missingBuckets = REQUIRED_BUCKETS.filter(k => !Array.isArray(materials[k]))
    check('materials 桶齐全且为数组（含 canvases/masks/speeds；无旧 canvas/bgms）',
      missingBuckets.length === 0 && materials.canvas === undefined && materials.bgms === undefined,
      '缺少：' + missingBuckets.join(', '))
    const nonEmptyBuckets = Object.keys(materials).filter(k => Array.isArray(materials[k]) && materials[k].length > 0).sort().join(',')
    check('materials 非空桶为 audios/speeds/texts/videos', nonEmptyBuckets === 'audios,speeds,texts,videos', nonEmptyBuckets)

    const vids = materials.videos ?? []
    const auds = materials.audios ?? []
    const txts = materials.texts ?? []
    const speeds = materials.speeds ?? []
    check('video 素材字段/类型对齐真实草稿（path/material_name/crop/check_flag/...）',
      vids.length === 2
      && vids[0].type === 'video' && vids[0].material_id === vids[0].id && vids[0].local_material_id === ''
      && vids[0].material_name === '镜头01.mp4' && vids[0].path === video1 && vids[0].duration === 4000000
      && (realMedia ? (vids[0].width === 320 && vids[0].height === 180) : (typeof vids[0].width === 'number' && typeof vids[0].height === 'number'))
      && vids[0].category_name === 'local' && vids[0].check_flag === 63487 && vids[0].crop_ratio === 'free'
      && vids[0].crop && typeof vids[0].crop.upper_left_x === 'number' && vids[0].crop.lower_right_y === 1
      && vids[0].media_path === '' && vids[0].source_platform === 0
      && typeof vids[0].has_audio === 'boolean'
      && vids[0]._agnes_relpath === '素材/镜头01.mp4' && vids[1]._agnes_relpath === '素材/镜头02.mp4'
      && vids[1].duration === 2500000 && vids[1].material_name === '镜头02.mp4'
      && !('extra_info' in vids[0]),
      JSON.stringify({ v0: { type: vids[0]?.type, name: vids[0]?.material_name, dur: vids[0]?.duration, w: vids[0]?.width, h: vids[0]?.height } }))
    check('audio 素材字段/类型对齐真实草稿（type=extract_music、music_id、wave_points）',
      auds.length === 3
      && auds.every(a => a.type === 'extract_music' && a.app_id === 0 && a.category_name === 'local'
        && a.check_flag === 3 && a.copyright_limit_type === 'none' && a.music_id === a.id
        && a.local_material_id === a.id && typeof a.name === 'string' && Array.isArray(a.wave_points)
        && a.source_platform === 0 && typeof a.effect_id === 'string' && typeof a.formula_id === 'string')
      && auds.map(a => a.duration).join(',') === '4000000,2500000,6500000'
      && auds[0]._agnes_relpath === '素材/配音/voice-1.wav'
      && auds[1]._agnes_relpath === '素材/配音/voice-2.wav'
      && auds[2]._agnes_relpath === '素材/BGM/bgm.wav'
      && auds[0].name === '配音-镜头1' && auds[1].name === '配音-镜头2' && auds[2].name === 'BGM-bgm.wav',
      JSON.stringify(auds.map(a => ({ type: a.type, dur: a.duration, name: a.name }))))
    const textContents = txts.map(t => { try { return { material: t, content: JSON.parse(t.content) } } catch { return null } })
    check('text 素材 content 是 JSON 字符串（styles + text），类型/check_flag 对齐',
      txts.length === 2 && textContents.every(x => x !== null)
      && textContents.every(x => x.material.type === 'text' && x.material.check_flag === 7
        && typeof x.material.content === 'string' && Array.isArray(x.content.styles)
        && x.content.styles[0].fill?.content?.render_type === 'solid'
        && x.content.styles[0].range?.[1] === Array.from(x.content.text).length
        && x.material.alignment === 1 && x.material.global_alpha === 1)
      && textContents.map(x => x.content.text).join('|') === '第一个镜头|第二个镜头',
      JSON.stringify(txts.map(t => typeof t.content)))
    check('speed 素材引用（extra_material_refs → materials.speeds）',
      speeds.length === 5 && speeds.every(s => s.type === 'speed' && s.mode === 0 && s.speed === 1 && s.curve_speed === null)
      && new Set(speeds.map(s => s.id)).size === 5)

    const tracks = draftContent.tracks ?? []
    const segsOf = i => tracks[i]?.segments ?? []
    check('tracks 字段/类型对齐真实草稿（video/voice/bgm/text，name/attribute/is_default_name）',
      tracks.length === 4
      && tracks.map(t => t.type).join(',') === 'video,audio,audio,text'
      && tracks.map(t => t.name).join(',') === 'video,voice,bgm,text'
      && tracks.every(t => uuidRe.test(String(t.id ?? '')) && t.attribute === 0 && t.flag === 0 && t.is_default_name === false)
      && tracks[0]?.type === 'video',
      JSON.stringify(tracks.map(t => ({ type: t.type, name: t.name, n: t.segments?.length }))))
    check('轨道片段数与夹具一致（video 2 / voice 2 / bgm 1 / text 2）',
      tracks.map(t => t.segments?.length ?? 0).join(',') === '2,2,1,2',
      tracks.map(t => t.segments?.length ?? 0).join(','))

    const timingRows = tracks.map(t => (t.segments ?? []).map(s =>
      `${s.target_timerange?.start}:${s.target_timerange?.duration}:` +
      (s.source_timerange === null ? 'null' : `${s.source_timerange?.start}:${s.source_timerange?.duration}`)).join('|'))
    const expectedTimingRows = [
      '0:4000000:0:4000000|4000000:2500000:0:2500000',
      '0:4000000:0:4000000|4000000:2500000:0:2500000',
      '0:6500000:0:6500000',
      '200000:1000000:null|4200000:1000000:null',
    ]
    check('target/source_timerange 为微秒整数且与时间线一致',
      JSON.stringify(timingRows) === JSON.stringify(expectedTimingRows), JSON.stringify(timingRows))

    const videoIds = new Set(vids.map(m => m.id))
    const audioIds = new Set(auds.map(m => m.id))
    const textIds = new Set(txts.map(m => m.id))
    const speedIds = new Set(speeds.map(m => m.id))
    const refErrors = []
    tracks.forEach((t, ti) => {
      for (const s of t.segments ?? []) {
        if (!uuidRe.test(String(s.id ?? ''))) refErrors.push(`segment id not uuid: ${s.id}`)
        if (s.render_index !== ti) refErrors.push(`render_index track ${ti}: ${s.render_index}`)
        if (s.track_render_index !== 0 || s.track_attribute !== 0) refErrors.push('track_render_index/track_attribute')
        if (s.visible !== true || s.enable_adjust !== true || s.reverse !== false || s.speed !== 1) refErrors.push('segment common flags')
        if (!Array.isArray(s.common_keyframes) || !Array.isArray(s.keyframe_refs)) refErrors.push('keyframes arrays')
        const bucket = t.type === 'video' ? videoIds : t.type === 'audio' ? audioIds : textIds
        if (!bucket.has(s.material_id)) refErrors.push(`material_id ${s.material_id} not in ${t.type} materials`)
        for (const ref of s.extra_material_refs ?? []) if (!speedIds.has(ref)) refErrors.push(`dangling speed ref ${ref}`)
      }
    })
    check('片段公共字段/渲染序/素材引用全部可解析（无悬空 id）', refErrors.length === 0, refErrors.slice(0, 5).join('; '))
    check('video/text 片段带 clip+uniform_scale；audio 片段 clip/hdr_settings 为 null，BGM 音量 0.3',
      segsOf(0).every(s => s.clip?.alpha === 1 && s.uniform_scale?.on === true && s.hdr_settings?.nits === 1000)
      && segsOf(1).every(s => s.clip === null && s.hdr_settings === null)
      && segsOf(2).every(s => s.clip === null && s.hdr_settings === null && Math.abs(s.volume - 0.3) < 1e-9)
      && segsOf(3).every(s => s.clip?.alpha === 1 && s.uniform_scale?.on === true && s.source_timerange === null && s.extra_material_refs?.length === 0))

    // draft_meta_info.json
    const metaBuckets = Array.isArray(draftMeta?.draft_materials) ? draftMeta.draft_materials : []
    const metaType0 = metaBuckets.find(b => b.type === 0)?.value ?? []
    const metaType8 = metaBuckets.find(b => b.type === 8)?.value ?? []
    const mediaBytes = [video1, video2, voice1, voice2, bgm].reduce((n, p) => n + statSync(p).size, 0)
    check('draft_meta_info.json 对齐真实模板字段（draft_id/name/buckets/materials/大小）',
      draftMeta !== null && draftMeta.draft_id === draftContent.id && draftMeta.draft_name === draftContent.name
      && draftMeta.tm_duration === 6500000
      && metaBuckets.map(b => b.type).join(',') === '0,1,2,3,6,7,8'
      && metaType0.length === 2 && metaType0.every(v => v.metetype === 'video' && v.type === 0
        && (realMedia ? (v.width === 320 && v.height === 180) : (typeof v.width === 'number' && typeof v.height === 'number')))
      && metaType8.length === 3 && metaType8.every(v => v.metetype === 'music')
      && metaType0.map(v => v.id).join(',') === vids.map(v => v.id).join(',')
      && metaType0.map(v => v.file_Path).join(',') === [video1, video2].join(',')
      && metaType0[0].duration === 4000000
      && draftMeta.draft_timeline_materials_size_ === mediaBytes
      && draftMeta.draft_materials_copied_info?.length === 0
      && draftMeta.draft_enterprise_info?.draft_enterprise_id === ''
      && draftMeta._agnes_beta === true,
      JSON.stringify({ id: draftMeta?.draft_id, buckets: metaBuckets.map(b => `${b.type}:${b.value?.length}`), size: draftMeta?.draft_timeline_materials_size_ }))
    check('README.txt 写明 beta、导入目录与草稿结构来源',
      /剪映草稿包（beta）/.test(draftEntries.get('README.txt')?.toString('utf8') ?? '')
      && (draftEntries.get('README.txt')?.toString('utf8') ?? '').includes('11.9.1')
      && (draftEntries.get('README.txt')?.toString('utf8') ?? '').includes('version: 360000'))

    // 解压出草稿文件夹（draft_content.json + draft_meta_info.json），供 pyJianYingDraft 加载
    const draftsRoot = join(baseTmp, 'drafts')
    const draftFolder = join(draftsRoot, String(draftContent.id))
    mkdirSync(draftFolder, { recursive: true })
    writeFileSync(join(draftFolder, 'draft_content.json'), JSON.stringify(draftContent, null, 2), 'utf8')
    writeFileSync(join(draftFolder, 'draft_meta_info.json'), JSON.stringify(draftMeta, null, 2), 'utf8')

    // ── 2b. pyJianYingDraft 实际加载 ────────────────────────────────────────
    section('E3 剪映草稿：pyJianYingDraft 实际加载（若已安装）')
    const probeResult = runPython(PY_PROBE)
    if (probeResult.error) {
      skip('pyJianYingDraft 实际加载', `python 不可用（${probeResult.error.message || probeResult.error}）`)
    } else {
      const py = parseJsonOutput(probeResult.stdout)
      if (py === null) {
        skip('pyJianYingDraft 实际加载', 'Python 探针无输出：' + (probeResult.stderr || 'unknown').slice(-300))
      } else if (py.pyJianYingDraft !== true) {
        skip('pyJianYingDraft 实际加载', `未安装或无法导入（${py.pyError || 'unknown'}）。可执行：python3 -m pip install pymediainfo pyjianyingdraft`)
      } else {
        const expectedDraft = {
          width: 1080, height: 1920, fps: 30, duration: 6500000,
          trackTypes: ['video', 'audio', 'audio', 'text'],
          trackNames: ['video', 'voice', 'bgm', 'text'],
          segmentCounts: [2, 2, 1, 2],
          materialCounts: { videos: 2, audios: 3, texts: 2, speeds: 5 },
          trackTargetStarts: [[0, 4000000], [0, 4000000], [0], [200000, 4200000]],
          trackTargetDurations: [[4000000, 2500000], [4000000, 2500000], [6500000], [1000000, 1000000]],
        }
        const expectedDraftPath = join(baseTmp, 'expected-draft.json')
        writeFileSync(expectedDraftPath, JSON.stringify(expectedDraft, null, 2), 'utf8')
        const load = runPython(PY_DRAFT_LOAD, [draftsRoot, String(draftContent.id), expectedDraftPath])
        const loadOut = parseJsonOutput(load.stdout)
        check('pyJianYingDraft.DraftFolder.load_template() 加载我们的草稿并断言轨道/素材引用/dumps() 往返',
          load.status === 0 && loadOut?.ok === true,
          (load.stderr || load.stdout || 'no output').trim().slice(-500))
        if (load.status === 0 && loadOut?.ok) {
          for (const line of loadOut.evidence ?? []) console.log('    · ' + line)
        }
      }
    }
  }

  // ── 3. 剪辑素材包（E3）与交换导出（D8）───────────────────────────────────
  section('E3 剪辑素材包 + D8 交换导出（CSV / EDL / FCPXML）')
  const packRes = await mod.jianying.exportClipPack(dramaId)
  check('exportClipPack 返回 ok / beta:false', packRes?.ok === true && packRes.kind === 'clip-pack' && packRes.beta === false)
  let packEntries = new Map()
  try { packEntries = readZipEntries(readFileSync(join(dramaDir, 'delivery', 'clip-pack.zip'))) } catch (e) { check('clip-pack.zip 可读', false, String(e)) }
  check('clip-pack 条目齐全且不含剪映草稿 JSON',
    ['README.txt', '素材/镜头01.mp4', '素材/镜头02.mp4', '字幕.srt', '分镜表.csv', '分镜表.md', '时间线.edl', '时间线.csv']
      .every(n => packEntries.has(n)) && !packEntries.has('draft_content.json'))
  const packEdlText = packEntries.get('时间线.edl')?.toString('utf8') ?? ''
  check('clip-pack 时间线.edl：CMX3600 头/独立 reel/FROM CLIP NAME/FROM FILE',
    packEdlText.startsWith('TITLE: ep_fmt') && packEdlText.includes('FCM: NON-DROP FRAME')
    && packEdlText.includes('001  R001') && packEdlText.includes('002  R002')
    && packEdlText.includes('* FROM CLIP NAME: 镜头01.mp4') && packEdlText.includes('* FROM FILE: 素材/镜头01.mp4')
    && !packEdlText.includes(' AX       V'), packEdlText.slice(0, 240))

  let csvRes = null
  let edlRes = null
  let fcpxmlRes = null
  try {
    csvRes = mod.exchange.exportDramaExchange(dramaId, 'csv')
    edlRes = mod.exchange.exportDramaExchange(dramaId, 'edl')
    fcpxmlRes = mod.exchange.exportDramaExchange(dramaId, 'fcpxml')
  } catch (e) {
    check('exportDramaExchange(csv/edl/fcpxml) 不抛异常', false, e instanceof Error ? e.message : String(e))
  }
  check('exportDramaExchange 返回 csv/edl/fcpxml 文件名与内容',
    csvRes?.ok === true && edlRes?.ok === true && fcpxmlRes?.ok === true
    && csvRes.filename === 'drama-ep_fmt-shots.csv' && edlRes.filename === 'drama-ep_fmt-shots.edl'
    && fcpxmlRes.filename === 'drama-ep_fmt-shots.fcpxml')
  if (csvRes && edlRes && fcpxmlRes) {
    const outDir = join(baseTmp, 'exchange-out')
    mkdirSync(outDir, { recursive: true })
    const edlPath = join(outDir, 'ep_fmt.edl')
    const fcpxmlPath = join(outDir, 'ep_fmt.fcpxml')
    const packEdlPath = join(outDir, 'pack.edl')
    writeFileSync(edlPath, edlRes.content, 'utf8')
    writeFileSync(fcpxmlPath, fcpxmlRes.content, 'utf8')
    writeFileSync(packEdlPath, packEdlText, 'utf8')
    writeFileSync(join(outDir, 'ep_fmt.csv'), csvRes.content, 'utf8')

    // CSV
    const csvText = csvRes.content
    const csvRows = csvText.replace(/^\uFEFF/, '').trimEnd().split(/\r\n/)
    check('CSV：BOM + 表头 + 3 行镜头 + 通过/待审状态',
      csvText.charCodeAt(0) === 0xFEFF
      && csvRows[0] === '镜号,场次,动作,对白,时长,seed,审核状态,视频相对路径'
      && csvRows.length === 4
      && csvText.includes('SHOT-EP001-001') && csvText.includes('SHOT-EP001-002') && csvText.includes('SHOT-EP001-003')
      && csvText.includes('通过') && csvText.includes('待审')
      && csvText.includes('dramas/ep_fmt/shot-1__v1.mp4'),
      csvRows.slice(0, 2).join(' | ').slice(0, 300))

    // EDL（exchange-engine）
    const edlLines = edlRes.content.split(/\r?\n/)
    const tc = (frames, fps = 25) => {
      const f = Math.max(0, Math.round(frames))
      const totalSeconds = Math.floor(f / fps)
      const pad = n => String(n).padStart(2, '0')
      return `${pad(Math.floor(totalSeconds / 3600) % 100)}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}:${pad(f % fps)}`
    }
    const shotFrames = [100, 63, 75]
    const expectedEdlEvents = []
    let edlCursor = 0
    shotFrames.forEach((frames, i) => {
      expectedEdlEvents.push(`${String(i + 1).padStart(3, '0')}  R${String(i + 1).padStart(3, '0')}     V     C        ${tc(0)} ${tc(frames)} ${tc(edlCursor)} ${tc(edlCursor + frames)}`)
      edlCursor += frames
    })
    check('EDL：CMX3600 TITLE/FCM 头、3 个事件行、25fps 时码与累计时间线',
      edlLines[0] === 'TITLE: DRAMA_EP_FMT' && edlLines[1] === 'FCM: NON-DROP FRAME'
      && expectedEdlEvents.every(line => edlLines.includes(line))
      && edlCursor === 238
      && /^[\x00-\x7f]*$/.test(edlRes.content)
      && (edlRes.content.match(/^00[1-3]\s+R00[1-3]\s+V\s+C\s+/gm) ?? []).length === 3,
      expectedEdlEvents.join(' / '))
    check('EDL：FROM CLIP NAME ×3、FROM FILE ×2（无视频文件的第 3 镜不写）且无事件前独立注释',
      (edlRes.content.match(/^\* FROM CLIP NAME:/gm) ?? []).length === 3
      && (edlRes.content.match(/^\* FROM FILE:/gm) ?? []).length === 2
      && !/^\*\s*NOTE/m.test(edlRes.content)
      && edlRes.content.includes('* FROM CLIP NAME: SHOT-EP001-003')
      && edlRes.content.includes('* FROM FILE: dramas/ep_fmt/shot-1__v1.mp4'))

    // FCPXML（exchange-engine）
    const fcpx = fcpxmlRes.content
    const expectedSrc1 = pathToFileURL(video1).href
    const expectedSrc2 = pathToFileURL(video2).href
    check('FCPXML：XML 声明/DOCTYPE/version/rfc 结构/未实机验证注释/闭合',
      fcpx.startsWith('<?xml version="1.0" encoding="UTF-8"?>') && fcpx.includes('<!DOCTYPE fcpxml>')
      && fcpx.includes('<fcpxml version="1.9">') && fcpx.includes('未在 Final Cut Pro / DaVinci Resolve 实机验证')
      && fcpx.trimEnd().endsWith('</fcpxml>'))
    check('FCPXML：resources/format/assets + library/event/project/sequence/spine/asset-clip 引用正确',
      fcpx.includes('frameDuration="1/25s"') && fcpx.includes('width="1920" height="1080"')
      && (fcpx.match(/<asset id="/g) ?? []).length === 3
      && (fcpx.match(/<asset-clip /g) ?? []).length === 3
      && fcpx.includes(`src="${expectedSrc1}"`) && fcpx.includes(`src="${expectedSrc2}"`)
      && fcpx.includes('<sequence format="r1" duration="238/25s" tcStart="0s" tcFormat="NDF">')
      && fcpx.includes('ref="r2" offset="0s"') && fcpx.includes('ref="r3" offset="100/25s"')
      && fcpx.includes('ref="r4" offset="163/25s"'),
      fcpx.slice(0, 300))
    check('FCPXML：无视频文件的第 3 镜 asset 不带 src（离线素材，不伪造路径）',
      /<asset id="r4" name="SHOT-EP001-003"[^>]*\/>/.test(fcpx) && !/<asset id="r4"[^>]*\ssrc=/.test(fcpx))

    // Python / OpenTimelineIO 回读
    section('D8 EDL / FCPXML：OpenTimelineIO 回读（若已安装适配器）')
    const probeResult = runPython(PY_PROBE)
    if (probeResult.error) {
      skip('OTIO EDL/FCPXML 回读', `python 不可用（${probeResult.error.message || probeResult.error}）`)
    } else {
      const py = parseJsonOutput(probeResult.stdout)
      if (py === null) {
        skip('OTIO EDL/FCPXML 回读', 'Python 探针无输出：' + (probeResult.stderr || 'unknown').slice(-300))
      } else if (py.otio !== true) {
        skip('OTIO EDL/FCPXML 回读', `未安装 opentimelineio（${py.otioError || 'unknown'}）。可执行：python3 -m pip install opentimelineio opentimelineio-plugins otio-fcpx-xml-adapter`)
      } else if (!py.cmx_3600 || !py.fcpx_xml) {
        skip('OTIO EDL/FCPXML 回读', `适配器缺失（cmx_3600=${Boolean(py.cmx_3600)}, fcpx_xml=${Boolean(py.fcpx_xml)}）。可执行：python3 -m pip install opentimelineio-plugins otio-fcpx-xml-adapter`)
      } else {
        const expectedExchange = {
          edl: {
            title: 'DRAMA_EP_FMT',
            totalFrames: 238,
            shots: [
              { name: 'SHOT-EP001-001', frames: 100, mediaRel: 'dramas/ep_fmt/shot-1__v1.mp4', src: expectedSrc1 },
              { name: 'SHOT-EP001-002', frames: 63, mediaRel: 'dramas/ep_fmt/shot-2__v1.mp4', src: expectedSrc2 },
              { name: 'SHOT-EP001-003', frames: 75, mediaRel: null, src: null },
            ],
          },
          pack: {
            edl: {
              title: 'ep_fmt',
              totalFrames: 195,
              shots: [
                { name: '镜头01.mp4', frames: 120, media: '素材/镜头01.mp4' },
                { name: '镜头02.mp4', frames: 75, media: '素材/镜头02.mp4' },
              ],
            },
          },
        }
        const expectedExchangePath = join(baseTmp, 'expected-exchange.json')
        writeFileSync(expectedExchangePath, JSON.stringify(expectedExchange, null, 2), 'utf8')
        const otioRun = runPython(PY_OTIO_CHECK, [expectedExchangePath, edlPath, fcpxmlPath, packEdlPath])
        const otioOut = parseJsonOutput(otioRun.stdout)
        check('OTIO 回读：EDL（cmx_3600）+ FCPXML（fcpx_xml）+ 素材包 EDL（30fps）全部断言通过',
          otioRun.status === 0 && otioOut?.ok === true,
          (otioRun.stderr || otioRun.stdout || 'no output').trim().slice(-700))
        if (otioRun.status === 0 && otioOut?.ok) {
          for (const line of otioOut.evidence ?? []) console.log('    · ' + line)
        }
      }
    }
  }
}

try {
  await main()
} catch (e) {
  check('验证脚本未抛出未捕获异常', false, e instanceof Error ? `${e.name}: ${e.message}` : String(e))
}

console.log(`\n──── 验证结果：通过 ${stats.passed}，失败 ${stats.failed}，跳过 ${stats.skipped} ────`)
if (failures.length > 0) console.log('失败项：' + failures.join('；'))
if (process.env.KEEP_VALIDATE_TMP === '1') console.log('临时目录保留：' + baseTmp)
else {
  try { rmSync(baseTmp, { recursive: true, force: true }) } catch { /* best-effort */ }
}
if (stats.failed > 0) process.exitCode = 1
