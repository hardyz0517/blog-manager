import type { Change, ConflictKind, Layer, Operation, Review, Status } from '../../services/api'

export const conflictLabels: Record<ConflictKind, string> = {
  DD: '双方删除', AU: '当前一侧新增', UD: '传入一侧删除', UA: '传入一侧新增',
  DU: '当前一侧删除', AA: '双方新增', UU: '双方修改', unknown: '未合并',
}

export const operationLabels: Record<Operation, string> = {
  normal: '', merge: '合并', rebase: '变基', cherryPick: 'Cherry-pick', revert: '还原',
  am: '应用补丁', sequencer: 'Git 序列操作', bisect: '二分查找',
}

export type ResourceLayer = Layer | 'merge'
export type FileResource = { file: Change; layer: ResourceLayer }
export type ResourceSelection = { path: string; layer: ResourceLayer }

export function groupChanges(files: readonly Change[]) {
  const merge: FileResource[] = []
  const index: FileResource[] = []
  const working: FileResource[] = []
  for (const file of files) {
    if (file.conflict) {
      merge.push({ file, layer: 'merge' })
      continue
    }
    if (indexChanged(file)) index.push({ file, layer: 'index' })
    const layer = changeLayer(file)
    if (layer) working.push({ file, layer })
  }
  return { merge, index, working }
}

export function indexChanged(file: Change) {
  return !file.conflict && !['.', '?', '!'].includes(file.index)
}

export function changeLayer(file: Change): Exclude<Layer, 'index'> | undefined {
  if (file.conflict || file.worktree === '!') return
  if (file.worktree === '?') return 'untracked'
  if (file.worktree !== '.') return 'worktree'
}

export type ReviewData = { review: Review; files: Change[] }

function stagedPaths(files: readonly Change[]) {
  return new Set(files.flatMap(file => file.index === 'R' && file.oldPath ? [file.path, file.oldPath] : [file.path]))
}

export function matchesStagedChanges(review: ReviewData, status: Status, files: readonly Change[]) {
  if (review.review.head !== status.head || review.review.branch !== `refs/heads/${status.branch}`) return false
  const paths = stagedPaths(files)
  const reviewed = stagedPaths(review.files)
  return paths.size === reviewed.size && [...paths].every(path => reviewed.has(path))
}
