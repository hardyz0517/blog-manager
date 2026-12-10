import * as Tooltip from '@radix-ui/react-tooltip'
import { ArrowUpRight, Check, Clock3, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, IconButton } from '../../components/ui'
import { useLoad } from '../../hooks/useAsync'
import { repository, request, type Deployment } from '../../services/api'
import { absoluteTime, elapsed, firstLine, relativeTime } from './timing'

const pollDelay = 15_000
const pollWindow = 180_000
const states = {
  success: { label: '部署成功', icon: Check, tone: 'text-success' },
  failed: { label: '部署失败', icon: X, tone: 'text-error' },
  running: { label: '正在构建', icon: LoaderCircle, tone: 'muted' },
  waiting: { label: '等待部署', icon: Clock3, tone: 'muted' },
  unknown: { label: '状态未知', icon: null, tone: 'muted' },
}

export function DeploymentCard({ github }: { github?: string }) {
  const { repo, profile, action, statusLoading } = useApp()
  const key = repo && github && profile ? JSON.stringify([repo.root, github, profile.branch, profile.workflow]) : null
  const syncKey = JSON.stringify([repo?.published, repo?.publishedAt, repo?.fetched?.timestamp])
  const deadline = useRef(0)
  const deployment = useLoad(key, async () => ({
    record: await repository<Deployment>(repo!.root, 'deployment'), syncKey,
  }), syncKey)
  const { data, error, loading, reload } = deployment
  const record = data?.record
  const active = record?.state === 'waiting' || record?.state === 'running'

  useEffect(() => { deadline.current = Date.now() + pollWindow }, [key, syncKey])
  useEffect(() => {
    if (!active || loading || Date.now() + pollDelay > deadline.current) return
    const timer = window.setTimeout(reload, pollDelay)
    return () => window.clearTimeout(timer)
  }, [active, loading, data, error, reload])

  const [now, setNow] = useState(Date.now)
  const running = record?.state === 'running'
  useEffect(() => {
    if (!record) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), running ? 1000 : 15_000)
    return () => window.clearInterval(timer)
  }, [record, running])

  const historical = !!record && (!!error || data.syncKey !== syncKey)
  const url = record?.url
  const linkLabel = record?.state === 'failed' && record.detail ? '查看失败日志'
    : url?.includes('/actions/workflows/') ? '工作流列表' : '工作流详情'
  return <section className="workspace-card deployment-card">
    <div className="section-top">
      <h2>网站部署</h2>
      {github && <IconButton label="刷新部署状态" disabled={loading || !key} onClick={() => {
        deadline.current = Date.now() + pollWindow
        reload()
      }}><RefreshCw size={15} className={loading ? 'spin' : undefined} /></IconButton>}
    </div>
    <div className="deployment-details" aria-busy={loading}>
      {record ? <DeploymentDetails record={record} now={now} historical={historical} error={error} /> : <>
        <strong className={error ? 'text-error' : 'muted'} title={error}>
          {error ? '部署状态获取失败' : loading || statusLoading ? '正在查询部署状态…'
            : github ? '等待仓库配置' : '请配置 GitHub 发布远端'}
        </strong>
        {error && <p className="muted truncate" title={error}>{error}</p>}
      </>}
    </div>
    <div className="workspace-card-footer">
      {url && <Button variant="plain" title={record?.detail ?? undefined} disabled={!!action.pending}
        onClick={() => void action.run('打开浏览器', () => request('openUrl', { url }))}>
        {linkLabel}<ArrowUpRight size={14} />
      </Button>}
    </div>
  </section>
}

function DeploymentDetails({ record, now, historical, error }: {
  record: Deployment; now: number; historical: boolean; error?: string
}) {
  const { label, icon: Icon, tone } = states[record.state]
  const completed = record.completedAt
  const started = record.startedAt
  const running = record.state === 'running'
  const duration = started && (completed || running) ? elapsed(started, completed ? Date.parse(completed) : now) : undefined
  const relative = completed ? relativeTime(completed, now)
    : running && duration ? `已运行 ${duration}`
      : record.state === 'waiting' && record.pushedAt && Date.parse(record.pushedAt) + 60_000 > now ? '刚刚推送' : undefined
  const timestamp = completed || (running ? started : null)
  const timing = timestamp
    ? `${running ? '开始于 ' : ''}${absoluteTime(timestamp, now)}${completed && duration ? ` · 工作流耗时 ${duration}` : ''}`
    : record.state === 'waiting' ? '等待 GitHub Actions 启动' : undefined
  const summary = firstLine(record.message)

  return <>
    <div className="deployment-state">
      <strong className={historical ? 'muted' : tone} role="status" title={record.detail ?? record.conclusion ?? undefined}>
        {Icon && <Icon size={14} aria-hidden className={running && !historical ? 'spin' : undefined} />}{label}
      </strong>
      <span className="muted truncate" title={error}>{historical ? (error ? '查询失败 · 上次记录' : '正在查询 · 上次记录') : relative}</span>
    </div>
    <div className="muted truncate">
      {timestamp ? <time dateTime={timestamp} title={new Date(timestamp).toLocaleString()}>{timing}</time> : timing}
    </div>
    <div className="deployment-commit">
      <code className="muted" title={record.sha}>{record.sha.slice(0, 8)}</code>
      {summary && <>
        <span className="muted" aria-hidden>·</span>
        <Tooltip.Root>
          <Tooltip.Trigger asChild><span className="truncate" tabIndex={0}>{summary}</span></Tooltip.Trigger>
          <Tooltip.Portal><Tooltip.Content className="tooltip deployment-message-tooltip" sideOffset={6} collisionPadding={8}>
            {record.message}
          </Tooltip.Content></Tooltip.Portal>
        </Tooltip.Root>
      </>}
    </div>
  </>
}
