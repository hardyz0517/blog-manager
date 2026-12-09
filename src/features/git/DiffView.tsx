import { memo, useMemo } from 'react'
import { Diff, Hunk, markEdits, parseDiff, tokenize } from 'react-diff-view'
import { Empty, Message, Pending, Segments } from '../../components/ui'
import { ScrollArea } from '../../components/ui/ScrollArea'
import { useLoad } from '../../hooks/useAsync'
import { baseName, repository, type Change, type Layer, type Patch } from '../../services/api'
import { changeLayer, indexChanged } from './changes'

const modes = [{ id: 'unified', label: '统一' }, { id: 'split', label: '分栏' }] as const
const labels: Record<Layer, string> = { index: '已暂存', worktree: '未暂存', untracked: '未跟踪' }
const states: Record<string, string> = { A: '新增', M: '修改', D: '删除', R: '重命名', C: '复制', T: '类型变化', U: '冲突', '?': '未跟踪' }

export function FileLabel({ file, layer }: { file: Change; layer: Layer }) {
  const code = file.conflict ? 'U' : layer === 'worktree' ? file.worktree : file.index
  const path = file.oldPath && ['R', 'C'].includes(code) ? `${file.oldPath} → ${file.path}` : file.path
  return <><span className={`file-code ${file.conflict || code === 'D' ? 'text-error' : ''}`} title={file.conflict ? '冲突' : states[code] ?? '有更改'}>{code}</span>
    <span className="file-label"><strong title={baseName(file.path)}>{baseName(file.path)}</strong><small title={path}>{path}</small></span>
  </>
}

export function LineStats({ stats }: { stats: Change['staged'] }) {
  if (!stats || (!stats.added && !stats.deleted)) return null
  return <span className="line-stats">
    {!!stats.added && <span className="text-success">+{stats.added}</span>}
    {!!stats.deleted && <span className="text-error">−{stats.deleted}</span>}
  </span>
}

export const DiffView = memo(function DiffView({ root, file, revision = 0, commit, layer = 'index', onLayer, mode, onMode }: {
  root: string; file: Change; revision?: number; commit?: string
  layer?: Layer; onLayer?: (layer: Layer) => void
  mode: 'unified' | 'split'; onMode: (value: 'unified' | 'split') => void
}) {
  const oldPath = layer === 'untracked' || layer === 'worktree' && !['R', 'C'].includes(file.worktree) ? null : file.oldPath
  const key = JSON.stringify([root, file.path, oldPath, layer, commit])
  const patch = useLoad(key, () => repository<Patch>(root, 'diff', { path: file.path, oldPath, layer, commit }), revision)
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
  const hasHunks = parsed.files.some(({ file }) => file.hunks.length > 0)
  const hasImages = patch.data?.before || patch.data?.after
  const available: Layer[] = indexChanged(file) ? ['index'] : []
  const workingLayer = changeLayer(file)
  if (workingLayer) available.push(workingLayer)

  return <div className="diff-view">
    <header className="pane-top">
      <div className="truncate"><strong title={baseName(file.path)}>{baseName(file.path)}</strong><small title={file.path}>{file.path}</small></div>
      {(!onLayer || hasHunks) && <Segments choices={modes} value={mode} label="Diff 布局" onChange={onMode} />}
    </header>
    {onLayer && <div className="diff-layers">
      {available.length > 1 ? <Segments label="差异范围" choices={available.map(id => ({ id, label: labels[id] }))} value={layer} onChange={onLayer} /> : <strong>{labels[layer]}</strong>}
      <span className="muted">{{ index: 'HEAD → Index', worktree: 'Index → Working Tree', untracked: '新增文件' }[layer]}</span></div>}
    <ScrollArea className="diff-scroll" label="文件差异" horizontal>
      <Message>{patch.error}</Message>
      {patch.loading && !patch.data ? <Pending label="加载文件差异…" /> : patch.data?.notice ? <>
        {(!onLayer || !hasImages) && <Empty title={patch.data.notice} />}
        {hasImages && <div className="image-diff">
          {patch.data.before && <figure><figcaption>修改前</figcaption><img src={patch.data.before} alt="修改前的图片" /></figure>}
          {patch.data.after && <figure><figcaption>修改后</figcaption><img src={patch.data.after} alt="修改后的图片" /></figure>}
        </div>}
      </> : parsed.error ? <><Message>差异格式无法解析，以下为 Git 原始输出。</Message><pre className="log">{patch.data?.text}</pre></> :
        hasHunks ? parsed.files.map(({ file: diff, tokens }, i) =>
          <Diff key={i} viewType={mode} diffType={diff.type} hunks={diff.hunks} tokens={tokens}>
            {hunks => hunks.map(hunk => <Hunk key={hunk.content} hunk={hunk} />)}
          </Diff>
        ) : !patch.error && <Empty title="没有文本行变化">{patch.data?.text && <code className="diff-meta">{patch.data.text}</code>}</Empty>}
    </ScrollArea>
  </div>
})
