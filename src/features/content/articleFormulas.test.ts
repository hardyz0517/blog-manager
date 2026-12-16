import type { Nodes } from 'mdast'
import remarkMath from 'remark-math'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { scanArticleFormulas } from './articleFormulas'

const processor = unified().use(remarkParse).use(remarkMath).use(remarkMdx).freeze()

function scan(source: string, frontMatter = '', path = 'docs/公式.mdx', includeDoubleEscaped = true) {
  const text = frontMatter + source
  const result = scanArticleFormulas(text, frontMatter.length, path, includeDoubleEscaped)
  const original = Buffer.from(text)
  const chunks: Buffer[] = []
  let cursor = 0
  for (const { start, end, replacement } of result.edits) {
    chunks.push(original.subarray(cursor, start), Buffer.from(replacement))
    cursor = end
  }
  chunks.push(original.subarray(cursor))
  return { ...result, updated: Buffer.concat(chunks).toString('utf8') }
}

function math(source: string) {
  const found: [string, string][] = []
  function visit(node: Nodes) {
    if (node.type === 'math' || node.type === 'inlineMath') found.push([node.type, node.value])
    if ('children' in node) node.children.forEach(visit)
  }
  visit(processor.parse(source))
  return found
}

describe('article formula formatting', () => {
  it('keeps complex LaTeX, Chinese text, emoji and UTF-8 positions', () => {
    const before = String.raw`中文🧪\(a_1^2+b^2=c^2\)，再看\(\frac{1}{\sqrt{2}}+\sum_{i=1}^{n}a_i\)。`
    const result = scan(before)
    expect(result.updated).toBe(String.raw`中文🧪$a_1^2+b^2=c^2$，再看$\frac{1}{\sqrt{2}}+\sum_{i=1}^{n}a_i$。`)
    expect(result.changes.map(change => change.kind)).toEqual(['inline', 'inline'])
    expect(result.issues).toEqual([])
    expect(math(result.updated)).toEqual([
      ['inlineMath', 'a_1^2+b^2=c^2'], ['inlineMath', String.raw`\frac{1}{\sqrt{2}}+\sum_{i=1}^{n}a_i`],
    ])
  })

  it('keeps adjacent inline formulas separate from one another and existing math', () => {
    const result = scan(String.raw`$u$\(a\)\(b\)$v$`)
    expect(result.updated).toBe('$u$&#8203;$a$&#8203;$b$&#8203;$v$')
    expect(math(result.updated)).toEqual(['u', 'a', 'b', 'v'].map(value => ['inlineMath', value]))
  })

  it('writes single-line display math as its own block even next to prose and other formulas', () => {
    const result = scan(String.raw`前文\[2n^2\]\[a<b\]后文`)
    expect(result.updated).toBe('前文\n\n$$\n2n^2\n$$\n\n$$\na<b\n$$\n\n后文')
    expect(math(result.updated)).toEqual([['math', '2n^2'], ['math', 'a<b']])
  })

  it('handles consecutive display blocks on their own lines', () => {
    const result = scan(['\\[x\\]', '\\[y\\]', '\\[', '', '  z', '', '\\]'].join('\n'))
    expect(result.updated).toBe('$$\nx\n$$\n$$\ny\n$$\n$$\n\n  z\n\n$$')
    expect(math(result.updated)).toEqual([['math', 'x'], ['math', 'y'], ['math', '\n  z\n']])
    expect(scan(String.raw`\[x\] \[y\]`).updated).toBe('$$\nx\n$$\n \n$$\ny\n$$')
  })

  it('does not split existing formatting or reinterpret surrounding prose as headings or lists', () => {
    const skip = [String.raw`仍是普通文本\[x\] # 标题`, String.raw`仍是普通文本\[y\] - 列表`,
      String.raw`**\[z\]**`, String.raw`> \[quote\]`, String.raw`- \[item\]`, ''].join('\n\n')
    const result = scan(skip + String.raw`**\(real\)**`)
    expect(result.updated).toBe(skip + '**$real$**')
    expect(result.issues).toHaveLength(5)
  })

  it('keeps GFM table rows and Docusaurus admonition boundaries', () => {
    const table = ['| 行内 | 块级 |', '| --- | --- |', String.raw`| \(x\) | \[y\] |`, '',
      ':::note', String.raw`\[z\]`, ':::'].join('\n')
    const result = scan(table)
    expect(result.updated).toBe(table.replace(String.raw`\(x\)`, '$x$'))
    expect(result.issues).toHaveLength(2)
  })

  it('keeps multiline display contents, CRLF, BOM and front matter byte-for-byte', () => {
    const frontMatter = '\uFEFF---\r\ntitle: 笔记\r\nformula: \'\\(protected\\)\'\r\n---\r\n'
    const body = '\r\n\\begin{aligned}\r\na &= \\frac{1}{2}  \\\\\r\n  b &= 3\r\n\\end{aligned}\r\n'
    const result = scan(`上段\r\n\\[${body}\\]\r\n下段`, frontMatter, 'docs/公式.md')
    expect(result.updated).toBe(`${frontMatter}上段\r\n$$${body}$$\r\n下段`)
    expect(result.changes[0]).toMatchObject({ line: 6, kind: 'block', before: `\\[${body}\\]`, after: `$$${body}$$` })
    expect(math(result.updated.slice(frontMatter.length))).toEqual([['math', body.slice(2, -2)]])
  })

  it('protects backtick and tilde fences, inline code, HTML comments and existing math', () => {
    const protectedText = [
      '````latex', String.raw`\[triple\]`, '```', '````', '',
      '~~~latex', String.raw`\[tilde\]`, '~~~', '',
      '`` ' + String.raw`\(a\)` + ' ` ``', '',
      '    ' + String.raw`\[indented\]`, '',
      String.raw`<!-- \(comment\) -->`, '',
      String.raw`$\text{\(existing\)}$`, '',
      '$$', String.raw`\[existing\]`, '$$', '',
    ].join('\n')
    for (const frontMatter of ['', '---\nmdx:\n  format: md\n---\n']) {
      const result = scan(protectedText + '\n' + String.raw`\(real\)`, frontMatter, 'blog/公式.md')
      expect(result.updated).toBe(frontMatter + protectedText + '\n$real$')
      expect(result.issues).toEqual([])
    }
  })

  it('protects MDX JSX samples, expressions, comments, imports and exports', () => {
    const example = [
      'import CodeBlock from "@theme/CodeBlock";',
      'export const demo = String.raw`' + String.raw`\(module\)` + '`;', '',
      '<CodeBlock language="latex">{String.raw`' + String.raw`\[jsx\]` + '`}</CodeBlock>', '',
      String.raw`<code>\(jsx child\)</code>`, '',
      '{/* ' + String.raw`\(MDX comment\)` + ' */}', '',
      '{String.raw`' + String.raw`\(expression\)` + '`}', '',
    ].join('\n')
    const result = scan(example + '\n' + String.raw`\(real\)`)
    expect(result.updated).toBe(example + '\n$real$')
    expect(result.issues).toEqual([])
  })

  it('keeps escaped sequences and matches delimiters after an even number of literal slashes', () => {
    const result = scan(String.raw`\\(literal\\) \\\(real\) \(a\\\)`, '', 'docs/公式.mdx', false)
    expect(result.updated).toBe(String.raw`\\(literal\\) \\$real$ $a\\$`)
    expect(result.issues).toEqual([])
  })

  it('explains a scan failure when doubled delimiters are disabled, and converts both types by default', () => {
    const front = '---\r\ntitle: 化学\r\n---\r\n'
    const source = String.raw`钠 \\(Na\\)` + '\r\n\r\n' + String.raw`\\[ \mathrm{Na^+}: [Ne] \\]`
    const path = 'docs/chemistry.md'
    expect(() => scan(source, front, path, false)).toThrow(/第 6 行.*识别双反斜杠定界符/)
    const result = scan(source, front, path)
    expect(result.updated).toBe(front + '钠 $Na$\r\n\r\n$$\r\n' + String.raw` \mathrm{Na^+}: [Ne] ` + '\r\n$$')
    expect(result.issues).toEqual([])
    expect(result.edits.map(edit => edit.doubleEscaped)).toEqual([true, true])
    expect(math(result.updated.slice(front.length))).toEqual([
      ['inlineMath', 'Na'], ['math', String.raw` \mathrm{Na^+}: [Ne] `],
    ])
  })

  it('counts both delimiter styles and shows the exact original and replacement', () => {
    const source = [String.raw`\(a\)`, String.raw`\\(b\\)`, '', String.raw`\[c\]`, '', String.raw`\\[d\\]`].join('\n')
    const result = scan(source)
    expect(result.counts).toEqual({ single: { inline: 1, block: 1 }, double: { inline: 1, block: 1 } })
    expect(result.changes).toEqual([
      { line: 1, kind: 'inline', delimiterStyle: 'single', before: String.raw`\(a\)`, after: '$a$' },
      { line: 2, kind: 'inline', delimiterStyle: 'double', before: String.raw`\\(b\\)`, after: '$b$' },
      { line: 4, kind: 'block', delimiterStyle: 'single', before: String.raw`\[c\]`, after: '$$\nc\n$$' },
      { line: 6, kind: 'block', delimiterStyle: 'double', before: String.raw`\\[d\\]`, after: '$$\nd\n$$' },
    ])
  })

  it('keeps plain, starred and spaced LaTeX row breaks byte-for-byte inside both display formats', () => {
    const body = [String.raw`\begin{aligned}`, String.raw`a &= b \\`, String.raw`c &= d \\[2pt]`,
      String.raw`e &= f \\[\jot]`, String.raw`g &= h \\*[-.5em]`, String.raw`i &= j`, String.raw`\end{aligned}`].join('\r\n')
    const single = String.raw`\[` + '\r\n' + body + '\r\n' + String.raw`\]`
    const double = String.raw`\\[` + '\r\n' + body + '\r\n' + String.raw`\\]`
    const result = scan(single + '\r\n\r\n' + double)
    const expected = '$$\r\n' + body + '\r\n$$'
    expect(result.updated).toBe(expected + '\r\n\r\n' + expected)
    expect(result.issues).toEqual([])
    expect(math(result.updated)).toEqual([['math', body], ['math', body]])
  })

  it('preserves double-escaped examples in protected regions', () => {
    const sample = String.raw`\\[ \mathrm{Na^+} \\]`
    const literal = String.raw`\\(literal\\)`
    const protectedText = ['```latex', sample, '```', '', '`' + sample + '`', '',
      '<!-- ' + sample + ' -->', '', '<code>' + literal + '</code>', '', '$' + sample + '$', '',
      '$$', sample, String.raw`a \\[2pt] b`, literal, '$$', '', ''].join('\n')
    const result = scan(protectedText + sample)
    expect(result.updated).toBe(protectedText + '$$\n' + String.raw` \mathrm{Na^+} ` + '\n$$')
    expect(result.issues).toEqual([])
  })

  it('does not convert mixed or nested doubled pairs', () => {
    const source = [String.raw`\\[x\]`, String.raw`\\(outer \\(inner\\)\\)`, String.raw`\\(missing`, '',
      String.raw`\(keep\\)going\)`, String.raw`\(valid\)`, '', String.raw`\\[x \\\\]`].join('\n')
    const result = scan(source)
    expect(result.changes.map(change => change.after)).toEqual([String.raw`$keep\\)going$`, '$valid$'])
    expect(result.issues.map(issue => [issue.line, issue.delimiter])).toEqual([
      [1, String.raw`\\[`], [2, String.raw`\\(`], [3, String.raw`\\(`], [8, String.raw`\\[`],
    ])
  })

  it('reports incomplete, mismatched and nested delimiters while keeping later valid formulas', () => {
    const noEdits = [String.raw`\(missing`, String.raw`\[wrong\)`, String.raw`\(outer \(inner\)\)`, String.raw`\]`, ''].join('\n')
    const result = scan(noEdits + String.raw`\(real\)`)
    expect(result.updated).toBe(noEdits + '$real$')
    expect(result.issues.map(issue => [issue.line, issue.delimiter])).toEqual([[1, '\\('], [2, '\\['], [3, '\\('], [4, '\\]']])
  })

  it('reports an incomplete LaTeX brace even when it would fail the MDX expression parser', () => {
    const broken = String.raw`\(\frac{a}{b` + '\n\n'
    const result = scan(broken + String.raw`\(valid\)`)
    expect(result.updated).toBe(broken + '$valid$')
    expect(result.issues).toMatchObject([{ line: 1, delimiter: '\\(' }])
  })

  it('skips inline formulas that cannot be represented by a single dollar delimiter', () => {
    const source = String.raw`尝试 \(x\$y\)`
    const result = scan(source)
    expect(result.updated).toBe(source)
    expect(result.issues).toHaveLength(1)
  })

  it('preserves ordinary links and existing math when nothing can be converted', () => {
    const source = String.raw`[link](./doc.md "\(title\)") and $existing$`
    expect(scan(source)).toMatchObject({ updated: source, changes: [], edits: [], issues: [] })
  })
})
