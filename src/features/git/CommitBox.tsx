import { ChevronDown, GitCommitHorizontal, Send } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message } from '../../components/ui'
import { ActionMenu } from '../../components/ui/Menu'
import { errorText, repository, type Change, type Status } from '../../services/api'
import { matchesStagedChanges, type ReviewData } from './changes'

const pushNotice = '已推送。可在工作台查看对应提交的部署状态。'

export function CommitBox({ root, stagedFiles, blocked }: { root: string; stagedFiles: Change[]; blocked: boolean }) {
  const { status, statusLoading, statusError, staging, action, events, reload } = useApp()
  const [message, setMessage] = useState('')
  const busy = !!action.pending || !!staging.checked
  const canWrite = !!status && !statusLoading && !statusError && !blocked && !busy
  const canCommit = canWrite && stagedFiles.length > 0 && !!message.trim()
  const showPush = !!status?.head && !!status.remoteUrl && status.ahead !== 0
  const gitPending = action.pending && ['提交并推送', '仅提交', '推送'].includes(action.pending)
  const help = gitPending ? events.progress.git?.detail ?? `${action.pending}…`
    : staging.checked ? '正在更新暂存区…'
    : !status && statusLoading ? '正在检查暂存区…'
    : !stagedFiles.length ? '需要先暂存至少一个文件'
    : !message.trim() ? '请输入提交说明'
    : !status?.remoteUrl ? '尚未配置远端，可选择「仅提交」' : undefined

  async function submit(publish: boolean) {
    if (!canCommit || !status || (publish && !status.remoteUrl)) return
    events.reset('git')
    await action.run(publish ? '提交并推送' : '仅提交', async () => {
      const snapshot = await repository<ReviewData>(root, 'review')
      if (!matchesStagedChanges(snapshot, status, stagedFiles)) {
        throw new Error('分支或暂存文件已变化，已刷新更改列表。请确认暂存内容后再提交。')
      }
      if (publish) {
        const remote = await repository<Status>(root, 'fetch')
        if (remote.behind) throw new Error('远端有待拉取的提交，请先在工作台拉取。')
      }
      const sha = await repository<string>(root, 'commit', { review: snapshot.review, message })
      setMessage('')
      if (publish) {
        try { await repository(root, 'pushReviewed', { sha }) }
        catch (error) { throw new Error(`本地提交 ${sha.slice(0, 8)} 已创建。推送失败，可点击「推送」重试。\n${errorText(error)}`, { cause: error }) }
      }
    }, publish ? pushNotice : '本地提交已创建。')
    reload()
  }

  async function push() {
    const sha = status?.head
    if (!canWrite || !sha || !status.remoteUrl) return
    events.reset('git')
    await action.run('推送', () => repository(root, 'pushReviewed', { sha }), pushNotice)
    reload()
  }

  return <div className="change-commit">
    <label className="sr-only" htmlFor="commit-message">提交说明</label>
    <textarea id="commit-message" rows={2} value={message} placeholder="提交说明" disabled={busy && !staging.checked}
      onChange={event => setMessage(event.target.value)} aria-describedby={help ? 'commit-help' : undefined} />
    <div className="change-commit-actions">
      <div className="commit-split-button">
        <Button variant="primary" disabled={!canCommit || !status?.remoteUrl} onClick={() => void submit(true)}><Send size={14} />提交并推送</Button>
        <ActionMenu label="提交选项" items={[{ label: '仅提交', icon: <GitCommitHorizontal size={15} />, onSelect: () => void submit(false) }]}
          trigger={<Button variant="primary" className="commit-options" aria-label="提交选项" disabled={!canCommit}><ChevronDown size={15} /></Button>} />
      </div>
      {showPush && <Button disabled={!canWrite || !status?.remoteUrl} onClick={() => void push()}>推送</Button>}
    </div>
    {help && <small className="muted" role="status" id="commit-help">{help}</small>}
    {blocked && <Message>仓库有冲突或 Git 操作正在进行，请先在外部 Git 客户端处理。</Message>}
    <Message>{statusError}</Message>
  </div>
}
