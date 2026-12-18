/**
 * 1.4.0 · P8 D8 / E3 / E4 交付 UI：
 *  - D8 剧本/分镜交换：导出 CSV / EDL / FCPXML，导入 Fountain / FDX；
 *  - E3 成片导出可编辑工程：剪映草稿（beta）/ 剪辑素材包；
 *  - E4 成片质检 3.0：先轻确认（会调用视觉/语音模型），只给建议不改任务状态。
 */
import { createElement, useState, useEffect } from './react-shim.ts'
import { t } from './i18n.ts'
import {
  type DramaTask, type ExchangeImportResult,
  exportExchange, importExchangeFile, exportJianying, runReconCheck, downloadTextFile, scenesToScriptText,
} from './drama.ts'
import { downloadViaFileActions } from './file-actions'

const rowStyle = { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' as const }
const hintStyle = { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', lineHeight: 1.5 }
const errStyle = { fontSize: '12px', color: '#ff6b6b', marginTop: '4px' }
const okStyle = { fontSize: '12px', color: '#2ecc71', marginTop: '4px' }
const subTitleStyle = { fontSize: '13px', fontWeight: 600, margin: '10px 0 6px', color: 'var(--ag-text, #0c1a33)' }

function msgOf(e: unknown, fallback: string): string {
  return e instanceof Error && e.message !== '' ? e.message : fallback
}

function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(t('读取文件失败')))
      reader.readAsText(file)
    } catch (e) {
      reject(e instanceof Error ? e : new Error(t('读取文件失败')))
    }
  })
}

function detectFormat(name: string, text: string): 'fountain' | 'fdx' {
  const lower = name.toLowerCase()
  if (lower.endsWith('.fdx') || lower.endsWith('.xml')) return 'fdx'
  if (/<FinalDraft/i.test(text.slice(0, 500))) return 'fdx'
  return 'fountain'
}

function ImportedScenes(props: { result: ExchangeImportResult; compact?: boolean }) {
  const { result, compact } = props
  const scenes = result.scenes || []
  return createElement(
    'div',
    {
      style: {
        marginTop: '6px', padding: '6px', borderRadius: '8px',
        background: 'var(--ag-surface-2, rgba(255,255,255,0.55))',
        maxHeight: compact ? '160px' : '240px', overflowY: 'auto' as const,
      },
    },
    createElement(
      'div',
      { style: { ...hintStyle, marginBottom: '4px' } },
      t('解析到 {0} 个场景{1}', [scenes.length, result.title ? ` · ${result.title}` : '']),
    ),
    ...scenes.map((scene, i) => createElement(
      'div',
      { key: i, style: { fontSize: '12px', padding: '3px 0', borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))', whiteSpace: 'pre-wrap' as const } },
      scene.heading ? createElement('div', { style: { fontWeight: 600 } }, scene.heading) : null,
      scene.action ? createElement('div', { style: { color: 'var(--ag-text-2, #2a3c5e)' } }, scene.action) : null,
      scene.dialogue ? createElement('div', { style: { color: 'var(--ag-text-3, #6e80a3)' } }, scene.dialogue) : null,
    )),
  )
}

/** 剧本区里的导入按钮：解析 Fountain / FDX，可一键填进剧本编辑框。 */
export function ScriptExchangeImport(props: {
  dramaId?: string
  onFill?: (text: string) => void
  onError?: (msg: string) => void
}) {
  const { dramaId, onFill, onError } = props
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [result, setResult] = useState(null as ExchangeImportResult | null)

  const handleExport = async (format: 'csv' | 'edl' | 'fcpxml') => {
    if (!dramaId) return
    setBusy(true); setErr(''); setMsg('')
    try {
      const r = await exportExchange(dramaId, format)
      if (!r.ok || !r.content) { setErr(r.error || t('导出失败')); return }
      const filename = r.filename || `drama-${dramaId}.${format}`
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/xml;charset=utf-8'
      const ok = downloadTextFile(filename, r.content, mime)
      if (!ok) { setErr(t('浏览器未能发起下载')); return }
      setMsg(t('已导出 {0}', [filename]))
    } catch (e) {
      setErr(msgOf(e, t('导出失败')))
    } finally {
      setBusy(false)
    }
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true); setErr(''); setResult(null)
    try {
      const text = await readFileText(file)
      const format = detectFormat(file.name, text)
      const r = await importExchangeFile(format, text)
      if (!r.ok) {
        const m = r.error || t('导入失败')
        setErr(m); onError?.(m); return
      }
      setResult(r)
    } catch (e) {
      const m = msgOf(e, t('导入失败'))
      setErr(m); onError?.(m)
    } finally {
      setBusy(false)
    }
  }

  return createElement(
    'div',
    { style: { margin: '8px 0' } },
    createElement(
      'div',
      { style: rowStyle },
      dramaId
        ? createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy,
              title: t('导出镜头表 CSV'),
              onClick: () => { void handleExport('csv') },
            },
            t('导出镜头表 CSV'),
          )
        : null,
      dramaId
        ? createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy,
              title: t('导出 EDL'),
              onClick: () => { void handleExport('edl') },
            },
            t('导出 EDL'),
          )
        : null,
      dramaId
        ? createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy,
              title: t('导出 FCPXML'),
              onClick: () => { void handleExport('fcpxml') },
            },
            t('导出 FCPXML'),
          )
        : null,
      createElement(
        'label',
        { className: 'agnes-btn agnes-btn-sm agnes-btn-secondary' },
        busy ? t('解析中…') : t('导入 Fountain / FDX'),
        createElement('input', {
          type: 'file', accept: '.fountain,.fdx,.xml,.txt', style: { display: 'none' },
          onChange: (e: any) => { void handleFile(e.target?.files?.[0] as File | undefined) },
        }),
      ),
      result && onFill
        ? createElement(
            'button',
            {
              type: 'button',
              className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
              onClick: () => onFill(scenesToScriptText(result.scenes)),
            },
            t('填入剧本编辑框'),
          )
        : null,
      msg ? createElement('span', { style: { ...okStyle, marginTop: 0 } }, msg) : null,
      err ? createElement('span', { style: { ...errStyle, marginTop: 0 } }, err) : null,
    ),
    result ? createElement(ImportedScenes, { result, compact: true }) : null,
  )
}

/** 成片区：D8 交换导出 + 导入预览。 */
export function ExchangePanel(props: { task: DramaTask }) {
  const { task } = props
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [result, setResult] = useState(null as ExchangeImportResult | null)

  useEffect(() => {
    setBusy(''); setErr(''); setMsg(''); setResult(null)
  }, [task.drama_id])

  const handleExport = async (format: 'csv' | 'edl' | 'fcpxml') => {
    setBusy(format); setErr(''); setMsg('')
    try {
      const r = await exportExchange(task.drama_id, format)
      if (!r.ok || !r.content) {
        setErr(r.error || t('导出失败'))
        return
      }
      const filename = r.filename || `drama-${task.drama_id}.${format}`
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/xml;charset=utf-8'
      const ok = downloadTextFile(filename, r.content, mime)
      if (!ok) { setErr(t('浏览器未能发起下载')); return }
      setMsg(t('已导出 {0}', [filename]))
    } catch (e) {
      setErr(msgOf(e, t('导出失败')))
    } finally {
      setBusy('')
    }
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    setBusy('import'); setErr(''); setMsg(''); setResult(null)
    try {
      const text = await readFileText(file)
      const format = detectFormat(file.name, text)
      const r = await importExchangeFile(format, text)
      if (!r.ok) { setErr(r.error || t('导入失败')); return }
      setResult(r)
      setMsg(t('已解析 {0} 个场景（{1}）', [r.scenes.length, format]))
    } catch (e) {
      setErr(msgOf(e, t('导入失败')))
    } finally {
      setBusy('')
    }
  }

  return createElement(
    'div',
    { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--ag-line, rgba(32,74,150,0.15))' } },
    createElement('div', { style: subTitleStyle }, t('剧本 / 分镜交换')),
    createElement(
      'div',
      { style: rowStyle },
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'csv',
          title: t('导出镜头表 CSV（含镜号/来源/动作/台词/时长/种子）'),
          onClick: () => { void handleExport('csv') },
        },
        busy === 'csv' ? t('导出中…') : t('导出镜头表 CSV'),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'edl',
          title: t('导出 EDL 时间线'),
          onClick: () => { void handleExport('edl') },
        },
        busy === 'edl' ? t('导出中…') : t('导出 EDL'),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'fcpxml',
          title: t('导出 FCPXML（Final Cut Pro 时间线）'),
          onClick: () => { void handleExport('fcpxml') },
        },
        busy === 'fcpxml' ? t('导出中…') : t('导出 FCPXML'),
      ),
      createElement(
        'label',
        { className: 'agnes-btn agnes-btn-sm agnes-btn-ghost' },
        busy === 'import' ? t('解析中…') : t('导入 Fountain / FDX 预览'),
        createElement('input', {
          type: 'file', accept: '.fountain,.fdx,.xml,.txt', style: { display: 'none' },
          onChange: (e: any) => {
            const file = e.target?.files?.[0] as File | undefined
            e.target.value = ''
            void handleFile(file)
          },
        }),
      ),
    ),
    createElement(
      'div',
      { style: { ...hintStyle, marginTop: '4px' } },
      t('导出为客户端直接生成下载；导入结果只作预览，不会改写当前任务。要填入剧本请在剧本编辑区导入，或在新建任务时导入。'),
    ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    err ? createElement('div', { style: errStyle }, err) : null,
    result ? createElement(ImportedScenes, { result, compact: true }) : null,
  )
}

/** 成片区：E3 剪映草稿（beta）/ 剪辑素材包。 */
export function JianyingPanel(props: { task: DramaTask }) {
  const { task } = props
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [result, setResult] = useState(null as Awaited<ReturnType<typeof exportJianying>> | null)

  useEffect(() => {
    setBusy(''); setErr(''); setMsg(''); setResult(null)
  }, [task.drama_id])

  const handleExport = async (kind: 'draft' | 'clip-pack') => {
    setBusy(kind); setErr(''); setMsg('')
    try {
      const r = await exportJianying(task.drama_id, kind)
      if (!r.ok || !r.url) {
        setErr(r.error || t('导出失败'))
        return
      }
      setResult(r)
      const filename = r.filename || (kind === 'draft' ? 'jianying-draft.zip' : 'clip-pack.zip')
      await downloadViaFileActions(r.url, filename)
      setMsg(t('已导出 {0}（{1} 个素材）', [filename, r.shots ?? 0]))
    } catch (e) {
      setErr(msgOf(e, t('导出失败')))
    } finally {
      setBusy('')
    }
  }

  return createElement(
    'div',
    { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--ag-line, rgba(32,74,150,0.15))' } },
    createElement('div', { style: subTitleStyle }, t('成片导出可编辑工程')),
    createElement(
      'div',
      { style: rowStyle },
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'draft',
          title: t('导出剪映草稿 zip（beta：格式对剪映版本敏感，需剪映 11.9.1+ 实测）'),
          onClick: () => { void handleExport('draft') },
        },
        busy === 'draft' ? t('导出中…') : t('导出剪映草稿（beta）'),
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy === 'clip-pack',
          title: t('导出剪辑素材包 zip（镜头 / 配音 / BGM / 字幕 / 分镜表 / 时间线）'),
          onClick: () => { void handleExport('clip-pack') },
        },
        busy === 'clip-pack' ? t('导出中…') : t('导出剪辑素材包'),
      ),
    ),
    createElement(
      'div',
      { style: { ...hintStyle, marginTop: '4px' } },
      t('剪映草稿为 beta：格式对版本敏感（需剪映 11.9.1+ 实测），素材 path 是导出机器上的绝对路径，移动后需重新链接。素材包不依赖剪映。'),
    ),
    msg ? createElement('div', { style: okStyle }, msg) : null,
    result
      ? createElement(
          'div',
          { style: { ...hintStyle, marginTop: '4px' } },
          result.note ? `⚠ ${result.note}` : null,
          (result.warnings && result.warnings.length > 0)
            ? createElement('div', null, `⚠ ${result.warnings.join('；')}`)
            : null,
        )
      : null,
    err ? createElement('div', { style: errStyle }, err) : null,
  )
}

function locateShot(shot: number): void {
  try {
    if (typeof document === 'undefined') return
    const el = document.querySelector(`[data-agdr-shot="${shot}"]`) as HTMLElement | null
    if (!el) return
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' } as any)
    const prev = el.style.outline
    el.style.outline = '2px solid #f39c12'
    setTimeout(() => { try { el.style.outline = prev } catch { /* ignore */ } }, 1600)
  } catch { /* 定位失败不影响质检结果展示 */ }
}

/** 成片区：E4 成片质检 3.0（只给建议，不改任务状态）。 */
export function ReconPanel(props: { task: DramaTask }) {
  const { task } = props
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null as Awaited<ReturnType<typeof runReconCheck>> | null)
  const [err, setErr] = useState('')

  useEffect(() => {
    setArmed(false); setBusy(false); setResult(null); setErr('')
  }, [task.drama_id])

  const handleRun = async () => {
    setArmed(false); setBusy(true); setErr('')
    try {
      const r = await runReconCheck(task.drama_id)
      setResult(r)
      if (!r.ok) setErr(r.error || t('成片质检失败'))
    } catch (e) {
      setErr(msgOf(e, t('成片质检失败')))
    } finally {
      setBusy(false)
    }
  }

  const report = result?.report
  return createElement(
    'div',
    { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--ag-line, rgba(32,74,150,0.15))' } },
    createElement('div', { style: subTitleStyle }, t('成片质检')),
    createElement(
      'div',
      { style: rowStyle },
      createElement(
        'button',
        {
          type: 'button',
          className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
          disabled: busy || armed,
          title: t('抽帧视觉自检 + 配音回听校验；只给建议，不改任务状态'),
          onClick: () => { setArmed(true); setErr('') },
        },
        busy ? t('质检中…') : t('成片质检'),
      ),
      createElement(
        'span',
        { style: hintStyle },
        t('会调用视觉/语音模型，可能产生费用'),
      ),
    ),
    armed
      ? createElement(
          'div',
          {
            style: {
              marginTop: '6px', padding: '8px', borderRadius: '8px',
              border: '1px solid rgba(243,156,18,0.5)', background: 'rgba(243,156,18,0.08)',
            },
          },
          createElement(
            'div',
            { style: { fontSize: '12px', color: 'var(--ag-text, #0c1a33)', lineHeight: 1.6 } },
            t('成片质检会抽帧交给视觉模型、并对配音做回听校验，可能产生费用。结果只作建议，不会修改任务状态或审核结论。确认继续吗？'),
          ),
          createElement(
            'div',
            { style: { ...rowStyle, marginTop: '6px' } },
            createElement(
              'button',
              {
                type: 'button',
                className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
                onClick: () => { void handleRun() },
              },
              t('确认质检'),
            ),
            createElement(
              'button',
              {
                type: 'button',
                className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                onClick: () => setArmed(false),
              },
              t('取消'),
            ),
          ),
        )
      : null,
    err ? createElement('div', { style: errStyle }, err) : null,
    report
      ? createElement(
          'div',
          { style: { marginTop: '8px' } },
          createElement(
            'div',
            { style: { ...hintStyle, fontSize: '12px' } },
            t('阻断 {0} · 警告 {1} · 提示 {2} · 已检查 {3} 镜', [
              report.summary?.blockers ?? 0,
              report.summary?.warns ?? 0,
              report.summary?.infos ?? 0,
              report.checkedShots ?? 0,
            ]),
          ),
          (report.issues || []).length === 0
            ? createElement('div', { style: { ...hintStyle, marginTop: '4px' } }, t('没有发现问题。'))
            : createElement(
                'div',
                { style: { marginTop: '4px' } },
                ...(report.issues || []).map((issue, i) => {
                  const sev = String(issue.severity || 'info')
                  const color = sev === 'blocker' ? '#ff6b6b' : sev === 'warn' ? '#f39c12' : '#8a8a9e'
                  return createElement(
                    'div',
                    {
                      key: `${issue.shot}-${i}`,
                      style: {
                        display: 'flex', alignItems: 'flex-start', gap: '6px', padding: '4px 0',
                        borderBottom: '1px dashed var(--ag-line, rgba(32,74,150,0.15))', fontSize: '12px',
                      },
                    },
                    createElement(
                      'span',
                      { style: { fontSize: '10px', padding: '0 5px', borderRadius: '999px', color: '#fff', background: color, whiteSpace: 'nowrap' as const, marginTop: '2px' } },
                      t(sev === 'blocker' ? '阻断' : sev === 'warn' ? '警告' : '提示'),
                    ),
                    createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                        style: { padding: '0 4px', minWidth: 'auto' },
                        title: t('定位到镜头 {0}', [issue.shot]),
                        onClick: () => locateShot(Number(issue.shot)),
                      },
                      t('镜头 {0}', [issue.shot]),
                    ),
                    createElement(
                      'span',
                      { style: { flex: 1, whiteSpace: 'pre-wrap' as const } },
                      issue.issue,
                      typeof issue.confidence === 'number'
                        ? createElement('span', { style: { ...hintStyle, marginLeft: '4px' } }, `(${Math.round(issue.confidence * 100)}%)`)
                        : null,
                      issue.t !== undefined
                        ? createElement('span', { style: { ...hintStyle, marginLeft: '4px' } }, t('· {0}s', [String(issue.t)]))
                        : null,
                      issue.source === 'speech'
                        ? createElement('span', { style: { ...hintStyle, marginLeft: '4px' } }, t('配音'))
                        : null,
                    ),
                  )
                }),
              ),
          (report.skipped || []).length > 0
            ? createElement(
                'div',
                { style: { marginTop: '6px' } },
                createElement('div', { style: { ...hintStyle, fontWeight: 600 } }, t('已跳过（{0}）', [(report.skipped || []).length])),
                ...(report.skipped || []).map((s, i) => createElement(
                  'div',
                  { key: `${s.shot}-${i}`, style: { ...hintStyle, fontSize: '12px' } },
                  `镜头 ${s.shot}：${s.reason}`,
                )),
              )
            : null,
          createElement(
            'div',
            { style: { ...hintStyle, marginTop: '6px' } },
            t('质检结果只作建议，不会改变任务状态或审核结论。'),
          ),
        )
      : null,
  )
}
