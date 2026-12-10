import * as Collapsible from '@radix-ui/react-collapsible'
import { Check, ChevronDown, ChevronRight, GitCommitHorizontal } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message } from '../../components/ui'
import { ActionMenu } from '../../components/ui/Menu'
import type { Change } from '../../services/api'
import { pushCommit, submitCommit } from './commit'

const pushNotice = '已推送。可在工作台查看对应提交的部署状态。'

export function CommitBox({ root, stagedFiles, blocked }: { root: string; stagedFiles: Change[]; blocked: boolean }) {
  const { status, statusLoading, statusError, profile, staging, action, events, reload } = useApp()
  const [open, setOpen] = useState(true)
  const [message, setMessage] = useState('')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const busy = !!action.pending || !!staging.checked
  const wrongBranch = status && profile && status.branch !== profile.branch
  const canWrite = !!status && !statusLoading && !statusError && !blocked && !wrongBranch && !busy
  const canCommit = canWrite && stagedFiles.length > 0
  const showPush = !!status?.head && !!status.remoteUrl && status.ahead !== 0
  const gitPending = action.pending && ['提交并推送', '仅提交', '推送'].includes(action.pending)
  const help = gitPending ? events.progress.git?.detail ?? `${action.pending}…`
    : staging.checked ? '正在更新暂存区…'
    : !status && statusLoading ? '正在检查暂存区…'
    : wrongBranch ? `请切换到发布分支 ${profile.branch}`
    : !stagedFiles.length ? '需要先暂存至少一个文件'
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
            <Button variant="primary" disabled={!canCommit || !status?.remoteUrl} onClick={() => void submit(true)}><Check size={14} aria-hidden />提交并推送</Button>
            <ActionMenu label="提交选项" items={[{ label: '仅提交', icon: <GitCommitHorizontal size={15} />, onSelect: () => void submit(false) }]}
              trigger={<Button variant="primary" className="commit-options" aria-label="提交选项" disabled={!canCommit}><ChevronDown size={15} /></Button>} />
          </div>
          {showPush && <Button disabled={!canWrite || !status?.remoteUrl} onClick={() => void push()}>推送</Button>}
        </div>
        {help && <small className="muted" role="status" id="commit-help">{help}</small>}
        {blocked && <Message>仓库有冲突或 Git 操作正在进行，请先在外部 Git 客户端处理。</Message>}
        <Message>{statusError}</Message>
      </div>
    </Collapsible.Content>
  </Collapsible.Root>
}
