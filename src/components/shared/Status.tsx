import { AlertCircle } from 'lucide-react'
import { Message, Pending } from '../ui'
import { useApp } from '../../app/context'
import { when } from '../../services/api'
import { operationLabels } from '../../features/git/changes'

export function SyncSummary() {
  const { status, statusLoading, statusError } = useApp()
  if (!status) return statusLoading ? <Pending label="检查本地仓库…" /> : <Message>{statusError}</Message>
  const conflicts = status.changes.some(change => change.conflict)
  const divergence = status.relation === 'diverged'
  return <>
    <div className="sync-counters">
      <div><strong>{status.changes.length}</strong><span>更改文件</span></div>
      <div><strong>{status.behind ?? '—'}</strong><span>待拉取</span></div>
      <div><strong>{status.ahead ?? '—'}</strong><span>待推送</span></div>
    </div>
    {(conflicts || status.operation !== 'normal' || divergence) && <div className="warning-inline" role="status"><AlertCircle size={15} />
      {conflicts ? '存在 Git 冲突，请在「更改」查看冲突文件'
        : status.operation !== 'normal' ? `正在执行 Git ${operationLabels[status.operation]}`
        : status.changes.length ? '本地与远端已分叉。请先提交或保存未提交的更改。' : '本地与远端已分叉，可合并后推送'}
    </div>}
    <p className="muted sync-time">{status.fetchUnavailable ? '最近一次 Fetch 失败，计数基于本地引用'
      : status.relation === 'unavailable' ? '未配置发布远端'
      : status.relation === 'noUpstream' ? '远端发布分支尚不存在'
      : status.lastFetch ? `应用上次 Fetch · ${when(status.lastFetch)}`
      : status.remoteTip ? '已读取本地远端跟踪引用' : '尚未获取远端状态'}{status.remoteTip && !status.upstream && ' · 当前分支未设置 upstream'}</p>
    {statusError && <Message>{statusError}</Message>}
  </>
}
