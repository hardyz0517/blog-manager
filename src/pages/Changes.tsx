import * as Collapsible from '@radix-ui/react-collapsible'
import { ArrowRight, ChevronRight, File, FileImage, FilePenLine, Minus, Plus } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, IconButton, Skeleton, Split } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { changeLayer, indexChanged } from '../features/git/changes'
import { CommitBox } from '../features/git/CommitBox'
import { DiffView } from '../features/git/DiffView'
import { baseName, repository, type Change, type Layer } from '../services/api'

type FileChange = { file: Change; layer: Layer }
type Selection = { path: string; layer: Layer }

const fileStates: Record<string, { label: string; className: string }> = {
  A: { label: '新增', className: 'text-success' },
  '?': { label: '未跟踪', className: 'text-success' },
  C: { label: '复制', className: 'text-success' },
  M: { label: '修改', className: 'change-modified' },
  R: { label: '重命名', className: 'change-modified' },
  T: { label: '类型变化', className: 'change-modified' },
  D: { label: '删除', className: 'text-error' },
  U: { label: '冲突', className: 'text-error' },
}

export function Changes() {
  const { repo } = useApp()
  if (!repo) return null
  return <ChangesPane key={repo.root} root={repo.root} />
}

function ChangesPane({ root }: { root: string }) {
  const { status, statusLoading, statusError, staging, action, diffRevision, worktreeVersions, go } = useApp()
  const [selected, select] = useState<Selection>()
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const files = status?.changes ?? []
  const index: FileChange[] = []
  const working: FileChange[] = []
  for (const file of files) {
    if (indexChanged(file)) index.push({ file, layer: 'index' })
    const layer = changeLayer(file)
    if (layer) working.push({ file, layer })
  }
  const entries = [...index, ...working]
  const current = entries.find(entry => entry.file.path === selected?.path && entry.layer === selected.layer)
    ?? entries.find(entry => entry.file.path === selected?.path) ?? entries[0]
  const blocked = !!status?.operation || files.some(file => file.conflict)
  const canStage = !blocked && !statusError && (!action.pending || !!staging.checked)
  const currentPath = current?.file.path
  const patchRevision = current && JSON.stringify([
    diffRevision,
    current.layer === 'index' ? status?.head : worktreeVersions?.get(current.file.path.toLowerCase()),
    current.file.indexRevision,
  ])
  const selectLayer = useCallback((layer: Layer) => { if (currentPath) select({ path: currentPath, layer }) }, [currentPath])
  function stage(changed: Change[], toIndex: boolean) {
    if (!selected && current) select({ path: current.file.path, layer: current.layer })
    staging.stage(changed, toIndex)
  }

  return <div className="page pane-page changes-page">
    <Split label="调整文件列表宽度" initial={340} minWidth={228}
      left={<div className="pane-list">
        <CommitBox root={root} stagedFiles={index.map(entry => entry.file)} blocked={blocked} />
        <ScrollArea label="更改文件">
          {statusLoading && !status ? <Skeleton label="加载 Git 更改" rows={4} /> : <>
            <ChangeGroup title="已暂存的更改" entries={index} current={current} toIndex={false} onSelect={select}
              onStage={changed => stage(changed, false)} canStage={canStage}
              pending={staging.checked} canOpen={!action.pending} root={root} />
            <ChangeGroup title="未暂存的更改" entries={working} current={current} toIndex onSelect={select}
              onStage={changed => stage(changed, true)} canStage={canStage}
              pending={staging.checked} canOpen={!action.pending} root={root} />
            {!entries.length && !statusError && <Empty title="工作区没有更改" />}
          </>}
        </ScrollArea>
      </div>}
      right={<div className="diff-surface">
        {current ? <DiffView key={current.file.path} root={root} file={current.file}
          revision={patchRevision}
          mode={mode} onMode={setMode} layer={current.layer} onLayer={selectLayer} />
          : <Empty title="没有可查看的差异" action={<Button variant="plain" onClick={() => go({ page: 'content' })}>查看内容<ArrowRight size={14} /></Button>} />}
      </div>} />
  </div>
}

function ChangeGroup({ title, entries, current, toIndex, onSelect, onStage, canStage, pending, canOpen, root }: {
  title: string; entries: FileChange[]; current?: FileChange; toIndex: boolean; onSelect: (selection: Selection) => void
  onStage: (files: Change[]) => void; canStage: boolean; pending?: ReadonlyMap<string, boolean>; canOpen: boolean; root: string
}) {
  const { action } = useApp()
  const StageIcon = toIndex ? Plus : Minus
  const stageLabel = toIndex ? '加入暂存' : '取消暂存'
  const available = entries.filter(({ file }) => !pending?.has(file.path))
  return <Collapsible.Root className="change-group" defaultOpen>
    <div className="change-group-header">
      <h3><Collapsible.Trigger className="change-group-trigger">
        <ChevronRight size={14} aria-hidden /><span>{title}</span><span className="change-count">{entries.length}</span>
      </Collapsible.Trigger></h3>
      <IconButton label={toIndex ? '全部加入暂存' : '全部取消暂存'} disabled={!canStage || !available.length}
        onClick={() => onStage(available.map(entry => entry.file))}><StageIcon size={15} /></IconButton>
    </div>
    <Collapsible.Content>
      {entries.map(entry => {
        const { file, layer } = entry
        const active = current?.file.path === file.path && current.layer === layer
        const deleted = file.worktree === 'D' || (layer === 'index' && file.index === 'D')
        const code = file.conflict ? 'U' : layer === 'worktree' ? file.worktree : file.index
        const state = fileStates[code] ?? { label: '有更改', className: 'muted' }
        const name = baseName(file.path)
        const path = file.oldPath && ['R', 'C'].includes(code) ? `${file.oldPath} → ${file.path}` : file.path
        const stats = layer === 'index' ? file.staged : file.unstaged
        const summary = stats?.added || stats?.deleted ? ` · +${stats.added ?? 0} / −${stats.deleted ?? 0}` : ''
        const FileIcon = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(name) ? FileImage : File
        return <div key={file.path} className={`change-row${active ? ' selected' : ''}`}>
          <button type="button" className="change-file" aria-current={active ? 'true' : undefined} aria-label={`${state.label} ${path}`}
            onClick={() => onSelect({ path: file.path, layer })}>
            <span className="change-file-name" title={path}><FileIcon size={14} aria-hidden /><span className="truncate">{name}</span></span>
            <span className={`file-code ${state.className}`} title={`${state.label}${summary}`} aria-hidden>{code}</span>
          </button>
          <div className="change-row-actions">
            <IconButton label={stageLabel} aria-label={`${stageLabel} ${file.path}`} disabled={!canStage || pending?.has(file.path)}
              onClick={() => onStage([file])}><StageIcon size={15} /></IconButton>
            <IconButton label="在编辑器中打开" aria-label={`在编辑器中打开 ${file.path}`} disabled={!canOpen || deleted} onClick={() =>
              void action.run('打开编辑器', () => repository(root, 'openEditor', { path: file.path }))}><FilePenLine size={14} /></IconButton>
          </div>
        </div>
      })}
    </Collapsible.Content>
  </Collapsible.Root>
}
