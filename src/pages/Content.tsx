import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, Copy, FilePenLine, FilePlus, FileText, Folder, FolderOpen, FolderPlus, Images, ListTree, Plus, Search, Sigma, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, Field, IconButton, Message, Modal, Segments, Skeleton, Split } from '../components/ui'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { ScrollArea } from '../components/ui/ScrollArea'
import { ActionMenu, ContextActionMenu, type MenuItem } from '../components/ui/Menu'
import { CreateContent } from '../features/content/CreateContent'
import { ArticleFormulasDialog } from '../features/content/ArticleFormulasDialog'
import { ArticleImagesDialog } from '../features/content/ArticleImagesDialog'
import { MetadataDialog } from '../features/content/MetadataDialog'
import { filterEntries } from '../features/content/metadata'
import { useAction, useLoad } from '../hooks/useAsync'
import { baseName, displayPath, repository, when, type Catalog, type Kind } from '../services/api'

const tabs = [{ id: 'blog', label: 'Blog' }, { id: 'docs', label: 'Docs' }, { id: 'moments', label: 'Moments' }] as const
type Removal = { type: 'file'; path: string; revision: string } | { type: 'directory'; path: string }

function parentPath(path: string) { return path.substring(0, path.lastIndexOf('/')) }

function expandPath(path: string, current: Record<string, boolean> = {}) {
  const expanded = { ...current }
  for (let ancestor = path; ancestor; ancestor = parentPath(ancestor)) expanded[ancestor] = true
  return expanded
}

export function Content() {
  const { repo, location } = useApp()
  const kind = location.kind ?? 'blog'
  if (!repo) return null
  return <Library key={`${repo.root}:${kind}:${location.path ?? ''}`} root={repo.root} kind={kind} initialFile={location.path} />
}

function Library({ root, kind, initialFile }: { root: string; kind: Kind; initialFile?: string }) {
  const { go, create, profile, revision, reload, action } = useApp()
  const isMoments = kind === 'moments'
  const [search, setSearch] = useState('')
  const [directory, setDirectory] = useState(() => initialFile ? parentPath(initialFile) : '')
  const [selectedFile, setSelectedFile] = useState(initialFile)
  const [openDirectories, setOpenDirectories] = useState(() => expandPath(directory))
  const selectedRow = useRef<HTMLButtonElement>(null)
  const [newFolder, setNewFolder] = useState<string>()
  const [newFile, setNewFile] = useState<string>()
  const [removing, setRemoving] = useState<Removal>()
  const [editing, setEditing] = useState<string>()
  const [managingImages, setManagingImages] = useState<string>()
  const [formattingFormulas, setFormattingFormulas] = useState<string>()
  const catalog = useLoad(`${root}:${kind}`, () => repository<Catalog>(root, 'catalog', { kind }), revision)
  const base = catalog.data?.directory ?? profile?.[kind].directory ?? kind
  const directories = catalog.data?.directories
  const activeDirectory = directory && (!directories || directories.includes(directory)) ? directory : base
  const available = useMemo(() => catalog.data ? filterEntries(catalog.data.entries, activeDirectory, search, catalog.data.tags) : [], [catalog.data, activeDirectory, search])
  const tree = useMemo(() => buildTree(base, directories ?? []), [base, directories])
  const selected = available.find(item => item.path === selectedFile)
  const creationDirectory = selected?.directory ?? activeDirectory
  const entry = catalog.data?.entries.find(item => item.path === editing)

  useEffect(() => {
    if (selected?.path) selectedRow.current?.scrollIntoView({ block: 'nearest' })
  }, [selected?.path])

  function selectDirectory(path: string) {
    setDirectory(path)
    setSelectedFile(undefined)
  }

  function showDirectory(path: string) {
    selectDirectory(path)
    setOpenDirectories(current => expandPath(path, current))
  }

  function showCreatedFile(path: string) {
    setSearch('')
    showDirectory(parentPath(path))
    setSelectedFile(path)
  }

  function openEditor(path: string) {
    void action.run('打开编辑器', () => repository(root, 'openEditor', { path }))
  }

  function revealAction(path: string): MenuItem {
    return { label: '在资源管理器中定位', icon: <FolderOpen size={15} />,
      onSelect: () => void action.run('在资源管理器中定位', () => repository(root, 'reveal', { path })) }
  }

  function copyPathAction(path: string, label: string): MenuItem {
    return { label, icon: <Copy size={15} />,
      onSelect: () => void action.run(label, () => navigator.clipboard.writeText(path), '已复制路径') }
  }

  function clearFileSelection(path: string) {
    setSelectedFile(current => current === path ? undefined : current)
  }

  function folderActions(path: string): MenuItem[] {
    const isRoot = path === base
    return [
      ...(kind !== 'moments' ? [
        { label: '新建文件夹', icon: <FolderPlus size={15} />, disabled: !profile, onSelect: () => setNewFolder(path) },
        { label: '新建文件', icon: <FilePlus size={15} />, disabled: !profile, onSelect: () => setNewFile(path) },
      ] : []),
      copyPathAction(`${displayPath(root).replace(/\\$/, '')}\\${path.replaceAll('/', '\\')}`, '复制路径'),
      revealAction(path),
      { label: '删除', icon: <Trash2 size={15} />, destructive: true, disabled: isRoot, onSelect: () => setRemoving({ type: 'directory', path }) },
    ]
  }

  function fileActions(path: string): MenuItem[] {
    return [
      { label: '使用外部编辑器打开', icon: <FilePenLine size={15} />, onSelect: () => openEditor(path) },
      revealAction(path),
      copyPathAction(path, '复制文件路径'),
      ...(kind !== 'moments' ? [
        { label: '管理图片资源', icon: <Images size={15} />, separatorBefore: true, onSelect: () => {
          setSelectedFile(path)
          setManagingImages(path)
        } },
        { label: '整理公式格式', icon: <Sigma size={15} />, onSelect: () => {
          setSelectedFile(path)
          setFormattingFormulas(path)
        } },
      ] : []),
      { label: '编辑元数据', icon: <ListTree size={15} />, separatorBefore: isMoments, onSelect: () => setEditing(path) },
      { label: '删除文件', icon: <Trash2 size={15} />, separatorBefore: true, destructive: true, disabled: !!action.pending,
        onSelect: () => void action.run('检查文件', async () => {
          const revision = await repository<string>(root, 'contentRevision', { path })
          setRemoving({ type: 'file', path, revision })
        }) },
    ]
  }

  const list = <section className="content-list">
    {isMoments ? <header className="pane-top moments-list-header">
      <div><h2>全部动态</h2><small>{available.length} 条动态</small></div>
      <Button variant="primary" disabled={!profile} onClick={() => create(kind)}><Plus size={17} />新建短动态</Button>
    </header> : <header className="pane-top">
      <strong title={activeDirectory}>{activeDirectory}</strong><span className="muted">{available.length} 个文件</span>
    </header>}
    <ScrollArea label="内容列表">{catalog.loading && !catalog.data ? <Skeleton label="加载内容列表" /> :
      available.length === 0 ? <Empty title={search ? '没有匹配的内容' : isMoments ? '暂无动态' : '此目录暂无内容'} /> :
      available.map(item => {
        const items = fileActions(item.path)
        const isSelected = selected?.path === item.path
        return <ContextActionMenu key={item.path} items={items}><div className="content-row" data-selected={isSelected || undefined}>
          <button type="button" className="content-open" aria-pressed={isSelected} ref={isSelected ? selectedRow : undefined}
            onClick={() => setSelectedFile(item.path)} onDoubleClick={() => openEditor(item.path)}>
            <FileText size={16} />
            <span><strong title={item.title}>{item.title}</strong><small title={[item.path, ...item.labels].join(' · ')}>{item.path}{item.labels.length ? ` · ${item.labels.map(tag => catalog.data?.tags[tag] ?? tag).join('、')}` : ''}</small></span>
            {item.malformed && <span className="text-error">元数据异常</span>}
            {item.draft && <span className="badge">草稿</span>}
            <time>{when(item.updated)}</time>
          </button>
          <ActionMenu label={`${item.title} 的文件操作`} items={items} />
        </div></ContextActionMenu>
      })}</ScrollArea>
  </section>

  return <div className="page pane-page content-page">
    <div className="toolbar content-toolbar">
      <Segments choices={tabs} label="内容类型" value={kind} onChange={kind => go({ page: 'content', kind })} />
      <label className="search"><Search size={16} /><input aria-label="搜索内容" placeholder="搜索标题、路径、标签" value={search} onChange={event => setSearch(event.target.value)} /></label>
    </div>
    <Message>{catalog.error}</Message>
    {isMoments ? list : <Split label="调整内容目录宽度" initial={224}
      left={<section className="tree-pane">
        <header className="pane-top"><strong>目录</strong><div className="actions tree-tools">
          <IconButton label="新建文件" disabled={!catalog.data} onClick={() => setNewFile(creationDirectory)}><FilePlus size={16} /></IconButton>
          <IconButton label="新建文件夹" disabled={!catalog.data} onClick={() => setNewFolder(creationDirectory)}><FolderPlus size={16} /></IconButton>
        </div></header>
        <ScrollArea label="内容目录"><Tree node={tree} root selected={activeDirectory} select={selectDirectory}
          openDirectories={openDirectories} setExpanded={(path, open) => setOpenDirectories(current => ({ ...current, [path]: open }))} actions={folderActions} /></ScrollArea>
      </section>}
      right={list} />}
    {newFolder && <FolderDialog root={root} kind={kind} base={base} directory={newFolder} onClose={() => setNewFolder(undefined)} onCreated={path => {
      setNewFolder(undefined)
      showDirectory(path)
      reload()
    }} />}
    {newFile && <CreateContent kind={kind} category={newFile === base ? '' : newFile.slice(base.length + 1)}
      onClose={() => setNewFile(undefined)} onCreated={showCreatedFile} />}
    {removing && <RemoveDialog root={root} kind={kind} target={removing} onClose={() => setRemoving(undefined)} onRemoved={() => {
      if (removing.type === 'file') clearFileSelection(removing.path)
      else if (activeDirectory === removing.path || activeDirectory.startsWith(removing.path + '/')) showDirectory(parentPath(removing.path))
      else setSelectedFile(current => current?.startsWith(removing.path + '/') ? undefined : current)
      setRemoving(undefined)
      reload()
    }} />}
    {entry && <MetadataDialog key={entry.path} entry={entry} kind={kind} onClose={() => setEditing(undefined)} onRemoved={() => clearFileSelection(entry.path)} />}
    {managingImages && kind !== 'moments' && <ArticleImagesDialog key={managingImages} root={root} kind={kind}
      path={managingImages} onClose={() => setManagingImages(undefined)} />}
    {formattingFormulas && kind !== 'moments' && <ArticleFormulasDialog key={formattingFormulas} root={root} kind={kind}
      path={formattingFormulas} onClose={() => setFormattingFormulas(undefined)} />}
  </div>
}

type Directory = { name: string; path: string; children: Directory[] }

function buildTree(base: string, paths: string[]): Directory {
  const root: Directory = { name: baseName(base), path: base, children: [] }
  const nodes = new Map([[base, root]])
  for (const path of paths) {
    const node = { name: baseName(path), path, children: [] }
    nodes.set(path, node)
    nodes.get(parentPath(path))?.children.push(node)
  }
  return root
}

type TreeProps = {
  node: Directory; root?: boolean; selected: string; select: (path: string) => void
  openDirectories: Record<string, boolean>; setExpanded: (path: string, open: boolean) => void; actions: (path: string) => MenuItem[]
}

function Tree({ node, root = false, ...props }: TreeProps) {
  const { selected, select, openDirectories, setExpanded, actions } = props
  const expand = openDirectories[node.path] ?? root
  return <Collapsible.Root className={root ? 'tree-root' : 'tree-node'} open={expand} onOpenChange={open => setExpanded(node.path, open)}>
    <ContextActionMenu items={actions(node.path)}><div className={`tree-item ${selected === node.path ? 'selected' : ''}`}>
      {!!node.children.length && <Collapsible.Trigger asChild><IconButton className="tree-toggle" label={expand ? `折叠 ${node.name}` : `展开 ${node.name}`}>
        <ChevronRight size={13} />
      </IconButton></Collapsible.Trigger>}
      <button className="tree-name" title={node.path} aria-current={selected === node.path ? 'true' : undefined} onClick={() => select(node.path)}><Folder size={15} /><span>{node.name}</span></button>
    </div></ContextActionMenu>
    <Collapsible.Content className="disclosure-content">
      {node.children.map(child => <Tree key={child.path} node={child} {...props} />)}
    </Collapsible.Content>
  </Collapsible.Root>
}

function FolderDialog({ root, kind, base, directory, onClose, onCreated }: {
  root: string; kind: Kind; base: string; directory: string; onClose: () => void; onCreated: (path: string) => void
}) {
  const local = useAction()
  const [name, setName] = useState('')
  const prefix = directory.startsWith(base + '/') ? directory.slice(base.length + 1) + '/' : ''
  return <Modal title="新建文件夹" description={`位置 · ${directory}`} onClose={() => { if (!local.pending) onClose() }}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault()
      if (!name.trim()) return
      void local.run('创建文件夹', async () => {
        const path = await repository<string>(root, 'createCategory', { kind, name: `${prefix}${name.trim()}` })
        onCreated(path)
      })
    }}>
      <Field label="目录名"><input autoFocus value={name} onChange={event => setName(event.target.value)} /></Field>
      <Message>{local.error}</Message>
      <footer className="modal-actions"><Button disabled={!!local.pending} onClick={onClose}>取消</Button><Button type="submit" variant="primary" disabled={!name.trim() || !!local.pending}>创建目录</Button></footer>
    </form>
  </Modal>
}

function RemoveDialog({ root, kind, target, onClose, onRemoved }: {
  root: string; kind: Kind; target: Removal; onClose: () => void; onRemoved: () => void
}) {
  const local = useAction()
  const directory = target.type === 'directory'
  const { path } = target
  return <ConfirmDialog title={directory ? '删除文件夹' : '删除文件'}
    description={<>将 <strong>{path}</strong>{directory && ' 及其中的所有文件和子文件夹'}移至 Windows 回收站？</>}
    confirm="移至回收站" onClose={onClose} pending={!!local.pending} error={local.error}
    onConfirm={() => void local.run('移至回收站', async () => {
      if (target.type === 'directory') await repository(root, 'removeDirectory', { kind, path })
      else await repository(root, 'remove', { path, revision: target.revision })
      onRemoved()
    })} />
}
