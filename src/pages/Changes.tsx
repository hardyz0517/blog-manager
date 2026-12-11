import * as Collapsible from '@radix-ui/react-collapsible'
import { ArrowRight, ChevronRight, File, FileImage, FilePenLine, Minus, Plus } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, IconButton, Skeleton, Split } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { conflictLabels, groupChanges, type FileResource, type ResourceSelection } from '../features/git/changes'
import { CommitBox } from '../features/git/CommitBox'
import { ConflictView, type ConflictDraft } from '../features/git/ConflictView'
import { DiffView } from '../features/git/DiffView'
import { baseName, repository, type Change, type Layer } from '../services/api'

const fileStates: Record<string, { label: string; className: string }> = {
  A: { label: '新增', className: 'text-success' },
  '?': { label: '未跟踪', className: 'text-success' },
  C: { label: '复制', className: 'text-success' },
  M: { label: '修改', className: 'change-modified' },
  R: { label: '重命名', className: 'change-modified' },
  T: { label: '类型变化', className: 'change-modified' },
  D: { label: '删除', className: 'text-error' },
  '!': { label: '未合并', className: 'text-error' },
}

export function Changes() {
  const { repo } = useApp()
  if (!repo) return null
  return <ChangesPane key={repo.root} root={repo.root} />
}

function ChangesPane({ root }: { root: string }) {
  const { status, statusLoading, statusError, staging, action, diffRevision, worktreeVersions, go } = useApp()
  const [selected, select] = useState<ResourceSelection>()
  const [drafts, setDrafts] = useState(() => new Map<string, ConflictDraft>())
  const [mode, setMode] = useState<'unified' | 'split'>('unified')
  const { merge, index, working } = groupChanges(status?.changes ?? [])
  const entries = [...merge, ...index, ...working]
  const current = entries.find(entry => entry.file.path === selected?.path && entry.layer === selected.layer)
    ?? entries.find(entry => entry.file.path === selected?.path) ?? entries[0]
  const blocked = status?.operation !== 'normal' || merge.length > 0
  const canStage = !blocked && !statusError && (!action.pending || !!staging.checked)
  const currentPath = current?.file.path
  const patchRevision = current && JSON.stringify([
    diffRevision,
    current.layer === 'index' ? status?.head : worktreeVersions?.get(current.file.path.toLowerCase()),
    current.file.indexRevision,
    current.layer === 'merge' ? status?.merge?.version ?? status?.operation : null,
  ])
  const selectLayer = useCallback((layer: Layer) => { if (currentPath) select({ path: currentPath, layer }) }, [currentPath])
  function stage(changed: Change[], toIndex: boolean) {
    if (!selected && current) select({ path: current.file.path, layer: current.layer })
    staging.stage(changed, toIndex)
  }

  return <div className="page pane-page changes-page">
    <Split label="调整文件列表宽度" initial={340} minWidth={228}
      left={<div className="pane-list">
        <CommitBox root={root} stagedFiles={index.map(entry => entry.file)} conflicts={merge.length} />
        <ScrollArea label="更改文件">
          {statusLoading && !status ? <Skeleton label="加载 Git 更改" rows={4} /> : <>
            {merge.length > 0 && <ChangeGroup title="合并更改" entries={merge} current={current}
              onSelect={select} canOpen={!action.pending} root={root} />}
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
        {current?.layer === 'merge' ? <ConflictView key={current.file.path} root={root} file={current.file} revision={patchRevision} conflicts={merge.length}
          draft={drafts.get(current.file.path)} setDraft={value => setDrafts(previous => {
            const next = new Map(previous)
            if (value) next.set(current.file.path, value)
            else next.delete(current.file.path)
            return next
          })} />
          : current ? <DiffView key={current.file.path} root={root} file={current.file}
          revision={patchRevision}
          mode={mode} onMode={setMode} layer={current.layer} onLayer={selectLayer} />
          : <Empty title="没有可查看的差异" action={<Button variant="plain" onClick={() => go({ page: 'content' })}>查看内容<ArrowRight size={14} /></Button>} />}
      </div>} />
  </div>
}

function ChangeGroup({ title, entries, current, toIndex, onSelect, onStage, canStage, pending, canOpen, root }: {
  title: string; entries: FileResource[]; current?: FileResource; toIndex?: boolean; onSelect: (selection: ResourceSelection) => void
  onStage?: (files: Change[]) => void; canStage?: boolean; pending?: ReadonlyMap<string, boolean>; canOpen: boolean; root: string
}) {
  const { action } = useApp()
  const StageIcon = toIndex ? Plus : Minus
  const stageLabel = toIndex ? '加入暂存' : '取消暂存'
  const available = entries.filter(({ file }) => !file.submodule && !file.symlink && !pending?.has(file.path))
  return <Collapsible.Root className="change-group" defaultOpen>
    <div className="change-group-header">
      <h3><Collapsible.Trigger className="change-group-trigger">
        <ChevronRight size={14} aria-hidden /><span>{title}</span><span className="change-count">{entries.length}</span>
      </Collapsible.Trigger></h3>
      {onStage && <IconButton label={toIndex ? '全部加入暂存' : '全部取消暂存'} disabled={!canStage || !available.length}
        onClick={() => onStage(available.map(entry => entry.file))}><StageIcon size={15} /></IconButton>}
    </div>
    <Collapsible.Content>
      {entries.map(entry => {
        const { file, layer } = entry
        const active = current?.file.path === file.path && current.layer === layer
        const deleted = file.worktree === 'D' || (layer === 'index' && file.index === 'D')
        const code = file.conflict ? '!' : layer === 'index' ? file.index : file.worktree
        const state = fileStates[code] ?? { label: '有更改', className: 'muted' }
        const label = file.conflict ? conflictLabels[file.conflict] : state.label
        const special = file.submodule ? ' · 子模块' : file.symlink ? ' · 符号链接' : ''
        const name = baseName(file.path)
        const path = file.oldPath && ['R', 'C'].includes(code) ? `${file.oldPath} → ${file.path}` : file.path
        const stats = layer === 'index' ? file.staged : file.unstaged
        const summary = stats?.added || stats?.deleted ? ` · +${stats.added ?? 0} / −${stats.deleted ?? 0}` : ''
        const FileIcon = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(name) ? FileImage : File
        return <div key={`${layer}:${file.path}`} className={`change-row${active ? ' selected' : ''}`}>
          <button type="button" className="change-file" aria-current={active ? 'true' : undefined} aria-label={`${label} ${path}`}
            onClick={() => onSelect({ path: file.path, layer })}>
            <span className="change-file-name" title={path}><FileIcon size={14} aria-hidden /><span className="truncate">{name}</span></span>
            <span className={`file-code ${state.className}`} title={`${label}${special}${summary}`} aria-hidden>{code === 'unknown' ? '·' : code}</span>
          </button>
          <div className="change-row-actions">
            {onStage && <IconButton label={stageLabel} aria-label={`${stageLabel} ${file.path}`} disabled={!canStage || file.symlink || !!file.submodule || pending?.has(file.path)}
              onClick={() => onStage([file])}><StageIcon size={15} /></IconButton>}
            <IconButton label="在编辑器中打开" aria-label={`在编辑器中打开 ${file.path}`} disabled={!canOpen || deleted || file.symlink || !!file.submodule || file.conflict === 'DD'} onClick={() =>
              void action.run('打开编辑器', () => repository(root, 'openEditor', { path: file.path }))}><FilePenLine size={14} /></IconButton>
          </div>
        </div>
      })}
    </Collapsible.Content>
  </Collapsible.Root>
}
