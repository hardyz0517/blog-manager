import { expect, it } from 'vitest'
import { assemble, withEditedLineEndings } from './conflictText'

it('replaces just the selected block, including a choice that removes the block', () => {
  const blocks = [
    { before: 'leading\r\n', raw: 'first\n', current: '', incoming: 'incoming\r\n', base: null },
    { before: 'auto merged\n', raw: 'second\n', current: 'current\n', incoming: '', base: 'base\n' },
  ]
  expect(assemble({ blocks, tail: 'tail\n' }, { 0: '', 1: 'current\n' })).toBe('leading\r\nauto merged\ncurrent\ntail\n')
  expect(assemble({ blocks, tail: '' }, { 1: '' })).toBe('leading\r\nfirst\nauto merged\n')
})

it('preserves unchanged mixed newlines during a manual edit', () => {
  expect(withEditedLineEndings('\uFEFFhead\r\nold\r\nend\n', '\uFEFFhead\nnew\nline\nend\n'))
    .toBe('\uFEFFhead\r\nnew\r\nline\r\nend\n')
})
