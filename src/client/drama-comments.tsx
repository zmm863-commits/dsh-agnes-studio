/**
 * 1.4.0 · P8 D6 版本批注 + 版本对比。
 *
 * 批注按「镜头 + 版本」挂在 VideoVersion.comments 上：卡片里显示当前预览版本
 * 的批注，可新增（时间码起止 / 分类 / 严重级）、解决、删除；点击条目会尝试把
 * 同镜的 <video> 定位到该时间码（拿不到播放器就只显示，不报错）。
 * 版本对比：勾选两个版本 → 并排两个 <video controls>，并列出 seed/model/prompt/mode
 * 的差异；只读，不改任何任务状态。
 */
import { createElement, useState, useEffect, useCallback } from './react-shim.ts'
import { t } from './i18n.ts'
import {
  type DramaTask, type VideoResult, type VideoVersion, type DramaComment,
  commentAction, exportCommentsCsv, versionMediaUrl, downloadTextFile,
} from './drama.ts'

const SEVERITY_LABELS: Record<string, string> = {
  blocker: '阻断',
  warn: '警告',
  info: '提示',
}
const CATEGORY_OPTIONS = ['画面', '表演', '声音', '字幕', '节奏', '其他']

const rowStyle = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' as const }
const labelStyle = { fontSize: '12px', color: 'var(--ag-text-2, #2a3c5e)' }
const hintStyle = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5 }
const errStyle = { fontSize: '12px', color: '#ff6b6b', marginTop: '4px' }
const okStyle = { fontSize: '12px', color: '#2ecc71', marginTop: '4px' }
const smallInput = { padding: '3px 6px', fontSize: '12px' }
const smallSelect = { padding: '3px 6px', fontSize: '12px', width: 'auto' }

function msgOf(e: unknown, fallback: string): string {
  return e instanceof Error && e.message !== '' ? e.message : fallback
}

/** 时间码 → 秒（支持数字、纯数字字符串、mm:ss）。解析不了返回 null。 */
export function parseTimecodeSeconds(tc: string | number | undefined): number | null {
  if (tc === undefined || tc === null) return null
  if (typeof tc === 'number') return Number.isFinite(tc) ? tc : null
  const s = String(tc).trim()
  if (s === '') return null
  const n = Number(s)
  if (Number.isFinite(n)) return n
  const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(s)
  if (m) return Number(m[1]) * 60 + Number(m[2])
  return null
}

function formatTimecode(tc: string | number | undefined): string {
  const sec = parseTimecodeSeconds(tc)
  return sec === null ? String(tc ?? '') : `${sec.toFixed(1)}s`
}

/** 尝试把同镜播放器定位到某个时间码；拿不到播放器或接口不支持时静默跳过。 */
function seekShotVideo(shotIndex: number, sec: number | null): void {
  try {
    if (typeof document === 'undefined') return
    const el = document.querySelector(`video[data-agdr-video="${shotIndex}"]`) as HTMLVideoElement | null
    if (!el) return
    if (sec !== null && Number.isFinite(sec) && typeof el.currentTime === 'number') {
      el.currentTime = Math.max(0, sec)
    }
    if (typeof el.play === 'function') {
      try {
        const p = el.play()
        if (p && typeof (p as Promise<void>).catch === 'function') (p as Promise<void>).catch(() => {})
      } catch { /* 自动播放被拒不影响定位 */ }
    }
  } catch { /* 拿不到播放器就只显示批注 */ }
}

function versionModeLabel(v: VideoVersion): string {
  if (v.req_mode === 'keyframe') return t('首尾帧模式')
  if (v.req_mode === 'reference') return t('参考图模式')
  return v.mode === 'image' ? t('图生视频') : t('文生视频')
}

/** 导出全部批注 CSV（按钮放在分镜区头部，一次导出整部短剧的批注）。 */
export function CommentExportButton(props: { dramaId: string }) {
  const { dramaId } = props
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')

  const handleExport = async () => {
    setBusy(true); setErr(''); setMsg('')
    try {
      const r = await exportCommentsCsv(dramaId)
      if (!r.csv) { setErr(t('批注导出为空')); return }
      const ok = downloadTextFile(`批注-${dramaId}.csv`, r.csv, 'text/csv;charset=utf-8')
      if (!ok) { setErr(t('浏览器未能发起下载')); return }
      setMsg(t('已导出 {0} 条批注', [r.count]))
    } catch (e) {
      setErr(msgOf(e, t('导出批注失败')))
    } finally {
      setBusy(false)
    }
  }

  return createElement(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
    createElement(
      'button',
      {
        type: 'button',
        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
        disabled: busy,
        title: t('把全部镜头的版本批注导出为 CSV'),
        onClick: () => { void handleExport() },
      },
      busy ? t('导出中…') : t('导出批注 CSV'),
    ),
    msg ? createElement('span', { style: { ...okStyle, marginTop: 0 } }, msg) : null,
    err ? createElement('span', { style: { ...errStyle, marginTop: 0 } }, err) : null,
  )
}

/** 单镜的批注面板 + 版本对比。挂在分镜卡片里（播放器旁边）。 */
export function ShotReviewBox(props: {
  task: DramaTask
  vr: VideoResult
  preview: VideoVersion | null
  onRefresh?: () => Promise<void> | void
}) {
  const { task, vr, preview, onRefresh } = props
  const versions = vr.versions || []
  const initialId = preview?.id || vr.approved_version_id || (versions.length > 0 ? versions[versions.length - 1].id : '')
  const [selectedId, setSelectedId] = useState(initialId)
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const [tcStart, setTcStart] = useState('')
  const [tcEnd, setTcEnd] = useState('')
  const [category, setCategory] = useState('画面')
  const [severity, setSeverity] = useState('warn')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [compareIds, setCompareIds] = useState([] as string[])

  useEffect(() => {
    if (preview?.id) setSelectedId(preview.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.id, vr.shot_index])

  // 切换任务 / 镜头时把表单与对比勾选清干净：分镜卡片按 index 复用实例，
  // 否则上一部短剧的批注草稿、对比版本会挂到下一部短剧上。
  useEffect(() => {
    setAdding(false)
    setText('')
    setTcStart('')
    setTcEnd('')
    setCategory('画面')
    setSeverity('warn')
    setMsg('')
    setErr('')
    setCompareIds([])
    const pvId = preview?.id || vr.approved_version_id || (vr.versions && vr.versions.length > 0 ? vr.versions[vr.versions.length - 1].id : '')
    setSelectedId(pvId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.drama_id, vr.shot_index])

  // 版本列表里如果选中的版本不在了（任务刷新/被删），退回预览版本
  useEffect(() => {
    if (versions.length > 0 && !versions.some(v => v.id === selectedId)) {
      setSelectedId(preview?.id || versions[versions.length - 1].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versions.length, selectedId])

  const current = versions.find(v => v.id === selectedId) || preview || versions[versions.length - 1]
  const comments = (current?.comments || []) as DramaComment[]
  const completed = versions.filter(v => v.status === 'completed')

  const run = useCallback(async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag); setErr(''); setMsg('')
    try {
      await fn()
      if (onRefresh) await onRefresh()
    } catch (e) {
      setErr(msgOf(e, t('操作失败')))
    } finally {
      setBusy('')
    }
  }, [onRefresh])

  const handleAdd = async () => {
    if (!text.trim()) { setErr(t('批注内容不能为空')); return }
    const target = current
    if (!target) { setErr(t('请先选择一个版本')); return }
    setBusy('add'); setErr(''); setMsg('')
    try {
      const comment: Record<string, unknown> = { text: text.trim(), category, severity }
      if (tcStart.trim() !== '') comment.timecodeStart = Number.isFinite(Number(tcStart)) ? Number(tcStart) : tcStart.trim()
      if (tcEnd.trim() !== '') comment.timecodeEnd = Number.isFinite(Number(tcEnd)) ? Number(tcEnd) : tcEnd.trim()
      await commentAction(task.drama_id, {
        action: 'add',
        shot_index: vr.shot_index,
        version_id: target.id,
        comment,
      })
      setText(''); setTcStart(''); setTcEnd(''); setAdding(false)
      setMsg(t('批注已添加'))
      if (onRefresh) await onRefresh()
    } catch (e) {
      setErr(msgOf(e, t('添加批注失败')))
    } finally {
      setBusy('')
    }
  }

  const handleResolve = (c: DramaComment) => {
    if (!current) return
    void run('resolve', async () => {
      await commentAction(task.drama_id, {
        action: 'resolve',
        shot_index: vr.shot_index,
        version_id: current.id,
        comment_id: c.id,
        resolved: !c.resolved,
      })
    })
  }

  const handleDelete = (c: DramaComment) => {
    if (!current) return
    void run('delete', async () => {
      await commentAction(task.drama_id, {
        action: 'delete',
        shot_index: vr.shot_index,
        version_id: current.id,
        comment_id: c.id,
      })
    })
  }

  const toggleCompare = (id: string) => {
    setCompareIds((prev: string[]) => {
      if (prev.includes(id)) return prev.filter(x => x !== id)
      if (prev.length >= 2) return [prev[1], id]
      return [...prev, id]
    })
  }

  const va = compareIds.length === 2 ? versions.find(v => v.id === compareIds[0]) : undefined
  const vb = compareIds.length === 2 ? versions.find(v => v.id === compareIds[1]) : undefined
  const diffRows: Array<{ label: string; a: string; b: string }> = []
  if (va && vb) {
    const seedOf = (v: VideoVersion): string => {
      const raw = v.seed !== undefined && v.seed !== null ? v.seed : task.global_seed
      return raw === undefined || raw === null ? t('随机') : String(raw)
    }
    diffRows.push(
      { label: t('种子'), a: seedOf(va), b: seedOf(vb) },
      { label: t('模型'), a: va.model || '—', b: vb.model || '—' },
      { label: t('提示词'), a: va.prompt || '—', b: vb.prompt || '—' },
      { label: t('模式'), a: versionModeLabel(va), b: versionModeLabel(vb) },
    )
  }

  return createElement(
    'div',
    { style: { marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' } },

    // ── 版本批注 ──
    createElement(
      'div',
      { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
      createElement(
        'div',
        { style: { ...labelStyle, fontWeight: 600 } },
        t('版本批注'),
        createElement('span', { style: { ...hintStyle, fontWeight: 400, marginLeft: '6px' } },
          current ? t('版本 {0} · {1} 条', [current.id, comments.length]) : t('还没有版本'),
        ),
      ),
      current
        ? createElement(
            'div',
            { style: { display: 'inline-flex', gap: '4px' } },
            createElement(
              'select',
              {
                className: 'agnes-select',
                style: { ...smallSelect, maxWidth: '80px' },
                value: current.id,
                title: t('切换要查看/批注的版本'),
                onChange: (e: any) => { setSelectedId(String(e.target.value)); setMsg(''); setErr('') },
              },
              ...versions.map(v => createElement('option', { key: v.id, value: v.id }, v.id)),
            ),
            createElement(
              'button',
              {
                type: 'button',
                className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                onClick: () => { setAdding((x: boolean) => !x); setErr('') },
              },
              adding ? t('收起') : t('添加批注'),
            ),
          )
        : null,
    ),
    adding && current
      ? createElement(
          'div',
          { style: { marginTop: '6px', padding: '6px', borderRadius: '8px', background: 'var(--ag-surface-2, rgba(255,255,255,0.55))' } },
          createElement('textarea', {
            className: 'agnes-textarea',
            rows: 2,
            style: { width: '100%', fontSize: '12px' },
            value: text,
            placeholder: t('写下对这一版的修改意见…'),
            onChange: (e: any) => setText(String(e.target.value)),
          }),
          createElement(
            'div',
            { style: { ...rowStyle, marginTop: '4px' } },
            createElement(
              'label',
              { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
              t('起'),
              createElement('input', {
                className: 'agnes-input',
                style: { ...smallInput, width: '62px' },
                value: tcStart,
                placeholder: t('秒或 mm:ss'),
                onChange: (e: any) => setTcStart(String(e.target.value)),
              }),
            ),
            createElement(
              'label',
              { style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px' } },
              t('止'),
              createElement('input', {
                className: 'agnes-input',
                style: { ...smallInput, width: '62px' },
                value: tcEnd,
                placeholder: t('可选'),
                onChange: (e: any) => setTcEnd(String(e.target.value)),
              }),
            ),
            createElement(
              'select',
              {
                className: 'agnes-select',
                style: { ...smallSelect, maxWidth: '90px' },
                value: category,
                title: t('分类'),
                onChange: (e: any) => setCategory(String(e.target.value)),
              },
              ...CATEGORY_OPTIONS.map(c => createElement('option', { key: c, value: c }, t(c))),
            ),
            createElement(
              'select',
              {
                className: 'agnes-select',
                style: { ...smallSelect, maxWidth: '90px' },
                value: severity,
                title: t('严重级'),
                onChange: (e: any) => setSeverity(String(e.target.value)),
              },
              ...Object.entries(SEVERITY_LABELS).map(([id, label]) =>
                createElement('option', { key: id, value: id }, t(label)),
              ),
            ),
            createElement(
              'button',
              {
                type: 'button',
                className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
                disabled: busy === 'add' || !text.trim(),
                onClick: () => { void handleAdd() },
              },
              busy === 'add' ? t('添加中…') : t('保存批注'),
            ),
          ),
        )
      : null,
    comments.length === 0
      ? createElement('div', { style: { ...hintStyle, marginTop: '4px' } }, t('这一版还没有批注。'))
      : createElement(
          'div',
          { style: { marginTop: '4px' } },
          ...comments.map((c) => {
            const sev = String(c.severity || 'info')
            const sevColor = sev === 'blocker' ? '#ff6b6b' : sev === 'warn' ? '#f39c12' : '#8a8a9e'
            const sec = parseTimecodeSeconds(c.timecodeStart)
            return createElement(
              'div',
              {
                key: c.id,
                style: {
                  display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '4px 0',
                  fontSize: '12px', borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))',
                  opacity: c.resolved ? 0.55 : 1, cursor: c.timecodeStart !== undefined ? 'pointer' : 'default',
                },
                title: c.timecodeStart !== undefined ? t('点击把播放器定位到该时间码') : undefined,
                onClick: () => seekShotVideo(vr.shot_index, sec),
              },
              createElement(
                'span',
                {
                  style: {
                    fontSize: '10px', padding: '0 5px', borderRadius: '999px', color: '#fff',
                    background: sevColor, whiteSpace: 'nowrap' as const,
                  },
                },
                c.severity ? t(SEVERITY_LABELS[sev] || sev) : t('提示'),
              ),
              c.timecodeStart !== undefined
                ? createElement(
                    'span',
                    { style: { ...hintStyle, whiteSpace: 'nowrap' as const, fontSize: '11px' } },
                    c.timecodeEnd !== undefined
                      ? `${formatTimecode(c.timecodeStart)}–${formatTimecode(c.timecodeEnd)}`
                      : formatTimecode(c.timecodeStart),
                  )
                : null,
              c.category
                ? createElement('span', { style: { ...hintStyle, fontSize: '10px', whiteSpace: 'nowrap' as const } }, `[${t(c.category)}]`)
                : null,
              createElement(
                'span',
                { style: { flex: 1, whiteSpace: 'pre-wrap' as const, textDecoration: c.resolved ? 'line-through' : 'none' } },
                c.text,
              ),
              createElement(
                'button',
                {
                  type: 'button',
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  disabled: busy === 'resolve',
                  title: c.resolved ? t('重新打开这条批注') : t('把这条批注标为已解决'),
                  onClick: (e: any) => { e.stopPropagation(); handleResolve(c) },
                },
                c.resolved ? t('重新打开') : t('解决'),
              ),
              createElement(
                'button',
                {
                  type: 'button',
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  disabled: busy === 'delete',
                  title: t('删除这条批注'),
                  onClick: (e: any) => { e.stopPropagation(); handleDelete(c) },
                },
                t('删除'),
              ),
            )
          }),
        ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,

    // ── 版本对比 ──
    completed.length >= 2
      ? createElement(
          'div',
          { style: { marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed var(--ag-line, rgba(32,74,150,0.15))' } },
          createElement(
            'div',
            { style: { ...labelStyle, fontWeight: 600 } },
            t('版本对比'),
            createElement('span', { style: { ...hintStyle, fontWeight: 400, marginLeft: '6px' } }, t('勾选两个版本并排对比')),
          ),
          createElement(
            'div',
            { style: { ...rowStyle, marginTop: '4px' } },
            ...completed.map(v => createElement(
              'label',
              { key: v.id, style: { ...hintStyle, display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '12px' } },
              createElement('input', {
                type: 'checkbox',
                checked: compareIds.includes(v.id),
                onChange: () => toggleCompare(v.id),
              }),
              v.id,
            )),
          ),
          va && vb
            ? createElement(
                'div',
                { style: { marginTop: '6px' } },
                createElement(
                  'div',
                  { style: { display: 'flex', gap: '8px' } },
                  ...[va, vb].map(v => createElement(
                    'div',
                    { key: v.id, style: { flex: 1, minWidth: 0 } },
                    createElement('div', { style: { ...hintStyle, fontWeight: 600 } }, `${v.id} · ${v.model || t('未知模型')}`),
                    createElement('video', {
                      src: versionMediaUrl(task.drama_id, v) || undefined,
                      controls: true,
                      style: { width: '100%', borderRadius: '8px', background: '#000' },
                    }),
                  )),
                ),
                createElement(
                  'div',
                  { style: { marginTop: '6px', fontSize: '12px' } },
                  ...diffRows.map((row) => {
                    const different = row.a !== row.b
                    return createElement(
                      'div',
                      {
                        key: row.label,
                        style: {
                          display: 'flex', gap: '6px', padding: '2px 0',
                          color: different ? '#e67e22' : 'var(--ag-text-2, #2a3c5e)',
                          fontWeight: different ? 600 : 400,
                        },
                      },
                      createElement('span', { style: { minWidth: '44px', flexShrink: 0 } }, row.label),
                      createElement('span', { style: { flex: 1, whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const } }, row.a),
                      createElement('span', { style: { color: 'var(--ag-text-3, #6e80a3)', flexShrink: 0 } }, '|'),
                      createElement('span', { style: { flex: 1, whiteSpace: 'pre-wrap' as const, wordBreak: 'break-word' as const } }, row.b),
                    )
                  }),
                ),
                createElement(
                  'div',
                  { style: { ...hintStyle, marginTop: '4px' } },
                  t('高亮行表示两个版本该字段不同（seed / model / prompt / mode）。'),
                ),
              )
            : createElement(
                'div',
                { style: { ...hintStyle, marginTop: '4px' } },
                compareIds.length === 1 ? t('再勾选一个版本即可对比') : t('至少需要两个已完成版本才能对比'),
              ),
        )
      : null,
  )
}
