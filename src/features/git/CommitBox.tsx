import * as Collapsible from '@radix-ui/react-collapsible'
import { Check, ChevronDown, ChevronRight, GitCommitHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message } from '../../components/ui'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { ActionMenu } from '../../components/ui/Menu'
import type { Change } from '../../services/api'
import { pushCommit, submitCommit } from './commit'
import { operationLabels } from './changes'
import { repository } from '../../services/api'

const pushNotice = '已推送。可在工作台查看对应提交的部署状态。'

export function CommitBox({ root, stagedFiles, conflicts }: { root: string; stagedFiles: Change[]; conflicts: number }) {
  const { status } = useApp()
  if (status?.merge) return <MergeBox root={root} conflicts={conflicts} merge={status.merge} />
  if (status && (status.operation !== 'normal' || conflicts > 0)) {
    return <div className="change-commit"><Message>{status.operation === 'normal' ? '请在外部 Git 客户端处理当前冲突。'
      : `正在执行 Git ${operationLabels[status.operation]}。请在外部 Git 客户端继续或取消。`}</Message></div>
  }
  return <NormalCommitBox root={root} stagedFiles={stagedFiles} />
}

function MergeBox({ root, conflicts, merge }: { root: string; conflicts: number; merge: { message: string; version: string } }) {
  const { action, statusError, statusLoading, reload } = useApp()
  const [cancelVersion, confirmCancel] = useState<string>()
  const busy = !!action.pending || !!statusError || statusLoading

  async function finish(abort: boolean, version: string) {
    confirmCancel(undefined)
    await action.run(abort ? '取消合并' : '继续合并',
      () => repository(root, abort ? 'abortMerge' : 'continueMerge', { version }),
      abort ? '已取消合并。' : '已创建合并提交。检查结果后可推送。')
    reload()
  }

  return <div className="change-commit">
    <label className="sr-only" htmlFor="merge-message">Git 合并说明</label>
    <textarea id="merge-message" rows={2} readOnly value={merge.message.trimEnd()} />
    <div className="change-commit-actions">
      <Button variant="primary" disabled={busy || conflicts > 0} onClick={() => void finish(false, merge.version)}><Check size={14} />继续合并</Button>
      <Button disabled={busy} onClick={() => confirmCancel(merge.version)}>取消合并</Button>
    </div>
    <small className="muted" role="status">{conflicts ? `还有 ${conflicts} 个冲突文件待解决` : '冲突已解决，可以创建合并提交。'}</small>
    <Message>{statusError}</Message>
    {cancelVersion && <ConfirmDialog title="取消合并"
      description="Git 会尝试恢复合并开始前的状态。合并期间编辑或暂存的解决结果可能丢失，请先另行保存需要保留的内容。"
      confirm="取消合并" onClose={() => confirmCancel(undefined)} onConfirm={() => void finish(true, cancelVersion)} />}
  </div>
}

function NormalCommitBox({ root, stagedFiles }: { root: string; stagedFiles: Change[] }) {
  const { status, statusLoading, statusError, profile, staging, action, events, reload } = useApp()
  const [open, setOpen] = useState(true)
  const [message, setMessage] = useState('')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const busy = !!action.pending || !!staging.checked
  const wrongBranch = status && profile && status.branch !== profile.branch
  const canWrite = !!status && !statusLoading && !statusError && !wrongBranch && !busy
  const remoteBehind = status?.relation === 'behind' || status?.relation === 'diverged'
  const canCommit = canWrite && stagedFiles.length > 0
  const showPush = !!status?.head && !!status.remoteUrl && status.ahead !== 0
  const gitPending = action.pending && ['提交并推送', '仅提交', '推送'].includes(action.pending)
  const help = gitPending ? events.progress.git?.detail ?? `${action.pending}…`
    : staging.checked ? '正在更新暂存区…'
    : !status && statusLoading ? '正在检查暂存区…'
    : wrongBranch ? `请切换到发布分支 ${profile.branch}`
    : remoteBehind ? '请先在工作台同步远端提交，可选择「仅提交」。'
    : !stagedFiles.length ? showPush ? '有本地提交可以推送。' : '需要先暂存至少一个文件'
    : !status?.remoteUrl ? '尚未配置远端，可选择「仅提交」'
    : '留空时自动生成提交说明。'

  useLayoutEffect(() => {
    const field = messageField.current
    if (!open || !field || CSS.supports('field-sizing', 'content')) return
    field.style.height = 'auto'
    if (message) {
      const borderHeight = field.offsetHeight - field.clientHeight
      field.style.height = `${field.scrollHeight + borderHeight}px`
    }
  }, [message, open])

  async function submit(publish: boolean) {
    if (!canCommit || !status || (publish && !status.remoteUrl)) return
    events.reset('git')
    await action.run(publish ? '提交并推送' : '仅提交',
      () => submitCommit(root, status, stagedFiles, message, publish, () => setMessage('')),
      publish ? pushNotice : '本地提交已创建。')
    reload()
  }

  async function push() {
    const sha = status?.head
    if (!canWrite || !sha || !status.remoteUrl) return
    events.reset('git')
    await action.run('推送', () => pushCommit(root, sha), pushNotice)
    reload()
  }

  return <Collapsible.Root className="change-commit-section" open={open} onOpenChange={setOpen}>
    <div className="change-group-header">
      <h3><Collapsible.Trigger className="change-group-trigger">
        <ChevronRight size={14} aria-hidden /><span>提交</span>
      </Collapsible.Trigger></h3>
    </div>
    <Collapsible.Content className="disclosure-content">
      <div className="change-commit">
        <label className="sr-only" htmlFor="commit-message">提交说明</label>
        <textarea ref={messageField} id="commit-message" rows={1} value={message} placeholder={status?.defaultCommitMessage ?? '提交说明'} disabled={busy && !staging.checked}
          onChange={event => setMessage(event.target.value)} aria-describedby={help ? 'commit-help' : undefined} />
        <div className="change-commit-actions">
          <div className="commit-split-button">
            <Button variant="primary" disabled={!canCommit || !status?.remoteUrl || remoteBehind} onClick={() => void submit(true)}><Check size={14} aria-hidden />提交并推送</Button>
            <ActionMenu label="提交选项" items={[{ label: '仅提交', icon: <GitCommitHorizontal size={15} />, onSelect: () => void submit(false) }]}
              trigger={<Button variant="primary" className="commit-options" aria-label="提交选项" disabled={!canCommit}><ChevronDown size={15} /></Button>} />
          </div>
          {showPush && <Button variant={stagedFiles.length ? 'secondary' : 'primary'} disabled={!canWrite || !status?.remoteUrl || remoteBehind} onClick={() => void push()}>推送</Button>}
        </div>
        {help && <small className="muted" role="status" id="commit-help">{help}</small>}
        <Message>{statusError}</Message>
      </div>
    </Collapsible.Content>
  </Collapsible.Root>
}
