#!/usr/bin/env node
/**
 * style-audit.mjs —— dsh-agnes-studio 样式层审计 / 门禁脚本（1.3.0 W1-C）
 *
 * 【为什么需要它】
 * 样式曾经是「35 个层号、36 个文件、约 1 万行」逐层叠加出来的：同一个选择器在
 * 暗色层、浅色层、渐变层、dock 层里各写一遍，靠"后写的赢"生效。层数越多，
 * 「我改的颜色到底被哪一层覆盖了」就越难回答，`--ag-*` 令牌同理。本脚本把这份
 * 隐式层叠关系变成**可数、可验证、可门禁**的显式数据：
 *   · 层数 / 文件数、层号是否重复；
 *   · 唯一选择器数、跨层重复选择器数；
 *   · 被同选择器/同上下文的后来声明完全覆盖的重复声明（shadowed）；
 *   · `--ag-*` 自定义属性的重复定义统计。
 *
 * 【为什么这样解析，而不是用正则】
 * CSS 里 ``/* } *​/``、`content: ";}"`、`@media` 里再套规则、逗号选择器、
 * `!important` 都会骗过正则。这里实现了一个够用的小型 CSS 扫描器：注释、字符串、
 * 括号深度都按字符状态机处理，@media/@supports/@layer/@container 递归进入，
 * @keyframes 单独归档（from/to/百分比**不算**普通选择器），逗号按顶层拆分，
 * `!important` 单独解析。不引入任何 npm 依赖。
 *
 * 【真实拼接顺序】
 * 不猜文件顺序：解析 `src/client/styles.ts` 的 import、顶层 const 表达式和
 * `const CSS = [...]` 数组，按数组元素求值得到每个层的 CSS 文本。数组顺序就是
 * 层叠顺序。层对应的源文件由表达式里的标识符回溯到 import。
 *
 * 【--verify 的"等价"到底验什么】
 * 基线快照（scripts/style-baseline.css）是**合并前** 36 个文件按原顺序的
 * 规范化 CSS。合并层时要求归一化文本逐字节相同（`--verify-exact`）；之后为删掉
 * 永不生效的 shadowed 声明，文本必然变化，所以 `--verify <基线>` 校验的是更强的
 * 语义等价：
 *   1) 对每个 (单个选择器, 上下文) 的每个属性，最终胜出的声明（值、!important）
 *      与基线完全一致 —— 这正是"最终有效声明集合不变"；
 *   2) 全表「存活声明」按文档顺序的签名与基线一致 —— 防止规则顺序/选择器列表
 *      被悄悄改动；
 *   3) @keyframes、@font-face 等其他 at-rule 块与语句的规范化文本一致。
 * 三者都过才退出 0。
 *
 * 用法：
 *   node scripts/style-audit.mjs
 *   node scripts/style-audit.mjs --check
 *   node scripts/style-audit.mjs --snapshot <file>
 *   node scripts/style-audit.mjs --verify <baseline>
 *   node scripts/style-audit.mjs --verify-exact <baseline>
 *   node scripts/style-audit.mjs --json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SCRIPT_DIR, '..')
const STYLES_TS = path.join(ROOT, 'src/client/styles.ts')
const STYLES_DIR = path.join(ROOT, 'src/client/styles')

/** 门禁预算：这些是"历史遗留、本轮不强行消灭"的指标，只能降不能升。 */
const GATE = {
  maxLayers: 12,
  // 跨层重复选择器：合并到 12 层后仍存在的历史同选择器分层覆盖（如标题栏在
  // shell / themes / dock 各自精修）。不再新增；后续按组件收编时才允许下调。
  maxCrossLayerDuplicateSelectors: Number(process.env.AG_STYLE_MAX_CROSS_LAYER_DUP ?? 87),
}

/* ═══════════════════════════════════════════════════════════════════════
   一、从 TS 源码里读取真实的层拼接顺序
   ═══════════════════════════════════════════════════════════════════════ */

/** 把 TS 注释替换成空格（不改变长度，字符串/模板字面量原样保留）。 */
function maskTsComments(src) {
  const out = src.split('')
  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      i = skipQuoted(src, i)
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      let j = i
      while (j < src.length && src[j] !== '\n') j++
      for (let k = i; k < j; k++) out[k] = ' '
      i = j
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      let j = i + 2
      while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) j++
      j = Math.min(src.length, j + 2)
      for (let k = i; k < j; k++) out[k] = src[k] === '\n' ? '\n' : ' '
      i = j
      continue
    }
    i++
  }
  return out.join('')
}

/** 跳过 JS 字符串/模板字面量，返回闭合引号之后的位置。 */
function skipQuoted(src, start) {
  const quote = src[start]
  let i = start + 1
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === quote) return i + 1
    i++
  }
  return src.length
}

/** 解析 JS 模板字面量（仅支持无 ${} 插值的静态模板；当前样式文件全部如此）。 */
function readTemplateLiteral(src, pos) {
  if (src[pos] !== '`') throw new Error(`期望模板字面量，实际字符 ${JSON.stringify(src[pos])} @${pos}`)
  let out = ''
  let i = pos + 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\\') {
      const n = src[i + 1]
      const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' }
      if (n in map) {
        out += map[n]
        i += 2
      } else if (n === 'u') {
        if (src[i + 2] === '{') {
          const close = src.indexOf('}', i + 3)
          out += String.fromCodePoint(parseInt(src.slice(i + 3, close), 16))
          i = close + 1
        } else {
          out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16))
          i += 6
        }
      } else if (n === 'x') {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16))
        i += 4
      } else if (n === '\n') {
        i += 2 // 行续接
      } else {
        out += n
        i += 2
      }
      continue
    }
    if (c === '$' && src[i + 1] === '{') {
      throw new Error('样式模板字符串出现 ${...} 插值，审计脚本无法静态求值；请改为静态文本')
    }
    if (c === '`') return { value: out, end: i + 1 }
    out += c
    i++
  }
  throw new Error('模板字面量未闭合')
}

/** 解析 JS 单/双引号字符串。 */
function readQuoted(src, pos) {
  const quote = src[pos]
  let out = ''
  let i = pos + 1
  while (i < src.length) {
    if (src[i] === '\\') {
      out += src[i + 1]
      i += 2
      continue
    }
    if (src[i] === quote) return { value: out, end: i + 1 }
    out += src[i]
    i++
  }
  throw new Error('字符串未闭合')
}

function skipSpace(src, i) {
  while (i < src.length && /\s/.test(src[i])) i++
  return i
}

/** 读取一个样式文件里所有 `export const X = \`...\`` 的字符串。 */
function readStyleModule(file) {
  const raw = fs.readFileSync(file, 'utf8')
  const src = maskTsComments(raw)
  const exports = new Map()
  const re = /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*/g
  let m
  while ((m = re.exec(src)) !== null) {
    let p = skipSpace(src, re.lastIndex)
    if (src[p] !== '`') {
      throw new Error(`${path.relative(ROOT, file)}: export const ${m[1]} 不是静态模板字符串，无法审计`)
    }
    const t = readTemplateLiteral(src, p)
    exports.set(m[1], t.value)
    re.lastIndex = t.end
  }
  return exports
}

/**
 * 解析 styles.ts：imports → 顶层 const 表达式 → CSS 数组。
 * 只支持样式入口实际用到的表达式形态：标识符、模板/引号字符串、`+` 拼接、数组。
 */
function evaluateStylesEntry() {
  const raw = fs.readFileSync(STYLES_TS, 'utf8')
  const src = maskTsComments(raw)
  const env = new Map()
  const moduleCache = new Map()
  const importRe = /import\s*\{([\s\S]*?)\}\s*from\s*['"]([^'"]+)['"]/g
  let m
  while ((m = importRe.exec(src)) !== null) {
    const specFile = path.resolve(path.dirname(STYLES_TS), m[2])
    const rel = path.relative(ROOT, specFile).split(path.sep).join('/')
    if (!moduleCache.has(specFile)) moduleCache.set(specFile, readStyleModule(specFile))
    const mod = moduleCache.get(specFile)
    for (const part of m[1].split(',')) {
      const spec = part.trim()
      if (!spec) continue
      const [orig, alias] = spec.split(/\s+as\s+/).map((s) => s.trim())
      if (!mod.has(orig)) throw new Error(`${rel} 未导出 ${orig}`)
      env.set(alias || orig, { kind: 'css', value: mod.get(orig), sources: [path.basename(specFile)] })
    }
  }
  const declRe = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*/g
  const cssArray = []
  while ((m = declRe.exec(src)) !== null) {
    const p = skipSpace(src, declRe.lastIndex)
    const res = parseExpr(src, p, env)
    if (res.kind === 'array') {
      // CSS = [ ... ]：数组顺序即层叠顺序；它就是入口要的最终值，后面的
      // const STYLE_ID / 函数体内的局部变量与本脚本无关，停止求值。
      cssArray.length = 0
      for (const item of res.items) cssArray.push(item)
      env.set(m[1], res)
      break
    } else {
      env.set(m[1], res)
    }
    declRe.lastIndex = res.end
  }
  if (cssArray.length === 0) throw new Error('styles.ts 中未找到 const CSS = [ ... ] 数组')
  const layers = cssArray.map((item, i) => ({
    index: i + 1,
    css: item.value,
    sources: item.sources,
  }))
  return { layers, styleFiles: fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith('.ts')).sort() }
}

function parseExpr(src, pos, env) {
  let i = skipSpace(src, pos)
  if (src[i] === '[') {
    const items = []
    i++
    for (;;) {
      i = skipSpace(src, i)
      if (src[i] === ']') {
        i++
        break
      }
      if (i >= src.length) throw new Error('数组未闭合')
      const item = parseExpr(src, i, env)
      items.push(item)
      i = skipSpace(src, item.end)
      if (src[i] === ',') {
        i++
        continue
      }
      if (src[i] === ']') {
        i++
        break
      }
      throw new Error(`数组元素之间期望 , 或 ]，实际 ${JSON.stringify(src[i])} @${i}`)
    }
    return { kind: 'array', items, end: i }
  }
  let acc = parseTerm(src, i, env)
  i = skipSpace(src, acc.end)
  while (src[i] === '+') {
    const rhs = parseTerm(src, skipSpace(src, i + 1), env)
    acc = {
      kind: 'css',
      value: acc.value + rhs.value,
      sources: [...new Set([...acc.sources, ...rhs.sources])],
      end: rhs.end,
    }
    i = skipSpace(src, acc.end)
  }
  return { ...acc, end: i }
}

function parseTerm(src, pos, env) {
  let i = skipSpace(src, pos)
  const c = src[i]
  if (c === '`') {
    const t = readTemplateLiteral(src, i)
    return { kind: 'css', value: t.value, sources: [], end: t.end }
  }
  if (c === '"' || c === "'") {
    const q = readQuoted(src, i)
    return { kind: 'css', value: q.value, sources: [], end: q.end }
  }
  const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i))
  if (!id) throw new Error(`无法解析表达式，起始字符 ${JSON.stringify(c)} @${i}`)
  const name = id[0]
  const val = env.get(name)
  if (!val) throw new Error(`styles.ts 引用了未定义标识符 ${name}`)
  return { ...val, end: i + name.length }
}

/* ═══════════════════════════════════════════════════════════════════════
   二、CSS 扫描器
   ═══════════════════════════════════════════════════════════════════════ */

/** 注释替换成空格（保留长度与换行，偏移不漂移）；字符串里的 /* 不受影响。 */
function maskCssComments(css) {
  const out = css.split('')
  let i = 0
  while (i < css.length) {
    const c = css[i]
    if (c === '"' || c === "'") {
      i = skipCssString(css, i)
      continue
    }
    if (c === '/' && css[i + 1] === '*') {
      let j = i + 2
      while (j < css.length && !(css[j] === '*' && css[j + 1] === '/')) j++
      j = Math.min(css.length, j + 2)
      for (let k = i; k < j; k++) out[k] = css[k] === '\n' ? '\n' : ' '
      i = j
      continue
    }
    i++
  }
  return out.join('')
}

function skipCssString(s, start) {
  const quote = s[start]
  let i = start + 1
  while (i < s.length) {
    if (s[i] === '\\') {
      i += 2
      continue
    }
    if (s[i] === quote) return i + 1
    i++
  }
  return s.length
}

const collapse = (s) => s.replace(/\s+/g, ' ').trim()

function normalizeCssText(css) {
  return collapse(maskCssComments(css))
}

/** 在顶层（括号深度 0、忽略字符串/注释已 mask）找到 { 或 ; 或 }。 */
function findPreludeStop(s, start, end) {
  let depth = 0
  let i = start
  while (i < end) {
    const c = s[i]
    if (c === '"' || c === "'") {
      i = skipCssString(s, i)
      continue
    }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1)
    else if (depth === 0 && (c === '{' || c === ';' || c === '}')) return i
    i++
  }
  return end
}

function findMatchingBrace(s, open, end) {
  let depth = 1
  let i = open + 1
  while (i < end) {
    const c = s[i]
    if (c === '"' || c === "'") {
      i = skipCssString(s, i)
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return end
}

/** 按顶层逗号拆选择器列表（:is(.a, .b) 里的逗号不拆）。 */
function splitSelectors(prelude) {
  const out = []
  let depth = 0
  let start = 0
  let i = 0
  while (i < prelude.length) {
    const c = prelude[i]
    if (c === '"' || c === "'") {
      i = skipCssString(prelude, i)
      continue
    }
    if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1)
    else if (c === ',' && depth === 0) {
      out.push(prelude.slice(start, i))
      start = i + 1
    }
    i++
  }
  out.push(prelude.slice(start))
  return out.map((x) => collapse(x)).filter(Boolean)
}

function collapseSelector(sel) {
  return collapse(sel)
}
const normalizeAtPrelude = (prelude) => {
  const c = collapse(prelude)
  return c.replace(/^@([-\w]+)/, (_, name) => '@' + name.toLowerCase())
}

/** 解析块内声明；s 必须是 maskCssComments 后的文本。 */
function parseDeclarations(s, start, end) {
  const decls = []
  let i = start
  while (i < end) {
    let j = i
    let depth = 0
    while (j < end) {
      const c = s[j]
      if (c === '"' || c === "'") {
        j = skipCssString(s, j)
        continue
      }
      if (c === '(' || c === '[') depth++
      else if (c === ')' || c === ']') depth = Math.max(0, depth - 1)
      else if (c === ';' && depth === 0) break
      j++
    }
    let a = i
    let b = Math.min(j, end)
    while (a < b && /\s/.test(s[a])) a++
    while (b > a && /\s/.test(s[b - 1])) b--
    if (b > a) {
      // 找第一个顶层冒号（字符串与括号内的冒号不算）
      let colon = -1
      let d = 0
      let k = a
      while (k < b) {
        const c = s[k]
        if (c === '"' || c === "'") {
          k = skipCssString(s, k)
          continue
        }
        if (c === '(' || c === '[') d++
        else if (c === ')' || c === ']') d = Math.max(0, d - 1)
        else if (c === ':' && d === 0) {
          colon = k
          break
        }
        k++
      }
      if (colon > a) {
        const prop = collapse(s.slice(a, colon))
        let value = s.slice(colon + 1, b).trim()
        let important = false
        const im = value.match(/!\s*important\s*$/i)
        if (im) {
          important = true
          value = value.slice(0, im.index)
        }
        decls.push({
          prop,
          value: collapse(value),
          important,
          start: a,
          end: b,
        })
      }
    }
    i = j + 1
  }
  return decls
}

/**
 * 解析整段 CSS。
 * 返回 { rules, atBlocks, keyframes, atStatements }：
 *   rules:      普通限定规则 { selectors, context, decls, start, end, dedupeSafe }
 *   atBlocks:   其它 at-rule 块（@font-face/@page/...）{ label, context, decls, raw }
 *   keyframes:  { name, context, raw }（内部 from/to/百分比不进入 rules）
 *   atStatements: @import 等无块 at-rule { text, context }
 */
function parseStylesheet(input) {
  const s = maskCssComments(input)
  const out = { rules: [], atBlocks: [], keyframes: [], atStatements: [] }
  const MEDIA_LIKE = new Set(['media', 'supports', 'layer', 'container', 'document', 'scope'])
  const KEYFRAMES_LIKE = new Set(['keyframes', '-webkit-keyframes', '-moz-keyframes', '-o-keyframes'])

  function parseRange(start, end, context, dedupeSafe) {
    let i = start
    while (i < end) {
      while (i < end && /\s/.test(s[i])) i++
      if (i >= end) break
      const stop = findPreludeStop(s, i, end)
      if (stop >= end) break
      const ch = s[stop]
      const preludeRaw = s.slice(i, stop)
      if (ch === ';') {
        const text = collapse(preludeRaw)
        if (text) out.atStatements.push({ text, context })
        i = stop + 1
        continue
      }
      if (ch === '}') {
        i = stop + 1
        continue
      }
      // ch === '{'
      const close = findMatchingBrace(s, stop, end)
      const innerStart = stop + 1
      const innerEnd = close
      if (preludeRaw.trim().startsWith('@')) {
        const prelude = normalizeAtPrelude(preludeRaw)
        const atName = (prelude.match(/^@([-\w]+)/) || [, ''])[1]
        if (MEDIA_LIKE.has(atName)) {
          parseRange(innerStart, innerEnd, [...context, prelude], dedupeSafe)
        } else if (KEYFRAMES_LIKE.has(atName)) {
          out.keyframes.push({ name: prelude, context, raw: collapse(s.slice(innerStart, innerEnd)) })
        } else {
          const decls = parseDeclarations(s, innerStart, innerEnd)
          out.atBlocks.push({
            label: prelude,
            context,
            decls,
            raw: collapse(s.slice(innerStart, innerEnd)),
            start: i,
            end: close + 1,
          })
        }
      } else {
        const selectors = splitSelectors(preludeRaw).map(collapseSelector)
        const decls = parseDeclarations(s, innerStart, innerEnd)
        out.rules.push({
          selectors,
          context,
          decls,
          start: i,
          end: close + 1,
          prelude: collapse(preludeRaw),
          dedupeSafe,
        })
      }
      i = close + 1
    }
  }

  parseRange(0, s.length, [], true)
  return out
}

/* ═══════════════════════════════════════════════════════════════════════
   三、shadowed 声明分析 / 去重
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * 标记"永远不会生效"的声明（dead set）。
 *
 * 算法依据（保守）：
 *   · 只在**相同上下文**（@media/@supports/@layer/@container 链完全一致）且
 * loaded **选择器列表集合完全相同**的规则之间比较；不跨上下文、不做子集/超集
 *     推断 —— 少删但绝不误删。
 *   · 同一个属性：!important 压过普通声明；同重要性时文档顺序靠后的胜出。
 *     因此"胜者"之外的同属性声明在该 (选择器列表, 上下文) 下永远不生效。
 *   · 只比较**完全相同的属性名**，不展开/推断简写（background 与
 *     background-color 互不视为覆盖），避免简写语义误伤。
 *   · @keyframes 内部完全不参与；@font-face 等独立 at-rule 块只在块内去重。
 *   · 规则内重复声明（同一块里同属性写两遍）同样按"后写胜出 / important 优先"。
 */
function markShadowed(parsed) {
  const dead = new Set()
  const stats = { crossRule: 0, intraRule: 0, importantOverride: 0 }

  const groups = new Map()
  for (const rule of parsed.rules) {
    if (!rule.dedupeSafe || rule.selectors.length === 0) {
      markWithinBlock(rule.decls, dead, stats, 'intraRule')
      continue
    }
    const ctxKey = rule.context.join(' || ')
    const selKey = [...new Set(rule.selectors)].sort().join(' , ')
    const key = `${ctxKey} ## ${selKey}`
    let g = groups.get(key)
    if (!g) {
      g = []
      groups.set(key, g)
    }
    g.push(rule)
  }

  for (const rules of groups.values()) {
    const byProp = new Map()
    for (const rule of rules) {
      for (const d of rule.decls) {
        if (!d.prop) continue
        let arr = byProp.get(d.prop)
        if (!arr) {
          arr = []
          byProp.set(d.prop, arr)
        }
        arr.push(d)
      }
    }
    for (const arr of byProp.values()) {
      if (arr.length < 2) continue
      const hasImportant = arr.some((d) => d.important)
      let winner = null
      for (const d of arr) {
        if (hasImportant) {
          if (d.important) winner = d
        } else {
          winner = d
        }
      }
      for (const d of arr) {
        if (d !== winner) {
          dead.add(d)
          stats.crossRule++
          if (d.important && !winner.important) stats.importantOverride++ // 理论不成立：important 恒胜
        }
      }
    }
  }

  for (const block of parsed.atBlocks) markWithinBlock(block.decls, dead, stats, 'intraRule')
  return { dead, stats }
}

function markWithinBlock(decls, dead, stats, bucket) {
  const byProp = new Map()
  for (const d of decls) {
    if (!d.prop) continue
    let arr = byProp.get(d.prop)
    if (!arr) {
      arr = []
      byProp.set(d.prop, arr)
    }
    arr.push(d)
  }
  for (const arr of byProp.values()) {
    if (arr.length < 2) continue
    const hasImportant = arr.some((d) => d.important)
    let winner = null
    for (const d of arr) {
      if (hasImportant) {
        if (d.important) winner = d
      } else {
        winner = d
      }
    }
    for (const d of arr) {
      if (d !== winner) {
        dead.add(d)
        stats[bucket]++
      }
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════
   四、统计与语义签名
   ═══════════════════════════════════════════════════════════════════════ */

function layerOffsets(layers) {
  const offs = [0]
  for (const l of layers) offs.push(offs[offs.length - 1] + l.css.length)
  return offs
}

function layerIndexAt(offs, pos) {
  // 层区间 [offs[i], offs[i+1])；规则起点落在哪层就归哪层
  let lo = 0
  let hi = offs.length - 2
  if (pos < offs[0]) return 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (offs[mid] <= pos) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

function collectStats(entry, parsed) {
  const { layers, styleFiles } = entry
  const offs = layerOffsets(layers)
  const { dead, stats: shadowStats } = markShadowed(parsed)

  // 层号重复（文件名前缀）
  const byNum = new Map()
  for (const f of styleFiles) {
    const m = /^(\d+)-/.exec(f)
    if (!m) continue
    const n = Number(m[1])
    if (!byNum.has(n)) byNum.set(n, [])
    byNum.get(n).push(f)
  }
  const duplicateLayerNumbers = [...byNum.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([n, files]) => ({ n, files: files.sort() }))
    .sort((a, b) => a.n - b.n)

  const referenced = new Set(layers.flatMap((l) => l.sources))
  const orphanFiles = styleFiles.filter((f) => !referenced.has(f))

  // 选择器 → 出现的层集合
  const selectorLayers = new Map()
  const keyframeSelectorNames = []
  for (const rule of parsed.rules) {
    const li = layerIndexAt(offs, rule.start)
    for (const sel of rule.selectors) {
      if (!selectorLayers.has(sel)) selectorLayers.set(sel, new Set())
      selectorLayers.get(sel).add(li)
    }
  }
  for (const kf of parsed.keyframes) keyframeSelectorNames.push(kf.name)

  const uniqueSelectors = selectorLayers.size
  const crossLayer = [...selectorLayers.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([sel, set]) => ({ selector: sel, layers: [...set].sort((a, b) => a - b) }))
    .sort((a, b) => a.selector.localeCompare(b.selector))

  // --ag-* 自定义属性统计
  const customDefs = []
  for (const rule of parsed.rules) {
    const li = layerIndexAt(offs, rule.start)
    for (const d of rule.decls) {
      if (d.prop.startsWith('--ag-')) {
        customDefs.push({ name: d.prop, dead: dead.has(d), layer: li, context: rule.context })
      }
    }
  }
  for (const block of parsed.atBlocks) {
    for (const d of block.decls) {
      if (d.prop.startsWith('--ag-')) customDefs.push({ name: d.prop, dead: dead.has(d), layer: 0, context: [...block.context, block.label] })
    }
  }
  const names = new Map()
  for (const def of customDefs) {
    if (!names.has(def.name)) names.set(def.name, [])
    names.get(def.name).push(def)
  }
  const duplicateNames = [...names.entries()].filter(([, arr]) => arr.length > 1)
  const customStats = {
    definitions: customDefs.length,
    uniqueNames: names.size,
    namesDefinedMultipleTimes: duplicateNames.length,
    redundantDefinitions: customDefs.length - names.size,
    shadowedDefinitions: customDefs.filter((d) => d.dead).length,
    duplicateNameList: duplicateNames.map(([name, arr]) => ({ name, count: arr.length, layers: [...new Set(arr.map((x) => x.layer))].sort((a, b) => a - b) })),
  }

  return {
    layerCount: layers.length,
    layers: layers.map((l) => ({ index: l.index, sources: l.sources, bytes: l.css.length })),
    styleFileCount: styleFiles.length,
    orphanFiles,
    duplicateLayerNumbers,
    totalRules: parsed.rules.length,
    mediaLikeBlocks: parsed.rules.filter((r) => r.context.length > 0).length,
    keyframesCount: parsed.keyframes.length,
    atBlocksCount: parsed.atBlocks.length,
    atStatementsCount: parsed.atStatements.length,
    uniqueSelectors,
    crossLayerDuplicateSelectors: crossLayer.length,
    crossLayerSelectors: crossLayer,
    shadowedDeclarations: dead.size,
    shadowStats,
    customStats,
    _dead: dead,
    _parsed: parsed,
  }
}

/** 每个 (单个选择器, 上下文, 属性) 的最终胜出声明 —— 语义等价的核心断言。 */
function effectiveDeclarationMap(parsed, dead) {
  const groups = new Map()
  for (const rule of parsed.rules) {
    const ctx = rule.context.join(' || ')
    for (const sel of rule.selectors) {
      const key = `${ctx} ## ${sel}`
      let g = groups.get(key)
      if (!g) {
        g = new Map()
        groups.set(key, g)
      }
      for (const d of rule.decls) {
        if (dead.has(d) || !d.prop) continue
        // 同一规则内可能有同属性多条（正常已被 markShadowed 清掉）；仍按后写/important 取
        const prev = g.get(d.prop)
        if (!prev || d.important || !prev.important) {
          g.set(d.prop, { value: d.value, important: d.important })
        }
      }
    }
  }
  const out = {}
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key)
    out[key] = {}
    for (const prop of [...g.keys()].sort()) out[key][prop] = g.get(prop)
  }
  return out
}

/** 全表「存活声明」按文档顺序的签名 + keyframes/at-rule 规范化文本。 */
function survivingSignature(parsed, dead) {
  const rules = []
  for (const rule of parsed.rules) {
    const decls = rule.decls.filter((d) => !dead.has(d)).map((d) => `${d.prop}:${d.value}${d.important ? '!important' : ''}`)
    if (decls.length === 0) continue
    rules.push({
      ctx: rule.context,
      sel: [...new Set(rule.selectors)].sort(),
      decls,
    })
  }
  const atBlocks = parsed.atBlocks
    .map((b) => ({
      label: b.label,
      ctx: b.context,
      decls: b.decls.filter((d) => !dead.has(d)).map((d) => `${d.prop}:${d.value}${d.important ? '!important' : ''}`),
    }))
    .filter((b) => b.decls.length > 0)
  return {
    rules,
    atBlocks,
    keyframes: parsed.keyframes.map((k) => ({ name: k.name, ctx: k.context, raw: k.raw })),
    atStatements: parsed.atStatements.map((a) => ({ text: a.text, ctx: a.context })),
  }
}

function semanticDigest(parsed, dead) {
  return {
    effective: effectiveDeclarationMap(parsed, dead),
    surviving: survivingSignature(parsed, dead),
  }
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']'
  const keys = Object.keys(v).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}'
}

function firstDifference(a, b, pathStr = '$') {
  if (a === b) return null
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return { path: pathStr, a, b }
  }
  if (Array.isArray(a) !== Array.isArray(b)) return { path: pathStr, a, b }
  if (Array.isArray(a)) {
    const n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i++) {
      if (i >= a.length || i >= b.length) return { path: `${pathStr}[${i}]`, a: a[i], b: b[i] }
      const d = firstDifference(a[i], b[i], `${pathStr}[${i}]`)
      if (d) return d
    }
    return null
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
  for (const k of keys) {
    const d = firstDifference(a[k], b[k], `${pathStr}.${k}`)
    if (d) return d
  }
  return null
}

/* ═══════════════════════════════════════════════════════════════════════
   五、命令行
   ═══════════════════════════════════════════════════════════════════════ */

function readBaseline(file) {
  return fs.readFileSync(file, 'utf8').replace(/\s+$/, '')
}

function parseArgs(argv) {
  const args = { mode: 'report', file: null, json: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--check') args.mode = 'check'
    else if (a === '--snapshot') {
      args.mode = 'snapshot'
      args.file = argv[++i]
    } else if (a === '--verify') {
      args.mode = 'verify'
      args.file = argv[++i]
    } else if (a === '--verify-exact') {
      args.mode = 'verify-exact'
      args.file = argv[++i]
    } else if (a === '--json') args.json = true
    else if (a === '--help' || a === '-h') args.help = true
    else throw new Error(`未知参数：${a}`)
  }
  if ((args.mode === 'snapshot' || args.mode === 'verify' || args.mode === 'verify-exact') && !args.file) {
    throw new Error(`${args.mode} 需要文件路径参数`)
  }
  return args
}

function printReport(stats, parsed) {
  const c = stats.customStats
  console.log('══ dsh-agnes-studio 样式层审计 ══')
  console.log(`层（styles.ts 数组条目）      : ${stats.layerCount}`)
  console.log(`样式文件（src/client/styles）  : ${stats.styleFileCount}`)
  console.log(`未被 styles.ts 引用的样式文件  : ${stats.orphanFiles.length ? stats.orphanFiles.join(', ') : '无'}`)
  console.log(
    `重复层号                      : ${
      stats.duplicateLayerNumbers.length
        ? stats.duplicateLayerNumbers.map((d) => `${d.n}（${d.files.join(', ')}）`).join('；')
        : '无'
    }`
  )
  console.log(`规则总数                      : ${stats.totalRules}（其中处于 @media/@supports 等上下文 ${stats.mediaLikeBlocks}）`)
  console.log(`@keyframes 块                 : ${stats.keyframesCount}`)
  console.log(`唯一选择器数                  : ${stats.uniqueSelectors}`)
  console.log(`跨层重复选择器数              : ${stats.crossLayerDuplicateSelectors}`)
  if (stats.crossLayerSelectors.length) {
    const shown = stats.crossLayerSelectors.slice(0, 12)
    console.log(
      `  · 例：${shown.map((s) => `${s.selector}（层 ${s.layers.join('/')}）`).join('；')}${stats.crossLayerSelectors.length > shown.length ? ' …' : ''}`
    )
  }
  console.log(`被覆盖的重复声明（shadowed）  : ${stats.shadowedDeclarations}`)
  console.log(`  · 同选择器列表+同上下文跨规则: ${stats.shadowStats.crossRule}`)
  console.log(`  · 同一规则/at-rule 块内重复  : ${stats.shadowStats.intraRule}`)
  console.log('--ag-* 自定义属性            :')
  console.log(`  · 定义总数                  : ${c.definitions}`)
  console.log(`  · 唯一名称                  : ${c.uniqueNames}`)
  console.log(`  · 被多次定义的名称          : ${c.namesDefinedMultipleTimes}`)
  console.log(`  · 同名重复定义（多于首个）  : ${c.redundantDefinitions}`)
  console.log(`  · 同选择器/上下文被覆盖     : ${c.shadowedDefinitions}`)
  if (c.duplicateNameList.length) {
    const shown = c.duplicateNameList.slice(0, 12)
    console.log(
      `  · 例：${shown.map((x) => `${x.name}（${x.count} 次，层 ${x.layers.join('/')}）`).join('；')}${c.duplicateNameList.length > shown.length ? ' …' : ''}`
    )
  }
  console.log('层明细（顺序即层叠顺序）：')
  for (const l of stats.layers) {
    console.log(`  ${String(l.index).padStart(2, '0')}. ${l.sources.join(' + ')}  [${l.bytes} chars]`)
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法: node scripts/style-audit.mjs [--check] [--snapshot <file>] [--verify <baseline>] [--verify-exact <baseline>] [--json]')
    return 0
  }
  const entry = evaluateStylesEntry()
  const css = entry.layers.map((l) => l.css).join('')
  const parsed = parseStylesheet(css)
  const stats = collectStats(entry, parsed)

  if (args.mode === 'snapshot') {
    const normalized = normalizeCssText(css)
    fs.writeFileSync(args.file, normalized + '\n', 'utf8')
    console.log(`已写入基线快照：${args.file}（${normalized.length} 字节规范化 CSS，${entry.layers.length} 层）`)
    return 0
  }

  if (args.mode === 'verify-exact') {
    const baselineText = readBaseline(args.file)
    const currentText = normalizeCssText(css)
    if (baselineText === currentText) {
      console.log(`✅ 文本等价：规范化拼接 CSS 与基线逐字节相同（${currentText.length} 字节）`)
      return 0
    }
    let diffAt = 0
    while (diffAt < baselineText.length && diffAt < currentText.length && baselineText[diffAt] === currentText[diffAt]) diffAt++
    console.error('❌ 文本不等价：规范化拼接 CSS 与基线不同')
    console.error(`   首个差异 @${diffAt}`)
    console.error(`   基线 : ${JSON.stringify(baselineText.slice(diffAt, diffAt + 160))}`)
    console.error(`   当前 : ${JSON.stringify(currentText.slice(diffAt, diffAt + 160))}`)
    return 1
  }

  if (args.mode === 'verify') {
    const baselineText = readBaseline(args.file)
    const baselineParsed = parseStylesheet(baselineText)
    const baselineMark = markShadowed(baselineParsed)
    const baselineDigest = semanticDigest(baselineParsed, baselineMark.dead)
    const currentDigest = semanticDigest(parsed, stats._dead)
    const baselineExact = baselineText === normalizeCssText(css)

    if (baselineExact) {
      console.log(`✅ 规范化拼接文本与基线逐字节相同（${baselineText.length} 字节）`)
    } else {
      console.log('ℹ️  规范化文本与基线不同（预期：已删除永不生效的 shadowed 声明）；转为语义等价校验。')
    }
    const diff = firstDifference(baselineDigest, currentDigest)
    if (diff) {
      console.error(`❌ 语义不等价：首个差异 ${diff.path}`)
      console.error(`   基线 : ${JSON.stringify(diff.a)?.slice(0, 300)}`)
      console.error(`   当前 : ${JSON.stringify(diff.b)?.slice(0, 300)}`)
      return 1
    }
    const baselineEffectiveKeys = Object.keys(baselineDigest.effective).length
    console.log(
      `✅ 语义等价：${baselineEffectiveKeys} 个 (选择器, 上下文) 的最终有效声明集合与基线完全一致；` +
        `存活声明顺序签名一致；@keyframes/@font-face 等非普通规则块一致。`
    )
    console.log(
      `   基线 shadowed 声明 ${baselineMark.dead.size} 条；当前剩余 shadowed 声明 ${stats._dead.size} 条（均为 0 才可通过 --check 门禁）。`
    )
    return 0
  }

  if (args.mode === 'report') {
    if (args.json) {
      const { _dead, _parsed, ...plain } = stats
      console.log(JSON.stringify(plain, null, 2))
    } else {
      printReport(stats, parsed)
    }
    return 0
  }

  if (args.mode === 'check') {
    const problems = []
    if (stats.duplicateLayerNumbers.length) {
      problems.push(`重复层号：${stats.duplicateLayerNumbers.map((d) => d.n).join(', ')}`)
    }
    if (stats.orphanFiles.length) problems.push(`存在未被 styles.ts 引用的样式文件：${stats.orphanFiles.join(', ')}`)
    if (stats.layerCount > GATE.maxLayers) problems.push(`层数 ${stats.layerCount} 超过上限 ${GATE.maxLayers}`)
    if (stats.shadowedDeclarations > 0) problems.push(`仍有 ${stats.shadowedDeclarations} 条被覆盖的重复声明（shadowed）`)
    if (stats.customStats.shadowedDefinitions > 0) {
      problems.push(`仍有 ${stats.customStats.shadowedDefinitions} 条被覆盖的 --ag-* 令牌定义`)
    }
    if (stats.crossLayerDuplicateSelectors > GATE.maxCrossLayerDuplicateSelectors) {
      problems.push(
        `跨层重复选择器 ${stats.crossLayerDuplicateSelectors} 超过预算 ${GATE.maxCrossLayerDuplicateSelectors}`
      )
    }
    if (args.json) {
      const { _dead, _parsed, ...plain } = stats
      console.log(JSON.stringify({ ok: problems.length === 0, problems, stats: plain }, null, 2))
    } else {
      console.log(
        `[style-audit --check] 层 ${stats.layerCount}，文件 ${stats.styleFileCount}，唯一选择器 ${stats.uniqueSelectors}，` +
          `跨层重复选择器 ${stats.crossLayerDuplicateSelectors}，shadowed ${stats.shadowedDeclarations}，` +
          `--ag-* 定义 ${stats.customStats.definitions}（唯一 ${stats.customStats.uniqueNames}）`
      )
      if (problems.length === 0) {
        console.log('✅ 门禁通过')
      } else {
        for (const p of problems) console.error(`❌ ${p}`)
      }
    }
    return problems.length === 0 ? 0 : 1
  }
  return 0
}

// 供一次性 codemod / 其它脚本复用（直接运行时不会触发 main）
export { evaluateStylesEntry, parseStylesheet, markShadowed, normalizeCssText, layerOffsets, layerIndexAt, maskCssComments }

// 只在直接运行时执行（允许被其它脚本 import 复用）
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isDirectRun) {
  try {
    process.exitCode = main()
  } catch (err) {
    console.error('❌ style-audit 失败：' + (err && err.stack ? err.stack : err))
    process.exitCode = 1
  }
}
