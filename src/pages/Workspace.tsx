import { ArrowDownToLine, ArrowRight, ArrowUpRight, BookOpen, FileText, FolderGit2, GitBranch, Github, Globe, Monitor, Plus, RefreshCw, Send, StickyNote } from 'lucide-react'
import { useApp } from '../app/context'
import { Button, Empty, IconButton, Message, Pending, Skeleton } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { SyncSummary } from '../components/shared/Status'
import { useEffect, useRef } from 'react'
import { useLoad } from '../hooks/useAsync'
import { displayPath, githubUrl, kindLabel, kinds, repository, request, when, type Catalog, type Deployment, type Kind, type Entry } from '../services/api'

const kindItems = {
  blog: { icon: FileText, name: '写文章', description: 'Blog · MDX' },
  docs: { icon: BookOpen, name: '记笔记', description: 'Docs · Markdown' },
  moments: { icon: StickyNote, name: '发动态', description: 'Moments · Markdown' },
}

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
    <div className="page-header"><h1>工作台</h1></div>
    <ScrollArea label="工作台"><section className="start-panel">
      <div className="start-icon"><FolderGit2 size={25} strokeWidth={1.65} /></div>
      <h2>添加博客仓库</h2>
      <p>打开已有的本地仓库，或从 GitHub 克隆。绑定后即可创建内容、检查更改和发布博客。</p>
      <Button variant="primary" onClick={() => go({ page: 'settings' })}><Plus size={17} />管理仓库</Button>
    </section></ScrollArea>
  </div>

  const isBusy = !!action.pending
  const conflict = status?.changes.some(change => change.conflict)
  const items: (Entry & { kind: Kind })[] = catalog.data ?? []
  const deployLabels = { waiting: '等待构建', running: '构建 / 部署中', success: '已部署', failed: '部署失败' }

  return <div className="page workspace">
    <header className="page-header">
      <div><h1>工作台</h1><p title={displayPath(repo.root)}>{repo.name}<span className="header-dot">·</span><GitBranch size={13} />{status?.branch ?? '检查分支中'}</p></div>
      <div className="actions">
        {profile?.website && <Button variant="plain" onClick={() => open(profile.website)}><Globe size={15} />访问博客<ArrowUpRight size={13} /></Button>}
        {github && <IconButton label="打开 GitHub 仓库" onClick={() => open(github)}><Github size={18} /></IconButton>}
      </div>
    </header>
    <ScrollArea label="工作台" className="workspace-body">
    <section className="sync-panel">
      <div className="section-top"><div><h2>同步与发布</h2><p className="muted">{status?.publishBranch ?? '读取发布目标…'}</p></div>
        <div className="actions">
          <IconButton label="Fetch 远端状态" disabled={isBusy || !status?.remoteUrl} onClick={() => void sync(false)}><RefreshCw size={16} /></IconButton>
          <Button disabled={isBusy || !status?.remoteUrl || !!status.operation || conflict} onClick={() => void sync(true)}><ArrowDownToLine size={16} />拉取</Button>
          <Button variant="primary" onClick={() => go({ page: 'changes' })}><Send size={15} />检查并发布</Button>
        </div>
      </div>
      <SyncSummary />
    </section>
    <section className="workspace-section quick-section">
      <div className="section-top"><h2>新建内容</h2></div>
      <div className="quick-create">
        {kinds.map(kind => {
          const { icon: Icon, name, description } = kindItems[kind]
          return <button key={kind} className="quick-tile" onClick={() => create(kind)} disabled={!profile}>
            <Icon size={17} strokeWidth={1.8} />
            <span><strong>{name}</strong><small>{description}</small></span><ArrowRight size={15} className="tile-arrow" />
          </button>
        })}
      </div>
    </section>
    <div className="workspace-bottom">
      <section className="workspace-section">
        <div className="section-top"><h2>最近编辑</h2><Button variant="plain" onClick={() => go({ page: 'content' })}>查看全部<ArrowRight size={14} /></Button></div>
        <div className="recent-list">
          <Message>{catalog.error}</Message>
          {catalog.loading && !catalog.data ? <Skeleton label="加载最近编辑" rows={4} /> : items.length ? items.map(item =>
            <button key={item.path} className="recent-row" onClick={() => go({ page: 'content', kind: item.kind, path: item.path })}>
              <FileText size={15} /><span><strong title={item.title}>{item.title}</strong><small title={item.path}>{kindLabel[item.kind]} · {item.path}</small></span><time>{when(item.updated)}</time>
            </button>
          ) : <Empty title="暂无内容">新建文章、笔记或动态后，会在这里显示。</Empty>}
        </div>
      </section>
      <div className="workspace-section stack">
        <section className="utility-card">
          <div className="section-top"><h2>本地预览</h2><Monitor size={16} className="muted" /></div>
          <Button variant="plain" onClick={showPreview}>预览设置<ArrowRight size={14} /></Button>
        </section>
        <section className="utility-card">
          <div className="section-top"><h2>网站部署</h2>{github && <IconButton label="刷新部署状态" onClick={deployment.reload}><RefreshCw size={15} /></IconButton>}</div>
          {deployment.loading && !deployment.data ? <Pending /> : deployment.error ? <Message>{deployment.error}</Message> : deployment.data
            ? <><p className={deployment.data.state === 'failed' ? 'text-error' : deployment.data.state === 'success' ? 'text-success' : 'muted'}>{deployLabels[deployment.data.state]} · <code title={deployment.data.sha}>{deployment.data.sha.slice(0, 8)}</code></p>
              {deployment.data.detail && <p className="muted">{deployment.data.detail}</p>}
              {deployment.data.url && <Button variant="plain" onClick={() => open(deployment.data!.url!)}>工作流详情<ArrowUpRight size={14} /></Button>}</>
            : <p className="muted">{github ? '发布后显示对应提交的部署状态。' : '请配置 GitHub 发布远端。'}</p>}
        </section>
      </div>
    </div>
    </ScrollArea>
  </div>
}
