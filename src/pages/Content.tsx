import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, Copy, FileImage, FilePenLine, FilePlus2, FileText, Folder, FolderOpen, FolderPlus, Plus, Search, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, Field, IconButton, Message, Modal, Segments, Skeleton, Split } from '../components/ui'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { ScrollArea } from '../components/ui/ScrollArea'
import { ActionMenu, ContextActionMenu, type MenuItem } from '../components/ui/Menu'
import { CreateContent } from '../features/content/CreateContent'
import { ImagesDialog } from '../features/content/ImagesDialog'
import { MetadataDialog } from '../features/content/MetadataDialog'
import { filterEntries } from '../features/content/metadata'
import { useAction, useLoad } from '../hooks/useAsync'
import { baseName, displayPath, kindLabel, repository, when, type Catalog, type Kind } from '../services/api'

const tabs = [{ id: 'blog', label: 'Blog' }, { id: 'docs', label: 'Docs' }, { id: 'moments', label: 'Moments' }] as const
type Removal = { type: 'file'; path: string; revision: string } | { type: 'directory'; path: string }

function parentPath(path: string) { return path.substring(0, path.lastIndexOf('/')) }

export function Content() {
  const { repo, location } = useApp()
  const kind = location.kind ?? 'blog'
  if (!repo) return null
  return <Library key={`${repo.root}:${kind}`} root={repo.root} kind={kind} />
}

function Library({ root, kind }: { root: string; kind: Kind }) {
  const { location, go, create, profile, revision, reload, action } = useApp()
  const [search, setSearch] = useState('')
  const [directory, setDirectory] = useState('')
  const [openDirectories, setOpenDirectories] = useState<Record<string, boolean>>({})
  const [images, setImages] = useState(false)
  const [newFolder, setNewFolder] = useState<string>()
  const [newFile, setNewFile] = useState<string>()
  const [removing, setRemoving] = useState<Removal>()
  const [editing, setEditing] = useState<string>()
  const catalog = useLoad(`${root}:${kind}`, () => repository<Catalog>(root, 'catalog', { kind }), revision)
  const base = catalog.data?.directory ?? profile?.[kind].directory ?? kind
  const directories = catalog.data?.directories
  const available = useMemo(() => catalog.data ? filterEntries(catalog.data.entries, directory, search, catalog.data.tags) : [], [catalog.data, directory, search])
  const tree = useMemo(() => buildTree(base, directories ?? []), [base, directories])

  const entry = catalog.data?.entries.find(item => item.path === (editing ?? location.path))

  function selectDirectory(path: string) {
    setDirectory(path)
    setOpenDirectories(current => {
      const next = { ...current, [base]: true }
      for (let ancestor = path; ancestor.startsWith(base + '/'); ancestor = parentPath(ancestor)) {
        next[ancestor] = true
      }
      return next
    })
  }

  function pathActions(path: string): MenuItem[] {
    return [
      { label: '复制路径', icon: <Copy size={15} />, onSelect: () => void action.run('复制路径', () => {
        const absolute = `${displayPath(root).replace(/\\$/, '')}\\${path.replaceAll('/', '\\')}`
        return navigator.clipboard.writeText(absolute)
      }, '已复制路径') },
      { label: '在文件资源管理器中显示', icon: <FolderOpen size={15} />,
        onSelect: () => void action.run('在文件资源管理器中显示', () => repository(root, 'reveal', { path })) },
    ]
  }

  function folderActions(path: string): MenuItem[] {
    const isRoot = path === base
    return [
      { label: '新建文件夹', icon: <FolderPlus size={15} />, disabled: !profile || kind === 'moments', onSelect: () => setNewFolder(path) },
      { label: '新建文件', icon: <FilePlus2 size={15} />, disabled: !profile || (kind === 'moments' && !isRoot), onSelect: () => setNewFile(path) },
      ...pathActions(path),
      { label: '删除', icon: <Trash2 size={15} />, destructive: true, disabled: isRoot, onSelect: () => setRemoving({ type: 'directory', path }) },
    ]
  }

  function fileActions(path: string): MenuItem[] {
    return [
      { label: '在编辑器中打开', icon: <FilePenLine size={15} />, onSelect: () => void action.run('打开编辑器', () => repository(root, 'openEditor', { path })) },
      ...pathActions(path),
      { label: '删除', icon: <Trash2 size={15} />, destructive: true, disabled: !!action.pending,
        onSelect: () => void action.run('检查文件', async () => {
          const revision = await repository<string>(root, 'contentRevision', { path })
          setRemoving({ type: 'file', path, revision })
        }) },
    ]
  }

  return <div className="page pane-page content-page">
    <div className="toolbar content-toolbar">
      <Segments choices={tabs} label="内容类型" value={kind} onChange={kind => go({ page: 'content', kind })} />
      <label className="search"><Search size={16} /><input aria-label="搜索内容" placeholder="搜索标题、路径、标签" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="actions">
        <Button disabled={!profile} onClick={() => setImages(true)}><FileImage size={16} />导入图片</Button>
        <Button variant="primary" disabled={!profile} onClick={() => create(kind)}><Plus size={17} />新建{kindLabel[kind]}</Button>
      </div>
    </div>
    <Message>{catalog.error}</Message>
    <Split label="调整内容目录宽度" initial={224}
      left={<section className="tree-pane">
        <header className="pane-top"><strong>目录</strong>{kind !== 'moments' && <IconButton label="新建文件夹" disabled={!profile} onClick={() => setNewFolder(directory || base)}><FolderPlus size={16} /></IconButton>}</header>
        <ScrollArea label="内容目录"><Tree node={tree} root selected={directory || base} select={selectDirectory}
          openDirectories={openDirectories} setExpanded={(path, open) => setOpenDirectories(current => ({ ...current, [path]: open }))} actions={folderActions} /></ScrollArea>
      </section>}
      right={<section className="content-list">
        <header className="pane-top"><strong title={directory || base}>{directory || base}</strong><span className="muted">{available.length} 个文件</span></header>
        <ScrollArea label="内容列表">{catalog.loading && !catalog.data ? <Skeleton label="加载内容列表" /> :
          available.length === 0 ? <Empty title={search ? '没有匹配的内容' : '此目录暂无内容'} /> :
          available.map(item => {
            const items = fileActions(item.path)
            return <ContextActionMenu key={item.path} items={items}><div className="content-row">
              <button className="content-open" onClick={() => setEditing(item.path)}>
                <FileText size={16} />
                <span><strong title={item.title}>{item.title}</strong><small title={[item.path, ...item.labels].join(' · ')}>{item.path}{item.labels.length ? ` · ${item.labels.map(tag => catalog.data?.tags[tag] ?? tag).join('、')}` : ''}</small></span>
                {item.malformed && <span className="text-error">元数据异常</span>}
                {item.draft && <span className="badge">草稿</span>}
                <time>{when(item.updated)}</time>
              </button>
              <ActionMenu label={`${item.title} 的文件操作`} items={items} />
            </div></ContextActionMenu>
          })}</ScrollArea>
      </section>} />
    {newFolder && <FolderDialog root={root} kind={kind} base={base} directory={newFolder} onClose={() => setNewFolder(undefined)} onCreated={path => {
      setNewFolder(undefined)
      selectDirectory(path)
      reload()
    }} />}
    {newFile && <CreateContent kind={kind} category={newFile === base ? '' : newFile.slice(base.length + 1)}
      onClose={() => setNewFile(undefined)} onCreated={path => selectDirectory(parentPath(path))} />}
    {removing && <RemoveDialog root={root} kind={kind} target={removing} onClose={() => setRemoving(undefined)} onRemoved={() => {
      if (removing.type === 'directory' && (directory === removing.path || directory.startsWith(removing.path + '/'))) {
        selectDirectory(parentPath(removing.path))
      }
      setRemoving(undefined)
      reload()
    }} />}
    {images && <ImagesDialog kind={kind} onClose={() => setImages(false)} />}
    {entry && <MetadataDialog key={entry.path} entry={entry} kind={kind} onClose={() => {
      setEditing(undefined)
      if (location.path) go({ page: 'content', kind })
    }} />}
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
