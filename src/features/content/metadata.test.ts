import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { filterEntries, updateYaml } from './metadata'

describe('Front Matter', () => {
  it('preserves unknown objects, comments and quotes Chinese title punctuation safely', () => {
    const next = updateYaml('# page\ntitle: before # title\nunknown:\n  - { name: value } # item\n', {
      title: '链接：# 说明: "示例"',
      draft: true,
    })
    expect(parse(next)).toEqual({ title: '链接：# 说明: "示例"', unknown: [{ name: 'value' }], draft: true })
    expect(next).toContain('# page')
    expect(next).toContain('# title')
    expect(next).toContain('# item')
  })

  it('handles files without metadata and rejects malformed mapping edits', () => {
    expect(parse(updateYaml('', { title: '新标题' }))).toEqual({ title: '新标题' })
    expect(() => updateYaml('title: [', { title: '修正' })).toThrow()
  })
})

it('filters descendants and matches controlled labels or the literal path', () => {
  const entries = [
    { title: '动态', path: 'blog/中文/一.md', directory: 'blog/中文', labels: ['oi'] },
    { title: '另一个', path: 'blog/中文-other/二.md', directory: 'blog/中文-other', labels: ['oi'] },
  ]
  expect(filterEntries(entries, 'blog/中文', '竞赛', { oi: '信息学竞赛' })).toEqual(entries.slice(0, 1))
  expect(filterEntries(entries, '', '二.md', {})).toEqual(entries.slice(1))
})
