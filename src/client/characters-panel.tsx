/**
 * 1.7.0 · 角色卡管理页。
 *
 * 一张角色卡 = 名字 + 人物提示词 + 最多 6 张参考图 + 标签；保存后到生图 / 生视频
 * 页的「角色卡」选择器里一键套用（追加提示词 + 并入参考图）。数据走宿主
 * `/agnes-studio/api/characters`，落盘在 dataRoot/characters.json。
 *
 * 上传的参考图在浏览器里先压到长边 768px 的 JPEG（约几十 KB）再保存，避免
 * 把几 MB 的原图直接塞进 JSON；素材库图片也可以复制成 data URL？这里保持简单：
 * 只支持本地上传，说明里写清楚。
 */
import { createElement, useEffect, useState } from './react-shim.ts'
import { t } from './i18n.ts'
import { readFileAsDataUrl } from './drama.ts'
import {
  ensureCharactersLoaded,
  getCharacters,
  refreshCharacters,
  removeCharacter,
  saveCharacter,
  subscribeCharacters,
  type CharacterCard,
} from './character-store.ts'

const MAX_REFS = 6
const MAX_DATA_URL = 1_400_000

const INPUT_STYLE = {
  height: '30px', padding: '0 8px', borderRadius: '6px', fontSize: '12px',
  border: '1px solid rgba(255,255,255,0.1)', background: 'var(--ag-surface-2, #252538)',
  color: 'var(--ag-text)', boxSizing: 'border-box' as const,
}
const TEXTAREA_STYLE = {
  width: '100%', minHeight: '84px', padding: '8px', borderRadius: '6px', fontSize: '12px',
  lineHeight: 1.6, border: '1px solid rgba(255,255,255,0.1)', background: 'var(--ag-surface-2, #252538)',
  color: 'var(--ag-text)', boxSizing: 'border-box' as const, resize: 'vertical' as const,
  fontFamily: 'inherit',
}

/** 上传前压图：长边 ≤ maxSide 的 JPEG data URL；解码失败时小图原样返回。 */
async function compressImage(file: File, maxSide = 768, quality = 0.82): Promise<string> {
  const raw = await readFileAsDataUrl(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = raw
    })
    const w = img.naturalWidth || img.width
    const h = img.naturalHeight || img.height
    if (w <= 0 || h <= 0) throw new Error('empty image')
    const scale = Math.min(1, maxSide / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (ctx === null) throw new Error('no 2d context')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const out = canvas.toDataURL('image/jpeg', quality)
    if (out.length > MAX_DATA_URL) throw new Error('too large')
    return out
  } catch {
    if (raw.length <= MAX_DATA_URL) return raw
    throw new Error(t('图片太大：压缩后仍超过约 1MB，请换一张小一点的图'))
  }
}

export function CharactersPanel(): unknown {
  const [cards, setCards] = useState<CharacterCard[]>(() => getCharacters())
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  /** 正在编辑的角色 id（空串 = 新角色表单）。 */
  const [editingId, setEditingId] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [refs, setRefs] = useState<string[]>([])

  useEffect(() => {
    ensureCharactersLoaded()
    const off = subscribeCharacters(() => { setCards(getCharacters()) })
    void refreshCharacters().then(() => { setLoaded(true) }).catch((e) => {
      setLoaded(true)
      setError(e instanceof Error ? e.message : t('角色卡读取失败'))
    })
    return () => { off() }
  }, [])

  const resetForm = (): void => {
    setEditingId('')
    setName('')
    setPrompt('')
    setTagsText('')
    setRefs([])
  }

  const startNew = (): void => {
    resetForm()
    setFormOpen(true)
    setError('')
    setNotice('')
  }

  const startEdit = (card: CharacterCard): void => {
    setEditingId(card.id)
    setName(card.name)
    setPrompt(card.prompt)
    setTagsText(card.tags.join('，'))
    setRefs([...card.refImages])
    setFormOpen(true)
    setError('')
    setNotice('')
  }

  const onPickFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    const room = MAX_REFS - refs.length
    if (room <= 0) { setError(t('参考图最多 {0} 张', [MAX_REFS])); return }
    const picked = files.slice(0, room)
    setBusy(true)
    setError('')
    try {
      const next = [...refs]
      for (const file of picked) {
        try {
          next.push(await compressImage(file))
        } catch (e) {
          setError(e instanceof Error ? e.message : t('图片读取失败'))
        }
      }
      setRefs(next)
      if (files.length > picked.length) setNotice(t('参考图最多 {0} 张，多出的已忽略', [MAX_REFS]))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    const trimmed = name.trim()
    if (trimmed === '') { setError(t('请填写角色名')); return }
    if (prompt.trim() === '' && refs.length === 0) { setError(t('至少填写角色提示词或上传一张参考图')); return }
    const tags = tagsText.split(/[,，、\n]/).map(s => s.trim()).filter(s => s !== '')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await saveCharacter({
        ...(editingId !== '' ? { id: editingId } : {}),
        name: trimmed,
        prompt: prompt.trim(),
        refImages: refs,
        tags,
      })
      setNotice(t('已保存角色「{0}」', [trimmed]))
      resetForm()
      setFormOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('保存失败'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (card: CharacterCard): Promise<void> => {
    if (busy) return
    let confirmed = true
    try { confirmed = window.confirm(t('删除角色卡「{0}」？', [card.name])) } catch { confirmed = true }
    if (!confirmed) return
    setBusy(true)
    setError('')
    try {
      await removeCharacter(card.id)
      if (editingId === card.id) { resetForm(); setFormOpen(false) }
      setNotice(t('已删除角色「{0}」', [card.name]))
    } catch (e) {
      setError(e instanceof Error ? e.message : t('删除失败'))
    } finally {
      setBusy(false)
    }
  }

  return createElement('div', { className: 'agnes-settings agnes-char-page', style: { padding: '16px', overflowY: 'auto', height: '100%' } },
    createElement('div', { style: { fontSize: '16px', fontWeight: 700, marginBottom: '4px' } }, t('角色卡')),
    createElement('div', { style: { fontSize: '11px', color: 'var(--ag-text-3, #6e80a3)', marginBottom: '12px' } },
      t('把人物的外观提示词与参考图存成一张卡；到生图 / 生视频页「套用」即可追加提示词并并入参考图。上传的参考图会压缩到长边 768px。')),

    error !== ''
      ? createElement('div', { className: 'agnes-char-msg agnes-char-msg-error', role: 'alert' }, error)
      : null,
    notice !== ''
      ? createElement('div', { className: 'agnes-char-msg', role: 'status' }, notice)
      : null,

    // ── 表单 ──
    formOpen
      ? createElement('div', { className: 'agnes-setting-group agnes-char-form' },
          createElement('div', { className: 'agnes-setting-group-title' },
            editingId === '' ? t('新建角色卡') : t('编辑角色卡')),
          createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
            createElement('input', {
              className: 'agnes-char-input',
              style: { ...INPUT_STYLE, flex: '1 1 200px', minWidth: '160px' },
              value: name,
              placeholder: t('角色名（最多 60 字）'),
              maxLength: 60,
              onChange: (e: Event) => { setName((e.target as HTMLInputElement).value) },
            }),
            createElement('input', {
              className: 'agnes-char-input',
              style: { ...INPUT_STYLE, flex: '1 1 180px', minWidth: '140px' },
              value: tagsText,
              placeholder: t('标签（逗号分隔，可选）'),
              onChange: (e: Event) => { setTagsText((e.target as HTMLInputElement).value) },
            }),
          ),
          createElement('textarea', {
            className: 'agnes-char-prompt',
            style: TEXTAREA_STYLE,
            value: prompt,
            maxLength: 4000,
            placeholder: t('外观 / 造型 / 气质提示词，如：银发少女，黑色风衣，冷静的眼神，全身站姿…'),
            onChange: (e: Event) => { setPrompt((e.target as HTMLTextAreaElement).value) },
          }),
          createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '8px' } },
            createElement('label', { className: 'agnes-btn agnes-btn-sm agnes-btn-secondary agnes-char-upload' },
              t('＋ 上传参考图（{0}/{1}）', [refs.length, MAX_REFS]),
              createElement('input', {
                type: 'file',
                accept: 'image/*',
                multiple: true,
                style: { display: 'none' },
                disabled: busy || refs.length >= MAX_REFS,
                onChange: (e: Event) => {
                  const input = e.target as HTMLInputElement
                  const files = Array.from(input.files ?? [])
                  input.value = ''
                  void onPickFiles(files)
                },
              }),
            ),
            refs.length > 0
              ? createElement('button', {
                  className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                  disabled: busy,
                  onClick: () => { setRefs([]) },
                }, t('清空参考图'))
              : null,
          ),
          refs.length > 0
            ? createElement('div', { className: 'agnes-char-refs' },
                ...refs.map((ref, i) =>
                  createElement('div', { key: i, className: 'agnes-char-ref' },
                    createElement('img', { src: ref, alt: t('参考图 {0}', [i + 1]) }),
                    createElement('button', {
                      className: 'agnes-char-ref-remove',
                      title: t('移除这张参考图'),
                      onClick: () => { setRefs(refs.filter((_, j) => j !== i)) },
                    }, '×'),
                  ),
                ),
              )
            : null,
          createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
              disabled: busy,
              onClick: () => { void submit() },
            }, busy ? t('保存中…') : t('保存角色卡')),
            createElement('button', {
              className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
              disabled: busy,
              onClick: () => { setFormOpen(false); resetForm(); setError('') },
            }, t('取消')),
          ),
        )
      : createElement('div', { style: { marginBottom: '12px' } },
          createElement('button', {
            className: 'agnes-btn agnes-btn-sm agnes-btn-primary',
            onClick: startNew,
          }, t('＋ 新建角色卡')),
        ),

    // ── 列表 ──
    !loaded
      ? createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)' } }, t('正在读取角色卡…'))
      : cards.length === 0
        ? createElement('div', { style: { fontSize: '12px', color: 'var(--ag-text-3, #6e80a3)' } },
            t('还没有角色卡。点「新建角色卡」，填好提示词和参考图后保存。'))
        : createElement('div', { className: 'agnes-char-grid' },
            ...cards.map(card =>
              createElement('div', { key: card.id, className: 'agnes-char-card' },
                createElement('div', { className: 'agnes-char-card-head' },
                  createElement('span', { className: 'agnes-char-name' }, card.name),
                  ...card.tags.map(tag => createElement('span', { key: tag, className: 'agnes-char-tag' }, tag)),
                ),
                card.prompt !== ''
                  ? createElement('div', { className: 'agnes-char-prompt-text' }, card.prompt)
                  : null,
                card.refImages.length > 0
                  ? createElement('div', { className: 'agnes-char-thumbs' },
                      ...card.refImages.map((ref, i) =>
                        createElement('img', { key: i, src: ref, alt: t('{0} 参考图 {1}', [card.name, i + 1]) }),
                      ),
                    )
                  : null,
                createElement('div', { className: 'agnes-char-card-actions' },
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-secondary',
                    disabled: busy,
                    onClick: () => { startEdit(card) },
                  }, t('编辑')),
                  createElement('button', {
                    className: 'agnes-btn agnes-btn-sm agnes-btn-ghost',
                    disabled: busy,
                    onClick: () => { void remove(card) },
                  }, t('删除')),
                ),
              ),
            ),
          ),
  )
}
