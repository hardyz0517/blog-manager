import { describe, expect, it } from 'vitest'
import type { Change, Status } from '../../services/api'
import { changeLayer, indexChanged, matchesStagedChanges, type ReviewData } from './changes'

const file: Change = { path: 'draft.md', index: 'M', worktree: 'M', oldPath: null, conflict: false, staged: null, unstaged: null, indexRevision: null }
const status: Status = {
  branch: 'main', head: 'previous', upstream: null, remoteUrl: null, publishBranch: 'origin/main',
  ahead: null, behind: null, remoteTip: null, lastFetch: null, operation: null, changes: [file], defaultCommitMessage: null,
}
const review: ReviewData = { review: { branch: 'refs/heads/main', head: status.head, tree: 'tree' }, files: [file] }

describe('change layers', () => {
  it('keeps both layers of a mixed file and groups untracked paths with working changes', () => {
    expect(indexChanged(file)).toBe(true)
    expect(changeLayer(file)).toBe('worktree')
    const untracked = { ...file, index: '?', worktree: '?' }
    expect(indexChanged(untracked)).toBe(false)
    expect(changeLayer(untracked)).toBe('untracked')
  })
})

describe('staged selection at commit time', () => {
  it('rejects an externally changed branch, HEAD or staged path set', () => {
    expect(matchesStagedChanges(review, status, [file])).toBe(true)
    expect(matchesStagedChanges(review, { ...status, head: 'other' }, [file])).toBe(false)
    expect(matchesStagedChanges(review, { ...status, branch: 'other' }, [file])).toBe(false)
    expect(matchesStagedChanges({ ...review, files: [file, { ...file, path: 'unexpected.md' }] }, status, [file])).toBe(false)
  })

  it('matches rename endpoints when Git describes them as a deletion and an addition', () => {
    const rename = { ...file, path: 'new.md', oldPath: 'old.md', index: 'R' }
    const paths = [{ ...file, path: 'old.md', index: 'D' }, { ...file, path: 'new.md', index: 'A' }]
    expect(matchesStagedChanges({ ...review, files: paths }, status, [rename])).toBe(true)
  })
})
