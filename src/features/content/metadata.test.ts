import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { filterEntries, readMetadataFields, updateYaml } from './metadata'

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

  it('round-trips a draft between fields and YAML, including edits made in source mode', () => {
    const source = "title: '旧标题'\ndescription: 旧描述\ndate: '2026-12-15T12:00:00+08:00'\ncustom: [a, b] # keep\n"
    const changes = { title: '化学：氧化还原', description: '新描述', date: '2026-12-16T09:00:00+08:00', draft: true }
    const yaml = updateYaml(source, changes) + 'sidebar_position: 12\n'
    expect(readMetadataFields(yaml)).toEqual(changes)
    const editedAgain = updateYaml(yaml, { draft: false })
    expect(readMetadataFields(editedAgain)).toEqual({ ...changes, draft: false })
    expect(parse(editedAgain)).toMatchObject({ custom: ['a', 'b'], sidebar_position: 12 })
    expect(editedAgain).toContain('# keep')
    expect(() => readMetadataFields('title: [')).toThrow()
    expect(() => readMetadataFields('- title')).toThrow('Front Matter 必须是 YAML 映射')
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
