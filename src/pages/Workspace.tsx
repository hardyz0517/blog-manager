import { ArrowDownToLine, ArrowRight, BookOpen, FileText, FolderGit2, GitMerge, Plus, RefreshCw, StickyNote } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, IconButton, Message, Modal, Skeleton } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { SyncSummary } from '../components/shared/Status'
import { DeploymentCard } from '../features/deployment/DeploymentCard'
import { PreviewPanel } from '../features/preview/PreviewControls'
import { useLoad } from '../hooks/useAsync'
import { githubUrl, kindLabel, kinds, repository, when, type Catalog, type Kind, type Entry } from '../services/api'

const kindItems = {
  blog: { icon: FileText, name: '写文章' },
  docs: { icon: BookOpen, name: '记笔记' },
  moments: { icon: StickyNote, name: '发动态' },
}

type MergeReview = { root: string; head: string; tip: string; target: string; ahead: number; behind: number }

export function Workspace() {
  const { repo, status, profile, go, create, showPreview, action, events, reload, revision } = useApp()
  const [mergeReview, setMergeReview] = useState<MergeReview | null>(null)
  const catalog = useLoad(repo?.root ?? null, async () => {
    const results = await Promise.all(kinds.map(async kind => (await repository<Catalog>(repo!.root, 'catalog', { kind })).entries.map(entry => ({ kind, ...entry }))))
    return results.flat().sort((a, b) => b.updated - a.updated).slice(0, 5)
  }, revision)
  const github = githubUrl(status?.remoteUrl)

  async function sync(pull: boolean) {
    events.reset('git')
    await action.run(pull ? '拉取' : '获取远端状态', () => repository(repo!.root, pull ? 'pull' : 'fetch'), pull ? '已完成快进拉取' : '已更新远端状态')
    reload()
  }

  async function merge(review: MergeReview) {
    setMergeReview(null)
    events.reset('git')
    const result = await action.run('合并分叉', () =>
      repository<{ outcome: 'conflict' | 'merged' }>(review.root, 'mergeDiverged', { head: review.head, tip: review.tip }))
    if (result) go({ page: 'changes' })
    reload()
  }

  if (!repo) return <div className="page workspace">
    <ScrollArea label="工作台" className="workspace-empty-scroll"><div className="workspace-empty-state"><section className="start-panel">
      <div className="start-icon"><FolderGit2 size={25} strokeWidth={1.65} /></div>
      <h2>添加博客仓库</h2>
      <p>打开已有的本地仓库，或从 GitHub 克隆。绑定后即可创建内容、检查更改和发布博客。</p>
      <Button variant="primary" onClick={() => go({ page: 'settings' })}><Plus size={17} />管理仓库</Button>
    </section></div></ScrollArea>
  </div>

  const isBusy = !!action.pending
  const conflict = status?.changes.some(change => change.conflict)
  const normal = status?.operation === 'normal'
  const canSync = !isBusy && !!status?.remoteUrl && normal && !conflict && status.branch === profile?.branch
  const divergence = status?.relation === 'diverged' && status.head && status.remoteTip && status.ahead && status.behind ? {
    root: repo.root, head: status.head, tip: status.remoteTip, target: status.publishBranch, ahead: status.ahead, behind: status.behind,
  } : null
  const items: (Entry & { kind: Kind })[] = catalog.data ?? []

  return <div className="page workspace">
    <ScrollArea label="工作台">
      <div className="workspace-grid">
        <section className="workspace-card sync-panel">
          <div className="section-top">
            <div className="sync-target"><h2>同步与发布</h2><p title={status?.publishBranch}>{status?.publishBranch ?? '读取发布目标…'}</p></div>
            <div className="actions wrap">
              <IconButton label="Fetch 远端状态" disabled={isBusy || !status?.remoteUrl} onClick={() => void sync(false)}><RefreshCw size={16} /></IconButton>
              {divergence && normal && !conflict
                ? <Button disabled={!canSync || !!status?.changes.length} onClick={() => setMergeReview(divergence)}><GitMerge size={16} />合并分叉</Button>
                : <Button disabled={!canSync} onClick={() => void sync(true)}><ArrowDownToLine size={16} />拉取</Button>}
              <Button variant="primary" onClick={() => go({ page: 'changes' })}>{status?.merge ? '处理合并' : '查看更改'}<ArrowRight size={15} /></Button>
            </div>
          </div>
          <SyncSummary />
        </section>
        <section className="quick-section">
          <div className="section-top"><h2>新建内容</h2></div>
          <div className="quick-create">
            {kinds.map(kind => {
              const { icon: Icon, name } = kindItems[kind]
              return <button key={kind} className="workspace-card quick-tile" onClick={() => create(kind)} disabled={!profile}>
                <Icon size={17} strokeWidth={1.8} />
                <span><strong>{name}</strong></span><ArrowRight size={15} aria-hidden />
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
            <DeploymentCard github={github} />
          </div>
        </div>
      </div>
    </ScrollArea>
    {mergeReview?.root === repo.root && <Modal title="合并分叉"
      description={`将本地的 ${mergeReview.ahead} 个提交和 ${mergeReview.target} 的 ${mergeReview.behind} 个提交合并。`}
      onClose={() => setMergeReview(null)}
      footer={<><Button onClick={() => setMergeReview(null)}>取消</Button>
        <Button variant="primary" disabled={isBusy} onClick={() => void merge(mergeReview)}>创建合并提交</Button></>}>
      <p>原有提交会保留。合并成功后，可在「更改」中推送。如果有文件冲突，需要先解决冲突才能完成合并。</p>
    </Modal>}
  </div>
}
