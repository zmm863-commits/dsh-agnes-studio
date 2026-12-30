/**
 * 1.7.0 · 创作台项目 → EPUB 电子书（纯本地，无第三方依赖、不联网）。
 *
 * 输入是创作台约定的项目目录（见 ohstory-fs.ts）：
 *  - 长篇：`正文/第NNN章.md`（按章号自然排序；也接受同目录下其它 .md/.txt 章节）
 *  - 短篇：`正文.md`（按 `## 小节标题` 切成多章；没有小节标题就整篇一章）
 * 书名取项目目录名；作者从 `设定.md` / `设定/世界观.md` / `大纲/总纲.md` 的
 * 「作者：xxx」行里找（找不到就不写）；封面取项目根目录的 `封面.png/jpg` 或
 * `cover.png/jpg`。
 *
 * 产出一个 EPUBCON 3 包：mimetype（必须首个且不压缩）+ META-INF/container.xml +
 * OPF（manifest/spine/metadata）+ nav.xhtml + toc.ncx（旧阅读器兼容）+ 每章 XHTML
 * + styles.css + 可选封面。ZIP 用 STORE 不压缩实现，体积略大但兼容性与可验证性
 * 最好——正文都在几十 KB 量级，体积不是瓶颈。
 *
 * 输出落盘在项目目录的 `导出/<书名>.epub`（创作台的文件浏览能看到），同时把
 * 二进制返回给路由做下载。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { safeJoin } from './ohstory-fs.js'

export interface EpubChapter {
  title: string
  /** 章节正文（Markdown）。 */
  markdown: string
}

export interface EpubCover {
  data: Buffer
  ext: 'png' | 'jpg'
}

export interface BuildEpubInput {
  title: string
  author?: string
  language?: string
  chapters: EpubChapter[]
  cover?: EpubCover | null
}

export interface ProjectEpubResult {
  /** 项目内相对路径（POSIX 斜杠）：`导出/<书名>.epub`。 */
  rel: string
  /** 下载文件名。 */
  fileName: string
  chapters: number
  bytes: number
  data: Buffer
}

// ─── XML / HTML 小工具 ──────────────────────────────────────────────────────

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 去掉控制字符，避免 XML 非法字符导致阅读器整本打不开。 */
function xmlText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return escapeXml(String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''))
}

function stripMdHeading(line: string): string {
  return line.replace(/^#{1,6}\s+/, '').replace(/\s+#+\s*$/, '').trim()
}

/** 行内 Markdown → XHTML 片段（先转义再加标记）。 */
function inline(text: string): string {
  let out = escapeXml(text)
  const codes: string[] = []
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    codes.push(`<code>${code}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, href: string) => {
    return `<a href="${escapeXml(href)}">${label}</a>`
  })
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)] ?? '')
  return out
}

/**
 * 把一段 Markdown 转成 XHTML 片段。只覆盖小说正文常见语法（标题、段落、
 * 引用、列表、分隔线、代码块、强调、链接），不支持表格/脚注等扩展。
 */
export function markdownToXhtml(markdown: string): string {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0
  const isBlank = (s: string): boolean => s.trim() === ''
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (isBlank(line)) { i++; continue }
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence !== null) {
      const marker = fence[1] ?? '```'
      i++
      const buf: string[] = []
      while (i < lines.length && (lines[i] ?? '').trim() !== marker) { buf.push(lines[i] ?? ''); i++ }
      if (i < lines.length) i++
      out.push(`<pre><code>${escapeXml(buf.join('\n'))}</code></pre>`)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      const level = (heading[1] ?? '#').length
      out.push(`<h${level}>${inline(stripMdHeading(line))}</h${level}>`)
      i++
      continue
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      out.push('<hr/>')
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const buf: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i] ?? '')) {
        buf.push((lines[i] ?? '').replace(/^\s*>\s?/, ''))
        i++
      }
      // 引用块内空行分多个段落
      const paras = buf.join('\n').split(/\n\s*\n/).map(p => p.trim()).filter(p => p !== '')
      out.push('<blockquote>' + paras.map(p => `<p>${inline(p).replace(/\n/g, '<br/>')}</p>`).join('') + '</blockquote>')
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? '')) {
        items.push(inline((lines[i] ?? '').replace(/^\s*[-*+]\s+/, '')))
        i++
      }
      out.push('<ul>' + items.map(t => `<li>${t}</li>`).join('') + '</ul>')
      continue
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i] ?? '')) {
        items.push(inline((lines[i] ?? '').replace(/^\s*\d+[.)]\s+/, '')))
        i++
      }
      out.push('<ol>' + items.map(t => `<li>${t}</li>`).join('') + '</ol>')
      continue
    }
    const para: string[] = [line]
    i++
    while (i < lines.length) {
      const next = lines[i] ?? ''
      if (isBlank(next) || /^(#{1,6})\s+/.test(next) || /^\s*(```|~~~)/.test(next)
        || /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(next) || /^\s*>/.test(next)
        || /^\s*[-*+]\s+/.test(next) || /^\s*\d+[.)]\s+/.test(next)) break
      para.push(next)
      i++
    }
    out.push(`<p>${inline(para.join('\n')).replace(/\n/g, '<br/>')}</p>`)
  }
  return out.join('\n')
}

// ─── ZIP（STORE，无压缩）────────────────────────────────────────────────────

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xFF]! ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

interface ZipEntry { name: string; data: Buffer }

/** DOS 时间/日期（固定使用当前时间的近似值也无妨；这里用 1980-01-01 保证可复现）。 */
const DOS_TIME = 0
const DOS_DATE = 0x21 // 1980-01-01

function buildZip(entries: ZipEntry[]): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(0, 8) // method: store
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28) // extra
    chunks.push(local, name, entry.data)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4) // version made by
    cd.writeUInt16LE(20, 6) // version needed
    cd.writeUInt16LE(0x0800, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(DOS_TIME, 12)
    cd.writeUInt16LE(DOS_DATE, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(entry.data.length, 20)
    cd.writeUInt32LE(entry.data.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt16LE(0, 30) // extra
    cd.writeUInt16LE(0, 32) // comment
    cd.writeUInt16LE(0, 34) // disk number
    cd.writeUInt16LE(0, 36) // internal attrs
    cd.writeUInt32LE(0, 38) // external attrs
    cd.writeUInt32LE(offset, 42)
    central.push(cd, name)

    offset += local.length + name.length + entry.data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, centralBuf, end])
}

// ─── EPUB 组装 ──────────────────────────────────────────────────────────────

function xhtmlPage(title: string, lang: string, body: string, extraNs = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"${extraNs} xml:lang="${xmlText(lang)}" lang="${xmlText(lang)}">
<head>
<meta charset="utf-8"/>
<title>${xmlText(title)}</title>
<link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${body}
</body>
</html>
`
}

const BOOK_CSS = `html { font-size: 100%; }
body { margin: 0 5%; line-height: 1.8; text-align: justify; }
h1, h2, h3, h4, h5, h6 { line-height: 1.4; margin: 1.1em 0 0.7em; }
h1.chapter-title { font-size: 1.45em; text-align: center; margin: 1.2em 0 1.4em; }
p { text-indent: 2em; margin: 0.55em 0; }
p + p { margin-top: 0.35em; }
blockquote { margin: 0.8em 1.5em; padding-left: 0.8em; border-left: 3px solid #ccc; color: #555; }
blockquote p { text-indent: 0; }
pre { white-space: pre-wrap; word-wrap: break-word; font-size: 0.9em; }
code { font-family: monospace; }
hr { border: 0; border-top: 1px solid #ccc; margin: 1.2em 0; }
ul, ol { margin: 0.6em 0 0.6em 1.6em; padding: 0; }
.titlepage { text-align: center; margin-top: 28%; }
.titlepage h1 { font-size: 2em; text-align: center; text-indent: 0; }
.titlepage .author { font-size: 1.1em; margin-top: 1.2em; text-indent: 0; }
.cover { text-align: center; margin: 0; padding: 0; }
.cover img { max-width: 100%; max-height: 100%; }
nav ol { list-style: none; padding-left: 0; }
nav li { margin: 0.4em 0; }
`

function hashUuid(seed: string): string {
  const h = createHash('sha1').update(seed).digest()
  h[6] = (h[6]! & 0x0f) | 0x50
  h[8] = (h[8]! & 0x3f) | 0x80
  const hex = h.subarray(0, 16).toString('hex')
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * 组装 EPUB 二进制。
 * @param input - 书名、作者、章节（至少一章）。
 * @returns EPUB 文件内容。
 */
export function buildEpub(input: BuildEpubInput): Buffer {
  const title = String(input.title ?? '').trim() || '未命名作品'
  const author = String(input.author ?? '').trim()
  const language = String(input.language ?? '').trim() || 'zh-CN'
  const chapters = (input.chapters ?? []).filter(c => c !== null && typeof c === 'object')
  if (chapters.length === 0) throw new Error('没有可导出的正文：至少需要一章内容')

  const bookId = hashUuid([title, author, ...chapters.map(c => c.title + '\n' + c.markdown)].join('\u0001'))
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  const files: ZipEntry[] = []
  files.push({ name: 'mimetype', data: Buffer.from('application/epub+zip', 'utf8') })
  files.push({
    name: 'META-INF/container.xml',
    data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`, 'utf8'),
  })

  const chapterFiles: Array<{ id: string; href: string; title: string }> = []
  chapters.forEach((chapter, index) => {
    const n = String(index + 1).padStart(3, '0')
    const href = `chap-${n}.xhtml`
    const heading = String(chapter.title ?? '').trim() || `第 ${index + 1} 章`
    const body = `<section class="chapter" id="chap-${n}">
<h1 class="chapter-title">${xmlText(heading)}</h1>
${markdownToXhtml(chapter.markdown)}
</section>`
    files.push({ name: `OEBPS/${href}`, data: Buffer.from(xhtmlPage(heading, language, body), 'utf8') })
    chapterFiles.push({ id: `chap-${index + 1}`, href, title: heading })
  })

  // 书名页（无封面时作为首屏；有封面时放在封面后）
  const titleBody = `<section class="titlepage">
<h1>${xmlText(title)}</h1>
${author !== '' ? `<p class="author">${xmlText(author)}</p>` : ''}
</section>`
  files.push({ name: 'OEBPS/titlepage.xhtml', data: Buffer.from(xhtmlPage(title, language, titleBody), 'utf8') })

  let hasCover = false
  let coverHref = ''
  if (input.cover !== undefined && input.cover !== null && Buffer.isBuffer(input.cover.data) && input.cover.data.length > 0) {
    hasCover = true
    coverHref = `cover.${input.cover.ext === 'png' ? 'png' : 'jpg'}`
    files.push({ name: `OEBPS/${coverHref}`, data: input.cover.data })
    const coverBody = `<section class="cover"><img src="${coverHref}" alt="${xmlText(title)}"/></section>`
    files.push({ name: 'OEBPS/cover.xhtml', data: Buffer.from(xhtmlPage(title, language, coverBody), 'utf8') })
  }

  // nav.xhtml
  const navItems = chapterFiles
    .map((c, index) => `<li><a href="${c.href}">${xmlText(c.title)}</a></li>`)
    .join('\n')
  const navBody = `<nav epub:type="toc" id="toc">
<h1>目录</h1>
<ol>
${navItems}
</ol>
</nav>`
  files.push({
    name: 'OEBPS/nav.xhtml',
    data: Buffer.from(xhtmlPage('目录', language, navBody, ' xmlns:epub="http://www.idpf.org/2007/ops"'), 'utf8'),
  })

  // toc.ncx（EPUB2 兼容）
  const navPoints = chapterFiles.map((c, index) => `  <navPoint id="np-${index + 1}" playOrder="${index + 1}">
    <navLabel><text>${xmlText(c.title)}</text></navLabel>
    <content src="${c.href}"/>
  </navPoint>`).join('\n')
  files.push({
    name: 'OEBPS/toc.ncx',
    data: Buffer.from(`<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${xmlText(bookId)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${xmlText(title)}</text></docTitle>
  <navMap>
${navPoints}
  </navMap>
</ncx>
`, 'utf8'),
  })

  files.push({ name: 'OEBPS/styles.css', data: Buffer.from(BOOK_CSS, 'utf8') })

  // content.opf
  const manifest: string[] = [
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '    <item id="css" href="styles.css" media-type="text/css"/>',
    '    <item id="titlepage" href="titlepage.xhtml" media-type="application/xhtml+xml"/>',
  ]
  if (hasCover) {
    manifest.push(`    <item id="cover-image" href="${coverHref}" media-type="image/${coverHref.endsWith('.png') ? 'png' : 'jpeg'}" properties="cover-image"/>`)
    manifest.push('    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>')
  }
  for (const c of chapterFiles) {
    manifest.push(`    <item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`)
  }
  const spine: string[] = []
  if (hasCover) spine.push('    <itemref idref="cover"/>')
  spine.push('    <itemref idref="titlepage"/>')
  for (const c of chapterFiles) spine.push(`    <itemref idref="${c.id}"/>`)

  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${xmlText(language)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${xmlText(bookId)}</dc:identifier>
    <dc:title>${xmlText(title)}</dc:title>
${author !== '' ? `    <dc:creator>${xmlText(author)}</dc:creator>\n` : ''}    <dc:language>${xmlText(language)}</dc:language>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
${manifest.join('\n')}
  </manifest>
  <spine toc="ncx">
${spine.join('\n')}
  </spine>
</package>
`
  files.push({ name: 'OEBPS/content.opf', data: Buffer.from(opf, 'utf8') })

  return buildZip(files)
}

// ─── 从创作台项目收集章节 ────────────────────────────────────────────────────

/** 去掉文件名里不适合做文件名的字符。 */
function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名作品'
}

function readTextIfExists(file: string): string {
  try {
    const st = statSync(file)
    if (!st.isFile() || st.size > 16 * 1024 * 1024) return ''
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function firstNameHeading(markdown: string): { title: string; rest: string } {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let idx = 0
  while (idx < lines.length && (lines[idx] ?? '').trim() === '') idx++
  const first = lines[idx] ?? ''
  const m = /^#\s+(.*)$/.exec(first.trim())
  if (m !== null) {
    return { title: stripMdHeading(first.trim()), rest: [...lines.slice(0, idx), ...lines.slice(idx + 1)].join('\n') }
  }
  return { title: '', rest: markdown.replace(/\r\n?/g, '\n') }
}

function chapterSortKey(name: string): [number, string] {
  const m = /第\s*(\d+)\s*章/.exec(name)
  return [m !== null ? Number(m[1]) : Number.MAX_SAFE_INTEGER, name]
}

/**
 * 从项目目录收集 EPUB 所需的章节与元数据。
 * @param projectDir - 项目绝对路径。
 * @param fallbackTitle - 书名兜底（项目目录名）。
 */
function collectBook(projectDir: string, fallbackTitle: string): BuildEpubInput {
  const title = basename(projectDir) || fallbackTitle
  const chapters: EpubChapter[] = []

  const bodyDir = join(projectDir, '正文')
  let isDir = false
  try { isDir = statSync(bodyDir).isDirectory() } catch { isDir = false }

  if (isDir) {
    const names = readdirSync(bodyDir)
      .filter(n => n.startsWith('.') === false && ['.md', '.txt', '.markdown'].includes(extname(n).toLowerCase()))
      .sort((a, b) => {
        const [na, sa] = chapterSortKey(a)
        const [nb, sb] = chapterSortKey(b)
        return na !== nb ? na - nb : sa.localeCompare(sb, 'zh-Hans-CN')
      })
    for (const name of names) {
      const raw = readTextIfExists(join(bodyDir, name))
      if (raw.trim() === '') continue
      const h = firstNameHeading(raw)
      const base = name.replace(/\.(md|txt|markdown)$/i, '')
      const heading = h.title !== '' ? h.title : base
      const body = h.title !== '' ? h.rest : raw
      if (body.trim() === '') continue
      chapters.push({ title: heading, markdown: body })
    }
  } else {
    const shortFile = join(projectDir, '正文.md')
    const raw = readTextIfExists(shortFile)
    if (raw.trim() !== '') {
      const h = firstNameHeading(raw)
      // 短篇：按顶级 `## ` 小节切章
      const src = h.title !== '' ? h.rest : raw
      const lines = src.replace(/\r\n?/g, '\n').split('\n')
      const sections: Array<{ title: string; lines: string[] }> = []
      let current: { title: string; lines: string[] } | null = null
      for (const line of lines) {
        const sec = /^##\s+(.*)$/.exec(line)
        if (sec !== null) {
          if (current !== null) sections.push(current)
          current = { title: stripMdHeading(line) || `第 ${sections.length + 1} 节`, lines: [] }
        } else if (current !== null) {
          current.lines.push(line)
        } else if (line.trim() !== '') {
          current = { title: h.title !== '' ? h.title : title, lines: [line] }
        }
      }
      if (current !== null) sections.push(current)
      for (const sec of sections) {
        const body = sec.lines.join('\n')
        if (body.trim() === '') continue
        chapters.push({ title: sec.title, markdown: body })
      }
    }
  }

  if (chapters.length === 0) throw new Error('项目里还没有正文：请先写「正文/第xxx章.md」或「正文.md」再导出')

  // 作者：从设定/总纲里找「作者：xxx」
  let author = ''
  for (const rel of ['设定.md', '设定/世界观.md', '大纲/总纲.md', '大纲/作者的话.md']) {
    const text = readTextIfExists(join(projectDir, ...rel.split('/')))
    const m = /^\s*[-*>#\s]*作者\s*[:：]\s*(.+?)\s*$/m.exec(text)
    if (m !== null && (m[1] ?? '').trim() !== '') { author = (m[1] ?? '').trim(); break }
  }

  // 封面
  let cover: EpubCover | null = null
  for (const name of ['封面.png', '封面.jpg', '封面.jpeg', 'cover.png', 'cover.jpg', 'cover.jpeg']) {
    const file = join(projectDir, name)
    try {
      const st = statSync(file)
      if (!st.isFile() || st.size > 12 * 1024 * 1024 || st.size === 0) continue
      const ext = /\.png$/i.test(name) ? 'png' : 'jpg'
      cover = { data: readFileSync(file), ext }
      break
    } catch { /* 继续找下一个候选 */ }
  }

  return { title, author, chapters, cover }
}

/**
 * 把创作台项目导出成 EPUB：写到项目 `导出/<书名>.epub` 并返回二进制。
 * @param root - 工作区根目录（绝对路径）。
 * @param dir - 项目目录（相对 root）。
 * @returns 导出结果（含 epub 数据）。
 */
export function exportProjectEpub(root: string, dir: string): ProjectEpubResult {
  const relDir = String(dir ?? '').trim().replace(/\\/g, '/')
  if (relDir === '') throw new Error('缺少项目目录')
  const projectDir = safeJoin(root, relDir)
  let isDir = false
  try { isDir = statSync(projectDir).isDirectory() } catch { isDir = false }
  if (!isDir) throw new Error('项目目录不存在：' + relDir)
  const book = collectBook(projectDir, basename(projectDir))
  const data = buildEpub(book)
  const outDir = join(projectDir, '导出')
  mkdirSync(outDir, { recursive: true })
  const fileName = sanitizeFileName(book.title) + '.epub'
  const outAbs = join(outDir, fileName)
  writeFileSync(outAbs, data)
  return {
    rel: `${relDir}/导出/${fileName}`,
    fileName,
    chapters: book.chapters.length,
    bytes: data.length,
    data,
  }
}
