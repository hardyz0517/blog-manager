import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../services/api'
import { pushCommit, submitCommit } from './commit'

const root = 'blog'
const file: api.Change = { path: 'blog/kmp.md', index: 'A', worktree: 'M', oldPath: null, conflict: null, submodule: null, symlink: false, staged: null, unstaged: null, indexRevision: null }
const status: api.Status = {
  branch: 'main', head: 'previous', upstream: 'origin/main', remoteUrl: 'https://example.invalid/blog', publishBranch: 'origin/main',
  ahead: 0, behind: 0, remoteTip: null, lastFetch: null, operation: 'normal', merge: null, relation: 'unknown', fetchUnavailable: false, changes: [file], defaultCommitMessage: '新增文章：KMP 算法详解',
}
const review = { branch: 'refs/heads/main', head: status.head, tree: 'staged-tree' }
const snapshot = { review, files: [file] }
const sha = '123456789abcdef'

afterEach(() => vi.restoreAllMocks())

describe('commit submission', () => {
  it.each([false, true])('passes the draft to the same commit command with publish=%s', async publish => {
    const repository = vi.spyOn(api, 'repository').mockResolvedValueOnce(snapshot)
    const onCommitted = vi.fn()
    if (publish) repository.mockResolvedValueOnce(status)
    repository.mockResolvedValueOnce(sha).mockResolvedValueOnce(undefined)

    await submitCommit(root, status, [file], ' \n ', publish, onCommitted)

    expect(repository).toHaveBeenCalledWith(root, 'commit', { review, message: ' \n ' })
    expect(onCommitted).toHaveBeenCalledOnce()
    expect(repository.mock.calls.map(([, action]) => action)).toEqual(
      publish ? ['review', 'fetch', 'commit', 'pushReviewed'] : ['review', 'commit'],
    )
  })

  it('preserves a custom draft when the local commit fails', async () => {
    const repository = vi.spyOn(api, 'repository').mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error('提交失败'))
    const clearDraft = vi.fn()

    await expect(submitCommit(root, status, [file], '手写说明', false, clearDraft)).rejects.toThrow('提交失败')
    expect(repository).toHaveBeenCalledWith(root, 'commit', { review, message: '手写说明' })
    expect(clearDraft).not.toHaveBeenCalled()
  })

  it('leaves the draft intact when the index is empty or the reviewed paths changed', async () => {
    const repository = vi.spyOn(api, 'repository').mockRejectedValueOnce(new Error('暂存区没有更改')).mockResolvedValueOnce(snapshot)
    const clearDraft = vi.fn()

    await expect(submitCommit(root, status, [], '草稿', false, clearDraft)).rejects.toThrow('暂存区没有更改')
    await expect(submitCommit(root, status, [], '草稿', false, clearDraft)).rejects.toThrow('暂存文件已变化')
    expect(repository.mock.calls.map(([, action]) => action)).toEqual(['review', 'review'])
    expect(clearDraft).not.toHaveBeenCalled()
  })

  it('clears the draft after commit success and retries only the failed push', async () => {
    const clearDraft = vi.fn()
    const repository = vi.spyOn(api, 'repository').mockResolvedValueOnce(snapshot).mockResolvedValueOnce(status).mockResolvedValueOnce(sha)
      .mockImplementationOnce(async () => {
        expect(clearDraft).toHaveBeenCalledOnce()
        throw new Error('网络连接失败')
      }).mockResolvedValueOnce(undefined)

    await expect(submitCommit(root, status, [file], '手写说明', true, clearDraft))
      .rejects.toThrow('本地提交 12345678 已创建。推送失败')
    await pushCommit(root, sha)

    expect(clearDraft).toHaveBeenCalledOnce()
    expect(repository.mock.calls.slice(-2)).toEqual([[root, 'pushReviewed', { sha }], [root, 'pushReviewed', { sha }]])
    expect(repository.mock.calls.filter(([, action]) => action === 'commit')).toHaveLength(1)
  })
})
