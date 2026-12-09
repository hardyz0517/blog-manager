import type { Change, Layer, Review, Status } from '../../services/api'

export function indexChanged(file: Change) {
  return file.index !== '.' && file.index !== '?'
}

export function changeLayer(file: Change): Exclude<Layer, 'index'> | undefined {
  if (file.index === '?') return 'untracked'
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
