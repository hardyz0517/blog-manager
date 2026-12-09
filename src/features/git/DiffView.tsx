import { memo, useMemo, useState } from 'react'
import { Diff, Hunk, markEdits, parseDiff, tokenize } from 'react-diff-view'
import { Empty, Message, Pending, Segments } from '../../components/ui'
import { ScrollArea } from '../../components/ui/ScrollArea'
import { useLoad } from '../../hooks/useAsync'
import { baseName, repository, type Change, type Layer, type Patch, type Review } from '../../services/api'

const modes = [{ id: 'unified', label: '统一' }, { id: 'split', label: '分栏' }] as const
const labels: Record<Layer, string> = { index: '已暂存', worktree: '未暂存', untracked: '未跟踪' }
const states: Record<string, string> = { A: '新增', M: '修改', D: '删除', R: '重命名', C: '复制', T: '类型变化', U: '冲突', '?': '未跟踪' }

export function staged(change: Change) { return change.index !== '.' && change.index !== '?' }
export function layers(change: Change): Layer[] {
  if (change.index === '?') return ['untracked']
  const result: Layer[] = []
  if (staged(change)) result.push('index')
  if (change.worktree !== '.') result.push('worktree')
  return result
}
export function statusLabel(change: Change) {
  if (change.conflict) return '冲突'
  return states[change.index === '.' ? change.worktree : change.index] ?? '有更改'
}

export function FileLabel({ file, paths = true }: { file: Change; paths?: boolean }) {
  const added = (file.staged?.added ?? 0) + (file.unstaged?.added ?? 0)
  const deleted = (file.staged?.deleted ?? 0) + (file.unstaged?.deleted ?? 0)
  return <><span className={`file-code ${file.conflict || file.index === 'D' || file.worktree === 'D' ? 'text-error' : ''}`} title={statusLabel(file)}>{file.conflict ? '!' : file.index === '.' ? file.worktree : file.index}</span>
    <span className="file-label"><strong title={file.path}>{baseName(file.path)}</strong>{paths && <small title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
      {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
    </small>}</span>
    {(added > 0 || deleted > 0) && <span className="line-stats">{added > 0 && <span className="text-success">+{added}</span>}{deleted > 0 && <span className="text-error">−{deleted}</span>}</span>}
  </>
}

export const DiffView = memo(function DiffView({ root, file, revision = 0, commit, review, mode, onMode }: {
  root: string; file: Change; revision?: number; commit?: string; review?: Review
  mode: 'unified' | 'split'; onMode: (value: 'unified' | 'split') => void
}) {
  const available = commit || review ? ['index'] as Layer[] : layers(file)
  const [chosen, setChosen] = useState<Layer>(available[0] ?? 'worktree')
  const layer = available.includes(chosen) ? chosen : available[0] ?? 'worktree'
  const oldPath = layer === 'worktree' && !['R', 'C'].includes(file.worktree) ? null : file.oldPath
  const key = JSON.stringify([root, file.path, oldPath, layer, commit ?? review?.tree])
  const patch = useLoad(key, () => repository<Patch>(root, 'diff', { path: file.path, oldPath, layer, commit, review }), revision)
  const parsed = useMemo(() => {
    if (!patch.data?.text) return { files: [], error: false }
    try {
      return { files: parseDiff(patch.data.text, { nearbySequences: 'zip' }).map(file => ({
        file, tokens: tokenize(file.hunks, { enhancers: [markEdits(file.hunks, { type: 'line' })] }),
      })), error: false }
    } catch {
      return { files: [], error: true }
    }
  }, [patch.data?.text])

  return <div className="diff-view">
    <header className="pane-top">
      <div className="truncate"><strong>{baseName(file.path)}</strong><small title={file.path}>{file.path}</small></div>
      <Segments choices={modes} value={mode} label="Diff 布局" onChange={onMode} />
    </header>
    {!commit && !review && <div className="diff-layers"><Segments label="差异范围" choices={available.map(id => ({ id, label: labels[id] }))} value={layer} onChange={setChosen} />
      <span className="muted">{{ index: 'HEAD → Index', worktree: 'Index → Working Tree', untracked: '新增文件' }[layer]}</span></div>}
    <ScrollArea className="diff-scroll" label="文件差异" horizontal>
      <Message>{patch.error}</Message>
      {patch.loading && !patch.data ? <Pending label="加载文件差异…" /> : patch.data?.notice ? <>
        <Empty title={patch.data.notice} />
        {(patch.data.before || patch.data.after) && <div className="image-diff">
          {patch.data.before && <figure><figcaption>修改前</figcaption><img src={patch.data.before} alt="修改前的图片" /></figure>}
          {patch.data.after && <figure><figcaption>修改后</figcaption><img src={patch.data.after} alt="修改后的图片" /></figure>}
        </div>}
      </> : parsed.error ? <><Message>差异格式无法解析，以下为 Git 原始输出。</Message><pre className="log">{patch.data?.text}</pre></> :
        parsed.files.some(({ file }) => file.hunks.length > 0) ? parsed.files.map(({ file: diff, tokens }, i) =>
          <Diff key={i} viewType={mode} diffType={diff.type} hunks={diff.hunks} tokens={tokens}>
            {hunks => hunks.map(hunk => <Hunk key={hunk.content} hunk={hunk} />)}
          </Diff>
        ) : !patch.error && <Empty title="没有文本行变化">{patch.data?.text && <code className="diff-meta">{patch.data.text}</code>}</Empty>}
    </ScrollArea>
  </div>
})
