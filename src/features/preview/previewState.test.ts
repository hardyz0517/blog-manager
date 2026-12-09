import { describe, expect, it } from 'vitest'
import type { PreviewSnapshot } from '../../services/api'
import { previewForRepository, previewLogWindow } from './previewState'

const snapshot: PreviewSnapshot = {
  root: 'E:\\博客 A', runId: 1, operation: 'serve', phase: 'stopped',
  url: null, port: 3001, detail: null, logCount: 3, logs: ['旧消息', '重复', '重复'],
}

describe('preview snapshots', () => {
  it('hides a previous repository’s stopped process and diagnostics', () => {
    expect(previewForRepository(snapshot, 'E:\\博客 B')).toBeUndefined()
    expect(previewForRepository(snapshot, snapshot.root!)).toBe(snapshot)
  })

  it('shows identical new log lines after clearing and buffer rollover', () => {
    const cleared = { runId: snapshot.runId, logCount: snapshot.logCount }
    expect(previewLogWindow(snapshot, cleared).lines).toEqual([])
    const next = { ...snapshot, logCount: 4, logs: ['重复', '重复', '重复'] }
    expect(previewLogWindow(next, cleared)).toEqual({ first: 3, lines: ['重复'] })
    const rolledOver = { ...snapshot, logCount: 400, logs: ['a', 'b', 'c'] }
    expect(previewLogWindow(rolledOver, cleared)).toEqual({ first: 397, lines: ['a', 'b', 'c'] })
  })

  it('does not apply a previous clear to a restarted process', () => {
    const restarted = { ...snapshot, runId: 2, logCount: 1, logs: ['ready'] }
    expect(previewLogWindow(restarted, snapshot)).toEqual({ first: 0, lines: ['ready'] })
  })
})
