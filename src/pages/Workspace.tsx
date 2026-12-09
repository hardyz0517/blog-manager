import { ArrowDownToLine, ArrowRight, ArrowUpRight, BookOpen, FileText, FolderGit2, Plus, RefreshCw, Send, StickyNote } from 'lucide-react'
import { useApp } from '../app/context'
import { Button, Empty, IconButton, Message, Pending, Skeleton } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { SyncSummary } from '../components/shared/Status'
import { PreviewPanel } from '../features/preview/PreviewControls'
import { useEffect, useRef } from 'react'
import { useLoad } from '../hooks/useAsync'
import { githubUrl, kindLabel, kinds, repository, request, when, type Catalog, type Deployment, type Kind, type Entry } from '../services/api'

const kindItems = {
  blog: { icon: FileText, name: '写文章', description: 'Blog · MDX' },
  docs: { icon: BookOpen, name: '记笔记', description: 'Docs · Markdown' },
  moments: { icon: StickyNote, name: '发动态', description: 'Moments · Markdown' },
}
const deployLabels = { waiting: '等待构建', running: '构建 / 部署中', success: '已部署', failed: '部署失败' }

export function Workspace() {
  const { repo, status, profile, go, create, showPreview, action, events, reload, revision } = useApp()
  const catalog = useLoad(repo?.root ?? null, async () => {
    const results = await Promise.all(kinds.map(async kind => (await repository<Catalog>(repo!.root, 'catalog', { kind })).entries.map(entry => ({ kind, ...entry }))))
    return results.flat().sort((a, b) => b.updated - a.updated).slice(0, 5)
  }, revision)
  const github = githubUrl(status?.remoteUrl)
  const deployment = useLoad(repo && github ? `${repo.root}:${repo.published ?? status?.lastFetch ?? ''}` : null,
    () => repository<Deployment | null>(repo!.root, 'deployment'))
  const firstPoll = useRef(Date.now())
  useEffect(() => { firstPoll.current = Date.now() }, [repo?.root, repo?.published, status?.lastFetch])
  const activeDeployment = deployment.data?.state === 'waiting' || deployment.data?.state === 'running'
  const refreshDeployment = deployment.reload
  useEffect(() => {
    if (!activeDeployment) return
    const id = window.setInterval(() => {
      if (Date.now() - firstPoll.current < 180_000) refreshDeployment()
    }, 15_000)
    return () => window.clearInterval(id)
  }, [activeDeployment, repo?.root, refreshDeployment])

  async function sync(pull: boolean) {
    events.reset('git')
    await action.run(pull ? '拉取' : '获取远端状态', () => repository(repo!.root, pull ? 'pull' : 'fetch'), pull ? '已完成快进拉取' : '已更新远端状态')
    reload()
  }

  function open(url: string) { void action.run('打开浏览器', () => request('openUrl', { url })) }

  if (!repo) return <div className="page workspace">
    <ScrollArea label="工作台"><div className="workspace-grid"><section className="start-panel">
      <div className="start-icon"><FolderGit2 size={25} strokeWidth={1.65} /></div>
      <h2>添加博客仓库</h2>
      <p>打开已有的本地仓库，或从 GitHub 克隆。绑定后即可创建内容、检查更改和发布博客。</p>
      <Button variant="primary" onClick={() => go({ page: 'settings' })}><Plus size={17} />管理仓库</Button>
    </section></div></ScrollArea>
  </div>

  const isBusy = !!action.pending
  const conflict = status?.changes.some(change => change.conflict)
  const items: (Entry & { kind: Kind })[] = catalog.data ?? []
  const deploymentInfo = deployment.data
  const workflowUrl = deploymentInfo?.url

  return <div className="page workspace">
    <ScrollArea label="工作台">
      <div className="workspace-grid">
        <section className="workspace-card sync-panel">
          <div className="section-top">
            <div className="sync-target"><h2>同步与发布</h2><p title={status?.publishBranch}>{status?.publishBranch ?? '读取发布目标…'}</p></div>
            <div className="actions wrap">
              <IconButton label="Fetch 远端状态" disabled={isBusy || !status?.remoteUrl} onClick={() => void sync(false)}><RefreshCw size={16} /></IconButton>
              <Button disabled={isBusy || !status?.remoteUrl || !!status.operation || conflict} onClick={() => void sync(true)}><ArrowDownToLine size={16} />拉取</Button>
              <Button variant="primary" onClick={() => go({ page: 'changes' })}><Send size={15} />检查并发布</Button>
            </div>
          </div>
          <SyncSummary />
        </section>
        <section className="quick-section">
          <div className="section-top"><h2>新建内容</h2></div>
          <div className="quick-create">
            {kinds.map(kind => {
              const { icon: Icon, name, description } = kindItems[kind]
              return <button key={kind} className="workspace-card quick-tile" onClick={() => create(kind)} disabled={!profile}>
                <Icon size={17} strokeWidth={1.8} />
                <span><strong>{name}</strong><small>{description}</small></span><ArrowRight size={15} aria-hidden />
              </button>
            })}
          </div>
        </section>
        <div className="workspace-bottom">
          <section className="workspace-card recent-card">
            <div className="section-top"><h2>最近编辑</h2><Button variant="plain" onClick={() => go({ page: 'content' })}>查看全部<ArrowRight size={14} /></Button></div>
            <div className="recent-list">
              <Message>{catalog.error}</Message>
              {catalog.loading && !catalog.data ? <Skeleton label="加载最近编辑" rows={4} /> : items.length ? items.map(item => {
                const Icon = kindItems[item.kind].icon
                return <button key={item.path} className="recent-row" onClick={() => go({ page: 'content', kind: item.kind, path: item.path })}>
                  <Icon size={15} aria-hidden /><span><strong title={item.title}>{item.title}</strong><small title={item.path}>{kindLabel[item.kind]} · {item.path}</small></span><time>{when(item.updated)}</time>
                </button>
              }) : !catalog.error && <Empty title="暂无内容">新建文章、笔记或动态后，会在这里显示。</Empty>}
            </div>
          </section>
          <div className="workspace-side">
            <PreviewPanel showDetails={showPreview} />
            <section className="workspace-card deployment-card">
              <div className="section-top"><h2>网站部署</h2>{github && <IconButton label="刷新部署状态" onClick={deployment.reload}><RefreshCw size={15} /></IconButton>}</div>
              {deployment.loading && !deploymentInfo ? <Pending label="正在检查部署状态…" /> : deployment.error ? <Message>{deployment.error}</Message> : deploymentInfo
                ? <div className="deployment-details">
                  <strong className={deploymentInfo.state === 'failed' ? 'text-error' : deploymentInfo.state === 'success' ? 'text-success' : undefined}>{deployLabels[deploymentInfo.state]}</strong>
                  <code className="muted" title={deploymentInfo.sha}>{deploymentInfo.sha.slice(0, 8)}</code>
                  {deploymentInfo.detail && <p className="muted">{deploymentInfo.detail}</p>}
                </div>
                : <p className="muted">{github ? '发布后显示对应提交的部署状态。' : '请配置 GitHub 发布远端。'}</p>}
              {!deployment.error && workflowUrl && <div className="workspace-card-footer">
                <Button variant="plain" onClick={() => open(workflowUrl)}>工作流详情<ArrowUpRight size={14} /></Button>
              </div>}
            </section>
          </div>
        </div>
      </div>
    </ScrollArea>
  </div>
}
