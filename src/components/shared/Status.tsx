import { AlertCircle, ArrowDown, ArrowUp, Files } from 'lucide-react'
import { Message, Pending } from '../ui'
import { useApp } from '../../app/context'
import { when } from '../../services/api'

export function SyncSummary() {
  const { status, statusLoading, statusError } = useApp()
  if (!status) return statusLoading ? <Pending label="检查本地仓库…" /> : <Message>{statusError}</Message>
  const conflicts = status.changes.some(change => change.conflict)
  const divergence = !!status.ahead && !!status.behind
  return <>
    <div className="sync-counters">
      <div><Files size={14} /><span>更改文件</span><strong>{status.changes.length}</strong></div>
      <div><ArrowDown size={14} /><span>待拉取</span><strong>{status.behind ?? '—'}</strong></div>
      <div><ArrowUp size={14} /><span>待推送</span><strong>{status.ahead ?? '—'}</strong></div>
    </div>
    {(conflicts || status.operation || divergence) && <div className="warning-inline" role="status"><AlertCircle size={15} />
      {conflicts ? '存在 Git 冲突' : status.operation ? `正在执行 Git ${status.operation}` : '本地与远端已分叉'}
    </div>}
    <p className="muted sync-time">{status.lastFetch ? `最后 Fetch · ${when(status.lastFetch)}` : '尚未获取远端状态'}</p>
    {statusError && <Message>{statusError}</Message>}
  </>
}
