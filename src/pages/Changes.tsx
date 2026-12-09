import { ArrowDownToLine, ArrowRight, Check, GitCommitHorizontal, ListChecks, Send } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, Field, Message, Modal, Pending, Skeleton, Split } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { DiffView, FileLabel, staged } from '../features/git/DiffView'
import { baseName, errorText, repository, type Change, type Review, type Status } from '../services/api'

type ReviewData = { review: Review; files: Change[] }

export function Changes() {
  const { repo } = useApp()
  if (!repo) return null
  return <ChangesPane key={repo.root} root={repo.root} />
}

function ChangesPane({ root }: { root: string }) {
  const { status, statusLoading, statusError, replaceStatus, refreshStatus, action, reload, revision, events, go } = useApp()
  const [selected, select] = useState<string>()
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const [review, setReview] = useState<ReviewData>()
  const [message, setMessage] = useState('')
  const [committed, setCommitted] = useState<string>()
  const [pendingStage, setPendingStage] = useState<{ path: string; checked: boolean }>()
  const [diffRevisions, setDiffRevisions] = useState(new Map<string, number>())
  const list = status?.changes ?? []
  const file = list.find(file => file.path === selected) ?? list[0]
  const stagedFiles = list.filter(staged)
  const groups = [
    { title: '已暂存', files: stagedFiles },
    { title: '未暂存', files: list.filter(item => !staged(item) && item.index !== '?') },
    { title: '未跟踪', files: list.filter(item => item.index === '?') },
  ]
  const blocked = !!status?.operation || list.some(file => file.conflict)
  const busy = !!action.pending

  async function stage(file: Change, include: boolean) {
    const paths = file.oldPath ? [file.path, file.oldPath] : [file.path]
    await action.run(include ? '暂存文件' : '取消暂存', async () => {
      setPendingStage({ path: file.path, checked: include })
      try {
        const next = await repository<Status>(root, 'stage', { paths, staged: include })
        replaceStatus(next)
      } catch (error) {
        // The index write may have succeeded before the status read failed.
        refreshStatus()
        throw error
      } finally {
        setDiffRevisions(previous => {
          const nextRevisions = new Map(previous)
          for (const path of paths) nextRevisions.set(path, (previous.get(path) ?? 0) + 1)
          return nextRevisions
        })
        setPendingStage(undefined)
      }
    })
  }

  async function check() {
    const value = await action.run('生成发布检查', () => repository<ReviewData>(root, 'review'))
    if (value) setReview(value)
  }

  async function submit(publish: boolean) {
    if (!review) return
    events.reset('git')
    const outcome = await action.run(publish ? '检查并推送' : '创建提交', async () => {
      if (publish) {
        const remote = await repository<Status>(root, 'fetch')
        if (remote.behind) throw new Error('远端有待拉取的提交，请先同步发布分支。')
      }
      const commit = await repository<string>(root, 'commit', { review: review.review, message })
      setCommitted(commit)
      setReview(undefined)
      setMessage('')
      if (publish) {
        try { await repository(root, 'pushReviewed', { sha: commit }) }
        catch (error) { throw new Error(`本地提交 ${commit.slice(0, 8)} 已创建。推送失败，可点击「重试推送」。\n${errorText(error)}`, { cause: error }) }
      }
      return commit
    }, publish ? '已推送。可在工作台查看对应提交的部署状态。' : '本地提交已创建。')
    if (outcome && publish) setCommitted(undefined)
    reload()
  }

  async function push() {
    events.reset('git')
    const result = await action.run('推送提交', () => repository<{ sha: string }>(root, 'push'),
      '已推送。可在工作台查看对应提交的部署状态。')
    if (result) setCommitted(undefined)
    reload()
  }

  return <div className="page pane-page">
    <div className="toolbar changes-toolbar">
      <span className="muted">{list.length} 个文件 · {stagedFiles.length} 个已暂存</span>
      <div className="actions">
        <Button disabled={busy || blocked || !status?.head || !status.remoteUrl} onClick={() => void push()}><Send size={15} />{committed ? '重试推送' : '推送提交'}</Button>
        <Button variant="primary" disabled={busy || blocked || stagedFiles.length === 0} onClick={() => void check()}><ListChecks size={16} />检查提交</Button>
      </div>
    </div>
    {blocked && <Message>仓库有冲突或 Git 操作正在进行，请先在外部 Git 客户端处理。</Message>}
    <Message>{statusError}</Message>
    <Split label="调整文件列表宽度"
      left={<div className="pane-list">
        <header className="pane-top"><strong>修改文件</strong><span className="muted" role="status">
          {pendingStage ? (pendingStage.checked ? '正在暂存…' : '正在取消暂存…') : '勾选暂存'}
        </span></header>
        <ScrollArea label="修改文件">
        {statusLoading && !status ? <Skeleton label="加载 Git 更改" rows={4} /> : list.length === 0 ? <Empty title="工作区没有更改" /> : groups.filter(group => group.files.length).map(group =>
          <section className="change-group" key={group.title}>
          <h3>{group.title}<span>{group.files.length}</span></h3>
          {group.files.map(item =>
          <div key={item.path} className={`change-row ${file?.path === item.path ? 'selected' : ''}`}>
            <input type="checkbox" aria-label={`暂存 ${item.path}`}
              checked={pendingStage?.path === item.path ? pendingStage.checked : staged(item)} disabled={busy || blocked}
              onChange={event => void stage(item, event.target.checked)} />
            <button onClick={() => select(item.path)}><FileLabel file={item} />{staged(item) && item.worktree !== '.' && <span className="mixed" title="另有未暂存更改" />}</button>
          </div>)}</section>
        )}
        </ScrollArea>
        <div className="pane-list-footer">
          <span className="muted">发布目标</span><strong>{status?.publishBranch ?? '—'}</strong>
          <span className="muted">{status?.lastFetch ? `待拉取 ${status.behind ?? '—'} · 待推送 ${status.ahead ?? '—'}` : '尚未 Fetch'}</span>
          <Button variant="plain" disabled={busy || !status?.remoteUrl} onClick={async () => {
            events.reset('git')
            await action.run('获取远端状态', () => repository(root, 'fetch'), '已更新远端状态')
            reload()
          }}><ArrowDownToLine size={14} />Fetch</Button>
        </div>
      </div>}
      right={<div className="diff-surface">
        {file ? <DiffView key={file.path} root={root} file={file} revision={revision + (diffRevisions.get(file.path) ?? 0)} mode={mode} onMode={setMode} /> :
          <Empty title="没有可查看的差异" action={<Button variant="plain" onClick={() => go({ page: 'content' })}>查看内容<ArrowRight size={14} /></Button>} />}
      </div>} />
    {review && <ReviewDialog root={root} data={review} message={message} setMessage={setMessage} mode={mode} setMode={setMode}
      onClose={() => { if (!busy) setReview(undefined) }} onSubmit={submit} />}
  </div>
}

function ReviewDialog({ root, data, message, setMessage, mode, setMode, onClose, onSubmit }: {
  root: string; data: ReviewData; message: string; setMessage: (value: string) => void
  mode: 'unified' | 'split'; setMode: (value: 'unified' | 'split') => void; onClose: () => void; onSubmit: (publish: boolean) => Promise<void>
}) {
  const { status, action, events } = useApp()
  const [path, setPath] = useState(data.files[0]?.path)
  const file = data.files.find(file => path === file.path)
  const ready = !!message.trim() && !action.pending
  return <Modal wide title="检查并发布" description={`${data.files.length} 个已暂存文件 · ${status?.publishBranch ?? data.review.branch}`} onClose={onClose}>
    <div className="review-meta"><Check size={15} />{status?.lastFetch ? `最近 Fetch 时，待拉取 ${status.behind ?? '—'} · 待推送 ${status.ahead ?? '—'}` : '尚未 Fetch，推送前会检查远端'}</div>
    <Message>{action.error}</Message>
    {action.pending && <Pending label={events.progress.git?.detail ?? action.pending} />}
    <div className="review-split"><Split label="调整提交检查列表宽度" initial={245}
      left={<div className="review-list"><ScrollArea label="待提交文件">{data.files.map(item => <button key={item.path} className={`history-row ${item.path === path ? 'selected' : ''}`} onClick={() => setPath(item.path)}>
        <FileLabel file={item} />
      </button>)}</ScrollArea></div>}
      right={<div className="diff-surface">{file && <DiffView key={file.path} root={root} file={file} review={data.review} mode={mode} onMode={setMode} />}</div>} /></div>
    <Field label="提交说明"><textarea rows={2} value={message} onChange={event => setMessage(event.target.value)} placeholder={file ? `更新 ${baseName(file.path)}` : '描述这次修改'} /></Field>
    <footer className="modal-actions">
      <Button disabled={!!action.pending} onClick={onClose}>返回</Button>
      <Button disabled={!ready} onClick={() => void onSubmit(false)}><GitCommitHorizontal size={16} />仅提交</Button>
      <Button variant="primary" disabled={!ready || !status?.remoteUrl} onClick={() => void onSubmit(true)}><Send size={15} />提交并推送</Button>
    </footer>
  </Modal>
}
