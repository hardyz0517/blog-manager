import type { Nodes, Root } from 'mdast'
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import remarkDirective from 'remark-directive'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parse as parseYaml } from 'yaml'

type Range = { start: number; end: number }
type FormulaKind = 'inline' | 'block'
type DelimiterStyle = 'single' | 'double'
type Candidate = Range & { kind: FormulaKind; delimiterLength: 2 | 3 }
type RenderedMath = Range & { kind: FormulaKind }
type Problem = Range & { message: string }
export type FormulaChange = { line: number; kind: FormulaKind; delimiterStyle: DelimiterStyle; before: string; after: string }
export type FormulaIssue = { line: number; delimiter: string; message: string }
type Edit = Range & { replacement: string; doubleEscaped?: boolean }
type Draft = Candidate & { replacement: string; mathStart: number; mathEnd: number; tail?: number }

const markdown = unified().use(remarkParse).use(remarkDirective).use(remarkGfm).use(remarkMath).freeze()
const mdx = markdown().use(remarkMdx).freeze()
const separator = '&#8203;'

function offsets(node: Nodes): Range {
  return { start: node.position!.start.offset!, end: node.position!.end.offset! }
}

function mathKind(node: Nodes): FormulaKind | undefined {
  if (node.type === 'inlineMath') return 'inline'
  if (node.type === 'math') return 'block'
}

function syntax(tree: Root, scanMdx: boolean) {
  const protectedRanges: Range[] = []
  const code: Range[] = []
  const html: Range[] = []
  const math: RenderedMath[] = []
  function visit(node: Nodes) {
    const kind = mathKind(node)
    if (kind) math.push({ ...offsets(node), kind })
    if (node.type === 'html') html.push(offsets(node))
    if (node.type === 'code' || node.type === 'inlineCode') code.push(offsets(node))
    if (kind || ['code', 'inlineCode', 'definition', 'image', 'imageReference', 'link', 'linkReference',
      'mdxjsEsm', 'mdxFlowExpression', 'mdxTextExpression', 'mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type)) {
      protectedRanges.push(offsets(node))
    } else if ('children' in node) {
      if (!scanMdx && node.type === 'paragraph' && node.children.some(child => child.type === 'html' && !child.value.startsWith('<!--'))) {
        protectedRanges.push(offsets(node))
      }
      node.children.forEach(visit)
    }
  }
  visit(tree)
  return { protectedRanges, code, html, math }
}

function commentsIn(source: string, html: Range[]) {
  const comments: Range[] = []
  for (const { start, end } of html) {
    const fragment = source.slice(start, end)
    if (!fragment.includes('<!--')) continue
    function visit(node: DefaultTreeAdapterTypes.ChildNode) {
      if (node.nodeName === '#comment' && node.sourceCodeLocation) {
        const { startOffset, endOffset } = node.sourceCodeLocation
        comments.push({ start: start + startOffset, end: start + endOffset })
      }
      if ('childNodes' in node) node.childNodes.forEach(visit)
    }
    parseFragment(fragment, { sourceCodeLocationInfo: true }).childNodes.forEach(visit)
  }
  return comments
}

function rewrite(text: string, edits: Edit[]) {
  let cursor = 0
  const chunks: string[] = []
  for (const { start, end, replacement } of edits) {
    chunks.push(text.slice(cursor, start), replacement)
    cursor = end
  }
  return chunks.join('') + text.slice(cursor)
}

function firstEndingAfter(ranges: Range[], point: number) {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (ranges[middle].end <= point) low = middle + 1
    else high = middle
  }
  return low
}

function delimiters(text: string, ranges: Range[], includeDoubleEscaped: boolean) {
  const protectedRanges = ranges.sort((a, b) => a.start - b.start)
  const candidates: Candidate[] = []
  const problems: Problem[] = []
  let cursor = 0
  for (const range of protectedRanges) {
    if (cursor < range.start) scan(cursor, range.start)
    cursor = Math.max(cursor, range.end)
  }
  scan(cursor, text.length)
  return { candidates, problems }

  function scan(start: number, end: number) {
    const rowSpacing = /[ \t]*(?:[+-]?[ \t]*(?:\d+(?:\.\d*)?|\.\d+)[ \t]*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|ex|em|mu)|\\[a-zA-Z]+)[ \t]*\]/y
    let active: { at: number; kind: FormulaKind; delimiterLength: Candidate['delimiterLength']; closers: string[]; issue?: string } | undefined
    for (const match of text.slice(start, end).matchAll(/\\[()[\]]|\r\n?|\n/g)) {
      let index = start + match.index
      const token = match[0]
      if (token[0] !== '\\') {
        if (active?.kind === 'inline') {
          problems.push({ start: active.at, end: index, message: '行内公式在本行缺少结束定界符' })
          active = undefined
        }
        continue
      }
      let slash = index
      while (slash > 0 && text[slash - 1] === '\\') slash--
      const slashCount = index - slash + 1
      const doubled = includeDoubleEscaped && slashCount === 2 && slash >= start
      const marker = token[1]
      if (slashCount % 2 === 0 && !doubled) continue
      if (doubled && active?.delimiterLength === 2) continue
      const tokenEnd = index + token.length
      // Inside math, a row break followed by a TeX length, such as \\[2pt], belongs to the payload.
      if (doubled && active && marker === '[') {
        rowSpacing.lastIndex = tokenEnd
        if (rowSpacing.test(text) && rowSpacing.lastIndex <= end) continue
      }
      if (doubled) index--
      const delimiterLength = doubled ? 3 : 2
      if (marker === '(' || marker === '[') {
        const closer = marker === '(' ? ')' : ']'
        if (active) {
          active.closers.push(closer)
          active.issue = '公式定界符嵌套，无法确定边界'
        } else {
          active = { at: index, kind: marker === '(' ? 'inline' : 'block', delimiterLength, closers: [closer] }
        }
      } else if (!active) {
        problems.push({ start: index, end: tokenEnd, message: '结束定界符缺少对应的开始定界符' })
      } else {
        if (active.closers.pop() !== marker || active.delimiterLength !== delimiterLength) active.issue = '开始和结束定界符不匹配'
        if (active.closers.length) continue
        if (active.issue) problems.push({ start: active.at, end: tokenEnd, message: active.issue })
        else candidates.push({ start: active.at, end: tokenEnd, kind: active.kind, delimiterLength })
        active = undefined
      }
    }
    if (active) problems.push({ start: active.at, end, message: active.issue ?? '缺少结束定界符，或公式跨越受保护区域' })
  }
}

function inspect(source: string, useMdx: boolean, includeDoubleEscaped: boolean) {
  const plain = markdown.parse(source)
  const base = syntax(plain, useMdx)
  if (!useMdx) return { tree: plain, masked: source, ...base, protectedRanges: [...base.protectedRanges, ...base.html] }

  const comments = commentsIn(source, base.html)
  const commented = rewrite(source, comments.map(range => ({ ...range,
    replacement: range.end - range.start >= 6
      ? '{/*' + source.slice(range.start + 3, range.end - 3).replace(/[^\r\n]/g, ' ') + '*/}'
      : ' '.repeat(range.end - range.start),
  })))
  // Hide LaTeX braces and comparison signs from the MDX grammar without changing any offsets.
  // MDX expressions, JSX and ESM that enclose a candidate are still protected by the AST.
  const { candidates, problems } = delimiters(source, [...base.protectedRanges, ...comments], includeDoubleEscaped)
  let masked = rewrite(commented, candidates.map(range => ({ ...range,
    replacement: commented.slice(range.start, range.end).replace(/[<{}]/g, 'x'),
  })))
  let tree: Root
  try {
    tree = mdx.parse(masked)
  } catch (reason) {
    if (!problems.length) throw reason
    // An unmatched LaTeX brace can also prevent parsing. Recover offsets for reporting without writing the fragment.
    masked = rewrite(masked, problems.map(range => ({ ...range,
      replacement: masked.slice(range.start, range.end).replace(/[{}]/g, 'x'),
    })))
    tree = mdx.parse(masked)
  }
  const parsed = syntax(tree, true)
  return { tree, masked, ...parsed, protectedRanges: [...parsed.protectedRanges, ...base.code, ...comments] }
}

function formulaBody(source: string, { start, end, delimiterLength }: Candidate) {
  return source.slice(start + delimiterLength, end - delimiterLength)
}

function draftChanges(source: string, lines: Range[], candidates: Candidate[]) {
  const newline = lines.length ? source.slice(lines[0].start, lines[0].end) : '\n'
  const drafts: Draft[] = []
  for (const [index, formula] of candidates.entries()) {
    const { start, end, kind } = formula
    const body = formulaBody(source, formula)
    const previous = drafts.at(-1)
    const adjacent = previous?.end === start
    let prefix = ''
    let suffix = ''
    let math: string
    let tail: number | undefined
    if (kind === 'inline') {
      if (source[start - 1] === '$' || adjacent && previous.kind === 'inline') prefix = separator
      if (source[end] === '$') suffix = separator
      math = '$' + body + '$'
    } else {
      const openLine = lines[firstEndingAfter(lines, start) - 1]?.end ?? 0
      const preceding = source.slice(openLine, start)
      if (previous?.tail === start) {
        if (!adjacent) prefix = newline
      } else if (preceding) {
        prefix = preceding.trim() ? newline.repeat(2) : newline
      }
      const following = source.slice(end, lines[firstEndingAfter(lines, end)]?.start ?? source.length).search(/\S/)
      if (following >= 0) {
        tail = end + following
        const next = candidates[index + 1]
        suffix = following > 0 && next?.kind === 'block' && next.start === tail ? newline : newline.repeat(2)
      }
      const open = /^[\r\n]/.test(body) ? '$$' : '$$' + newline
      const close = /[\r\n]$/.test(body) ? '$$' : newline + '$$'
      math = open + body + close
    }
    drafts.push({ ...formula, replacement: prefix + math + suffix, mathStart: prefix.length,
      mathEnd: prefix.length + math.length, tail })
  }
  return drafts
}

function checkDrafts(drafts: Draft[], masked: string, existing: RenderedMath[], useMdx: boolean) {
  if (!drafts.length) return drafts
  try {
    const updated = rewrite(masked, drafts)
    const tree = (useMdx ? mdx : markdown).parse(updated)
    const rendered = new Map(syntax(tree, useMdx).math.map(formula => [formula.start, formula]))
    const blocks = tree.children.map(node => ({ ...offsets(node), type: node.type }))
    const matches = (start: number, end: number, kind: FormulaKind) => {
      const found = rendered.get(start)
      return found?.kind === kind && (found.end === end || kind === 'block' && found.end >= end &&
        /^[ \t]*$/.test(updated.slice(end, found.end)))
    }
    let shift = 0
    let index = 0
    for (const formula of existing) {
      while (index < drafts.length && drafts[index].end <= formula.start) {
        const edit = drafts[index++]
        shift += edit.replacement.length - (edit.end - edit.start)
      }
      if (!matches(formula.start + shift, formula.end + shift, formula.kind)) return []
    }
    shift = 0
    return drafts.filter((formula, index) => {
      const start = formula.start + shift
      shift += formula.replacement.length - (formula.end - formula.start)
      if (!matches(start + formula.mathStart, start + formula.mathEnd, formula.kind)) return false
      if (formula.tail === undefined || formula.tail === drafts[index + 1]?.start) return true
      const tail = formula.tail + shift
      const block = blocks[firstEndingAfter(blocks, tail)]
      // Text moved to a new line must still be prose. For example, a leading '#' must not become a heading.
      return block?.type === 'paragraph'
    })
  } catch {
    return []
  }
}

function parseAsMdx(frontMatter: string, path: string) {
  const yaml = frontMatter.replace(/^\uFEFF/, '').split(/\r\n?|\n/).slice(1)
  if (yaml.at(-1) === '') yaml.pop()
  yaml.pop()
  try {
    const format = parseYaml(yaml.join('\n'))?.mdx?.format
    return format === 'detect' ? path.toLowerCase().endsWith('.mdx') : format !== 'md'
  } catch {
    return true
  }
}

function canScanDoubleEscaped(source: string, useMdx: boolean) {
  try {
    const alternative = inspect(source, useMdx, true)
    return delimiters(source, alternative.protectedRanges, true).candidates.some(formula => formula.delimiterLength === 3)
  } catch {
    return false
  }
}

export function scanArticleFormulas(text: string, bodyStart: number, path: string, includeDoubleEscaped = true) {
  const frontMatter = text.slice(0, bodyStart)
  const source = text.slice(bodyStart)
  const useMdx = parseAsMdx(frontMatter, path)
  const lines = [...source.matchAll(/\r\n?|\n/g)].map(match => ({ start: match.index, end: match.index + match[0].length }))
  const precedingLines = [...frontMatter.matchAll(/\r\n?|\n/g)].length
  const line = (point: number) => precedingLines + firstEndingAfter(lines, point) + 1

  let original: ReturnType<typeof inspect>
  try {
    original = inspect(source, useMdx, includeDoubleEscaped)
  } catch (reason) {
    const location = typeof reason === 'object' && reason && 'line' in reason ? `（第 ${Number(reason.line) + precedingLines} 行）` : ''
    if (!includeDoubleEscaped && canScanDoubleEscaped(source, useMdx)) {
      throw new Error(`文章包含双反斜杠定界符${location}。如果这些内容是公式，请勾选「识别双反斜杠定界符」后重新扫描。`, { cause: reason })
    }
    throw new Error(`无法安全解析文章${location}，请检查 Markdown / MDX 结构后重新扫描`, { cause: reason })
  }
  const { candidates, problems } = delimiters(source, original.protectedRanges, includeDoubleEscaped)
  const containers = original.tree.children.filter(node => node.type !== 'paragraph').map(offsets)
  const formatting = original.tree.children.flatMap(node => node.type === 'paragraph'
    ? node.children.filter(child => ['emphasis', 'strong', 'delete', 'textDirective'].includes(child.type)).map(offsets) : [])
  const eligible = candidates.filter(formula => {
    const body = formulaBody(source, formula)
    const container = containers[firstEndingAfter(containers, formula.start)]
    const startStyle = formatting[firstEndingAfter(formatting, formula.start)]
    const endStyle = formatting[firstEndingAfter(formatting, formula.end - 1)]
    const blockContext = container && container.start < formula.end || startStyle && startStyle.start <= formula.start ||
      endStyle && endStyle.start < formula.end && endStyle.end > formula.end
    if (!body.trim() || formula.kind === 'block' && blockContext) {
      problems.push({ ...formula, message: !body.trim() ? '公式内容为空' : '在当前 Markdown 结构中无法安全插入独立公式块' })
      return false
    }
    return true
  })

  let drafts = draftChanges(source, lines, eligible)
  const accepted = checkDrafts(drafts, original.masked, original.math, useMdx)
  if (accepted.length !== drafts.length) {
    drafts = draftChanges(source, lines, accepted)
    if (checkDrafts(drafts, original.masked, original.math, useMdx).length !== drafts.length) drafts = []
  }
  const retained = new Set(drafts.map(draft => draft.start))
  for (const formula of eligible) {
    if (!retained.has(formula.start)) problems.push({ ...formula, message: '转换后无法保持公式类型或周围的 Markdown 结构' })
  }

  const counts: Record<DelimiterStyle, Record<FormulaKind, number>> = {
    single: { inline: 0, block: 0 }, double: { inline: 0, block: 0 },
  }
  const changes: FormulaChange[] = drafts.map(draft => {
    const delimiterStyle = draft.delimiterLength === 3 ? 'double' : 'single'
    counts[delimiterStyle][draft.kind]++
    return { line: line(draft.start), kind: draft.kind, delimiterStyle,
      before: source.slice(draft.start, draft.end), after: draft.replacement }
  })
  const issues: FormulaIssue[] = problems.sort((a, b) => a.start - b.start).map(problem => ({ line: line(problem.start),
    delimiter: /^\\+[()[\]]/.exec(source.slice(problem.start, problem.start + 3))?.[0] ?? source.slice(problem.start, problem.start + 2),
    message: problem.message,
  }))
  const encoder = new TextEncoder()
  let from = 0
  let byteOffset = encoder.encode(frontMatter).length
  const edits: Edit[] = drafts.map(({ start, end, replacement, delimiterLength }) => {
    byteOffset += encoder.encode(source.slice(from, start)).length
    const byteStart = byteOffset
    byteOffset += encoder.encode(source.slice(start, end)).length
    from = end
    return { start: byteStart, end: byteOffset, replacement, doubleEscaped: delimiterLength === 3 }
  })
  return { changes, counts, issues, edits }
}
