import { GitCommitHorizontal, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../app/context'
import { Empty, IconButton, Message, Pending, Segments, Skeleton, Split } from '../components/ui'
import { Select } from '../components/ui/Select'
import { ScrollArea } from '../components/ui/ScrollArea'
import { DiffView } from '../features/git/DiffView'
import { useLoad } from '../hooks/useAsync'
import { repository, when, type Change, type History } from '../services/api'

const views = [{ id: 'local', label: '提交历史' }, { id: 'outgoing', label: '未推送' }, { id: 'incoming', label: '未拉取' }] as const

export function HistoryPage() {
  const { repo, revision, status, action, events, reload } = useApp()
  const [view, setView] = useState<'local' | 'outgoing' | 'incoming'>('local')
  const [selected, setSelected] = useState<string>()
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const history = useLoad(repo?.root ?? null, () => repository<History>(repo!.root, 'history'), revision)
  const list = history.data?.[view] ?? []
  const commit = list.find(item => item.hash === selected) ?? list[0]
  if (!repo) return null

  return <div className="page pane-page">
    <header className="page-header">
      <div><h1>历史</h1><p>{repo.name}{status?.lastFetch ? ` · 远端获取于 ${when(status.lastFetch)}` : ''}</p></div>
      <IconButton label="Fetch 并刷新历史" disabled={!!action.pending || !status?.remoteUrl} onClick={async () => {
        events.reset('git')
        await action.run('获取远端历史', () => repository(repo.root, 'fetch'))
        reload()
      }}><RefreshCw size={17} /></IconButton>
    </header>
    <div className="toolbar"><Segments choices={views} value={view} label="提交范围" onChange={setView} /><span className="muted">最近 100 条</span></div>
    <Message>{history.error}</Message>
    <Split label="调整提交列表宽度"
      left={<div className="pane-list"><ScrollArea label="提交列表">
        {history.loading && !history.data ? <Skeleton label="加载提交历史" rows={5} /> : list.length === 0 ? <Empty title={view !== 'local' && !status?.lastFetch ? '请先获取远端状态' : '暂无提交'} /> :
          list.map(item => <button key={item.hash} className={`history-row ${item.hash === commit?.hash ? 'selected' : ''}`} onClick={() => setSelected(item.hash)}>
            <GitCommitHorizontal size={16} /><span><strong title={item.subject}>{item.subject || '无提交说明'}</strong><small title={item.author}>{item.author} · {when(item.date)}</small></span>
            <code title={item.hash}>{item.hash.slice(0, 7)}</code>
          </button>)}
      </ScrollArea></div>}
      right={commit ? <HistoryDetail key={commit.hash} root={repo.root} hash={commit.hash} title={commit.subject} mode={mode} setMode={setMode} /> :
        <div className="diff-surface"><Empty title="选择提交查看详情" /></div>} />
  </div>
}

function HistoryDetail({ root, hash, title, mode, setMode }: {
  root: string; hash: string; title: string; mode: 'unified' | 'split'; setMode: (mode: 'unified' | 'split') => void
}) {
  const [path, setPath] = useState<string>()
  const files = useLoad(`${root}:${hash}`, () => repository<Change[]>(root, 'commitFiles', { hash }))
  const file = files.data?.find(file => file.path === path) ?? files.data?.[0]
  return <section className="history-detail">
    <header className="pane-top"><div className="truncate"><strong title={title}>{title}</strong><small><code title={hash}>{hash}</code></small></div></header>
    <Message>{files.error}</Message>
    {files.loading ? <Pending /> : files.data?.length ? <div className="history-files">
      <Select label="提交中的文件" value={file?.path ?? ''} title={file?.path} onChange={setPath} options={files.data.map(item => ({
        value: item.path, label: `${item.index} · ${item.oldPath ? `${item.oldPath} → ` : ''}${item.path}`,
      }))} /><span className="muted">{files.data.length} 个文件</span>
    </div> : <Empty title="此提交没有文件变更" />}
    {file && <DiffView key={file.path} root={root} file={file} commit={hash} mode={mode} onMode={setMode} />}
  </section>
}
