import type { Definition, Image, Nodes } from 'mdast'
import type { Expression, ImportDeclaration, Node as JsNode, Program } from 'estree'
import type { Extension } from 'mdast-util-from-markdown'
import type { DefaultTreeAdapterTypes, parseFragment } from 'parse5'
import remarkFrontmatter from 'remark-frontmatter'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

type Range = { start: number; end: number }
type OffsetNode = { position?: { start: { offset?: number }; end: { offset?: number } } }
type Style = 'markdown' | 'reference' | 'markup' | 'module'
export type ImageReference = {
  at: number
  source: string
  edit?: Range & { style: Style }
  issue?: string
}
type Destination = (Image | Definition) & { destination?: Range }
type Binding = { source: string; range: Range; used: boolean }

function offsets(node: OffsetNode): Range | undefined {
  const start = node.position?.start.offset
  const end = node.position?.end.offset
  if (start !== undefined && end !== undefined) return { start, end }
}

// Capture the parser's destination tokens, leaving its URL decoding and AST intact.
const destinations: Extension = {
  exit: {
    resourceDestinationRaw(token) {
      const image = this.stack.at(-1)
      if (image?.type === 'image')
        Object.assign(image, { destination: { start: token.start.offset, end: token.end.offset } })
    },
    resourceDestinationLiteral(token) {
      const image = this.stack.at(-1)
      if (image?.type === 'image')
        Object.assign(image, { destination: { start: token.start.offset + 1, end: token.end.offset - 1 } })
    },
    definitionDestinationRaw(token) {
      const definition = this.stack.at(-1)
      if (definition?.type === 'definition')
        Object.assign(definition, { destination: { start: token.start.offset, end: token.end.offset } })
    },
    definitionDestinationLiteral(token) {
      const definition = this.stack.at(-1)
      if (definition?.type === 'definition')
        Object.assign(definition, { destination: { start: token.start.offset + 1, end: token.end.offset - 1 } })
    },
  },
}

function locateDestinations(this: ReturnType<typeof unified>) {
  const data = this.data()
  data.fromMarkdownExtensions = [...data.fromMarkdownExtensions ?? [], destinations]
}

const markdown = unified().use(remarkParse).use(remarkFrontmatter).use(locateDestinations).freeze()
const mdx = markdown().use(remarkMdx).freeze()
const imageModule = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg|avif)(?:[?#].*)?$/i

function walk(node: Nodes, visit: (node: Nodes) => void) {
  visit(node)
  if ('children' in node) for (const child of node.children) walk(child, visit)
}

function stringRange(node: JsNode): Range | undefined {
  if (node.range) return { start: node.range[0] + 1, end: node.range[1] - 1 }
}

function expression(program: Program | null | undefined): Expression | undefined {
  const statement = program?.body[0]
  if (statement?.type === 'ExpressionStatement') return statement.expression
}

function markupRange(text: string, range: Range): Range | undefined {
  const attribute = text.slice(range.start, range.end)
  const prefix = /^\s*src\s*=\s*/i.exec(attribute)
  if (!prefix) return
  const start = range.start + prefix[0].length
  const quoted = text[start] === '"' || text[start] === "'"
  return { start: start + Number(quoted), end: range.end - Number(quoted) }
}

function htmlImages(parse: typeof parseFragment, text: string, range: Range, emit: (reference: ImageReference) => void) {
  const fragment = parse(text.slice(range.start, range.end), { sourceCodeLocationInfo: true })
  function visit(node: DefaultTreeAdapterTypes.ChildNode) {
    if ('tagName' in node) {
      const location = node.sourceCodeLocation
      if (location && node.tagName === 'img') {
        const src = node.attrs.find(attribute => attribute.name === 'src')
        const attr = location.attrs?.src
        if (src && attr) {
          const edit = markupRange(text, { start: range.start + attr.startOffset, end: range.start + attr.endOffset })
          emit({ at: range.start + location.startOffset, source: src.value, edit: edit && { ...edit, style: 'markup' } })
        }
      }
      const srcset = location?.attrs?.srcset
      if (srcset && (node.tagName === 'img' || node.tagName === 'source')) {
        emit({ at: range.start + srcset.startOffset, source: text.slice(range.start + srcset.startOffset, range.start + srcset.endOffset),
          issue: '无法自动解析 srcset 候选图片' })
      }
      if (node.tagName !== 'template') for (const child of node.childNodes) visit(child)
    }
  }
  for (const child of fragment.childNodes) visit(child)
}

export async function collectImageReferences(raw: string, isMdx: boolean): Promise<ImageReference[]> {
  const bom = Number(raw.startsWith('\uFEFF'))
  const text = raw.slice(bom)
  const tree = (isMdx ? mdx : markdown).parse(text)
  const definitions = new Map<string, Destination>()
  const linkDefinitions = new Set<string>()
  const bindings = new Map<string, Binding>()
  const imports = new Set<Binding>()
  const html: Range[] = []
  const references: ImageReference[] = []
  const emit = (reference: ImageReference) => references.push(reference)

  walk(tree, node => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
    if (node.type === 'linkReference') linkDefinitions.add(node.identifier)
    if (node.type !== 'mdxjsEsm') return
    for (const statement of node.data?.estree?.body ?? []) {
      if (statement.type !== 'ImportDeclaration') continue
      const { source, specifiers } = statement as ImportDeclaration
      const range = stringRange(source)
      if (typeof source.value !== 'string' || !range) continue
      const binding = { source: source.value, range, used: false }
      if (imageModule.test(binding.source)) imports.add(binding)
      for (const specifier of specifiers) {
        if (specifier.type === 'ImportDefaultSpecifier') bindings.set(specifier.local.name, binding)
      }
    }
  })

  walk(tree, node => {
    const range = offsets(node)
    if (!range) return
    const at = range.start
    if (node.type === 'image' || node.type === 'imageReference') {
      const destination = node.type === 'image' ? node as Destination : definitions.get(node.identifier)
      const shared = node.type === 'imageReference' && linkDefinitions.has(node.identifier)
      const edit = !shared && destination?.destination
      emit({ at, source: destination?.url ?? '', edit: edit ? { ...edit, style: node.type === 'image' ? 'markdown' : 'reference' } : undefined,
        issue: shared ? '引用定义同时用于普通链接' : undefined })
    } else if (node.type === 'html') {
      html.push(range)
    } else if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
      ['img', 'Image', 'Img', 'source'].includes(node.name ?? '')) {
      const spreads = node.attributes.some(attribute => attribute.type === 'mdxJsxExpressionAttribute')
      const sources = node.attributes.filter(attribute => attribute.type === 'mdxJsxAttribute' && attribute.name === 'src')
      for (const attribute of node.attributes) {
        const attributeRange = offsets(attribute)
        if (!attributeRange) continue
        const original = text.slice(attributeRange.start, attributeRange.end)
        if (attribute.type === 'mdxJsxExpressionAttribute' || attribute.name.toLowerCase() === 'srcset') {
          emit({ at: attributeRange.start, source: original, issue: '无法自动解析图片属性' })
          continue
        }
        if (attribute.name !== 'src' || node.name === 'source') continue
        if (spreads || sources.length !== 1) {
          emit({ at, source: original, issue: '图片地址可能被其他属性覆盖' })
          continue
        }
        const value = attribute.value
        if (typeof value === 'string') {
          const edit = markupRange(text, attributeRange)
          emit({ at, source: value, edit: edit && { ...edit, style: 'markup' } })
          continue
        }
        const js = expression(value?.data?.estree)
        const binding = js?.type === 'Identifier' ? bindings.get(js.name) : undefined
        if (binding) {
          binding.used = true
          emit({ at, source: binding.source, edit: { ...binding.range, style: 'module' } })
        } else if ((js?.type === 'Literal' && typeof js.value === 'string') ||
          (js?.type === 'TemplateLiteral' && js.expressions.length === 0)) {
          const source = js.type === 'Literal' ? String(js.value) : js.quasis[0]?.value.cooked ?? ''
          const edit = stringRange(js)
          emit({ at, source, edit: edit && { ...edit, style: 'markup' } })
        } else {
          emit({ at, source: original, issue: '无法自动解析动态图片地址' })
        }
      }
    }
  })
  for (const { range, source, used } of imports) {
    if (!used) emit({ at: range.start, source, edit: { ...range, style: 'module' } })
  }
  if (html.length) {
    const { parseFragment } = await import('parse5')
    for (const range of html) htmlImages(parseFragment, text, range, emit)
  }

  // The WebView reports UTF-16 offsets while Rust edits UTF-8 bytes.
  const points = [...new Set(references.flatMap(({ at, edit }) => edit ? [at, edit.start, edit.end] : [at]))].sort((a, b) => a - b)
  const bytes = new Map<number, number>()
  const encoder = new TextEncoder()
  let previous = 0
  let offset = bom * 3
  for (const point of points) {
    offset += encoder.encode(text.slice(previous, point)).length
    bytes.set(point, offset)
    previous = point
  }
  return references.sort((left, right) => left.at - right.at).map(({ at, edit, ...reference }) => ({
    ...reference, at: bytes.get(at)!, edit: edit && { ...edit, start: bytes.get(edit.start)!, end: bytes.get(edit.end)! },
  }))
}
