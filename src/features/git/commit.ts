import { errorText, repository, type Change, type Status } from '../../services/api'
import { matchesStagedChanges, type ReviewData } from './changes'

export async function submitCommit(root: string, status: Status, stagedFiles: Change[], message: string,
  publish: boolean, onCommitted: () => void) {
  const snapshot = await repository<ReviewData>(root, 'review')
  if (!matchesStagedChanges(snapshot, status, stagedFiles)) {
    throw new Error('分支或暂存文件已变化，已刷新更改列表。请确认暂存内容后再提交。')
  }
  if (publish) {
    const remote = await repository<Status>(root, 'fetch')
    if (remote.behind) throw new Error(remote.relation === 'diverged'
      ? '本地与远端已分叉，请先在工作台合并分叉。'
      : '远端有待拉取的提交，请先在工作台拉取。')
  }
  const sha = await repository<string>(root, 'commit', { review: snapshot.review, message })
  onCommitted()
  if (publish) {
    try { await pushCommit(root, sha) }
    catch (error) { throw new Error(`本地提交 ${sha.slice(0, 8)} 已创建。推送失败，可点击「推送」重试。\n${errorText(error)}`, { cause: error }) }
  }
}

export function pushCommit(root: string, sha: string) {
  return repository(root, 'pushReviewed', { sha })
}
