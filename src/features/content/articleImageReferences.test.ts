import { describe, expect, it } from 'vitest'
import { collectImageReferences, type ImageReference } from './articleImageReferences'

function address(text: string, reference: ImageReference) {
  if (!reference.edit) return undefined
  return new TextDecoder().decode(new TextEncoder().encode(text).slice(reference.edit.start, reference.edit.end))
}

describe('article image references', () => {
  it('captures only the destination and preserves alt, titles, BOM and CRLF', async () => {
    const text = '\uFEFF' + [
      '---', 'description: "![meta](meta.png)"', '---', '',
      '普通正文 🧪 ![方括号 \\] 和 ![内层](inner.png)](<C:\\实验 资料\\图.png> "配图")',
      '![两个](one.png) ![图片](two.png (title)) [下载](file.pdf)',
      '    ', '~~~markdown', '![代码](code.png)', '~~~',
      '单行代码 ' + '\x60![示例](inline.png)\x60',
    ].join('\r\n')
    const images = await collectImageReferences(text, false)
    expect(images.map(image => image.source)).toEqual(['C:\\实验 资料\\图.png', 'one.png', 'two.png'])
    expect(images.map(image => address(text, image))).toEqual(['C:\\实验 资料\\图.png', 'one.png', 'two.png'])
  })

  it('points repeated reference images to their definition and protects shared links', async () => {
    const text = [
      '![first][Pic] ![Pic][] ![Pic]',
      '![shared][both] [plain link][both]',
      '[only-link][another]',
      '',
      '[pic]: <./图 1.png> "title"',
      '[both]: ./both.png',
      '[another]: ./link.png',
    ].join('\n')
    const images = await collectImageReferences(text, false)
    expect(images.map(image => image.source)).toEqual(['./图 1.png', './图 1.png', './图 1.png', './both.png'])
    expect(images.slice(0, 3).map(image => address(text, image))).toEqual(Array(3).fill('./图 1.png'))
    expect(images[3].edit).toBeUndefined()
    expect(images[3].issue).toContain('普通链接')
  })

  it('scans HTML using attribute source locations and ignores scripts and comments', async () => {
    const text = [
      '<div><IMG alt="x" SRC = "https://example.org/a.png?foo=1&amp;bar=2" title="t">',
      '<img src=./raw.png><img srcset="one.png 1x,two.png 2x"></div>',
      '', '<!-- <img src="./hidden.png"> -->', '',
      '<script>const x = \'<img src="no.png">\';</script>',
      '', '内联 <img src=\'./图 二.png\' />',
    ].join('\n')
    const images = await collectImageReferences(text, false)
    expect(images.map(image => image.source)).toEqual([
      'https://example.org/a.png?foo=1&bar=2', './raw.png', 'srcset="one.png 1x,two.png 2x"', './图 二.png',
    ])
    expect(images.map(image => address(text, image))).toEqual([
      'https://example.org/a.png?foo=1&amp;bar=2', './raw.png', undefined, './图 二.png',
    ])
  })

  it('finds MDX static imports, literals and dynamic expressions in appearance order', async () => {
    const text = [
      'import drawing from "file:///C:/%E5%9B%BE.png";',
      'import Other from "./Other.jsx";',
      'import "./standalone.svg";',
      '',
      '<img src={drawing} alt="imported" />',
      '',
      '<Image src={\'./字面量.png\'} title="jsx" />',
      '',
      '<img src="https://example.org/a.png" />',
      '',
      '<img src={imagePath} />',
      '',
      '内联 <img src={drawing} />',
      '',
      '<img src={require("./dynamic.png")} />',
    ].join('\n')
    const images = await collectImageReferences(text, true)
    expect(images.map(image => address(text, image))).toEqual([
      './standalone.svg', 'file:///C:/%E5%9B%BE.png', './字面量.png', 'https://example.org/a.png',
      undefined, 'file:///C:/%E5%9B%BE.png', undefined,
    ])
    expect(images.map(image => image.edit?.style)).toEqual(['module', 'module', 'markup', 'markup', undefined, 'module', undefined])
    expect(images.filter(image => image.issue)).toHaveLength(2)
  })
})
