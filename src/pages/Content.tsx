import { ChevronDown, ChevronRight, FileImage, FileText, Folder, FolderPlus, Plus, RefreshCw, Search } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, Field, IconButton, Message, Modal, Pending, Segments } from '../components/ui'
import { ImagesDialog } from '../features/content/ImagesDialog'
import { MetadataDialog } from '../features/content/MetadataDialog'
import { filterEntries } from '../features/content/metadata'
import { useAction, useLoad } from '../hooks/useAsync'
import { baseName, kindLabel, repository, when, type Catalog, type Entry, type Kind } from '../services/api'

const tabs = [{ id: 'blog', label: 'Blog' }, { id: 'docs', label: 'Docs' }, { id: 'moments', label: 'Moments' }] as const

export function Content() {
  const { repo, location } = useApp()
  const kind = location.kind ?? 'blog'
  if (!repo) return null
  return <Library key={`${repo.root}:${kind}`} root={repo.root} kind={kind} />
}

function Library({ root, kind }: { root: string; kind: Kind }) {
  const { location, go, create, profile, revision, reload } = useApp()
  const [search, setSearch] = useState('')
  const [directory, setDirectory] = useState('')
  const [images, setImages] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Entry>()
  const catalog = useLoad(`${root}:${kind}:${revision}`, () => repository<Catalog>(root, 'catalog', { kind }))
  const base = profile?.[kind].directory ?? kind
  const directories = catalog.data?.directories ?? []
  const available = useMemo(() => catalog.data ? filterEntries(catalog.data.entries, directory, search, catalog.data.tags) : [], [catalog.data, directory, search])
  const tree = useMemo(() => buildTree(base, directories), [base, directories])

  useEffect(() => {
    if (!location.path || !catalog.data) return
    const entry = catalog.data.entries.find(item => item.path === location.path)
    if (entry) setEditing(entry)
    go({ page: 'content', kind })
  }, [location.path, catalog.data])

  return <div className="page pane-page">
    <header className="page-header">
      <div><h1>内容</h1><p>{kindLabel[kind]}<span className="header-dot">·</span>{catalog.data?.entries.length ?? '—'} 个文件</p></div>
      <div className="actions">
        <IconButton label="刷新内容" onClick={reload}><RefreshCw size={17} /></IconButton>
        <Button disabled={!profile} onClick={() => setImages(true)}><FileImage size={16} />导入图片</Button>
        <Button variant="primary" disabled={!profile} onClick={() => create(kind)}><Plus size={17} />新建{kindLabel[kind]}</Button>
      </div>
    </header>
    <div className="toolbar">
      <Segments choices={tabs} label="内容类型" value={kind} onChange={kind => go({ page: 'content', kind })} />
      <label className="search"><Search size={16} /><input aria-label="搜索内容" placeholder="搜索标题、路径、标签" value={search} onChange={event => setSearch(event.target.value)} /></label>
    </div>
    <Message>{catalog.error}</Message>
    <div className="content-grid">
      <section className="surface tree-pane">
        <header className="pane-top"><strong>目录</strong>{kind !== 'moments' && <IconButton label="新建分类" disabled={!profile} onClick={() => setAdding(true)}><FolderPlus size={16} /></IconButton>}</header>
        <Tree node={tree} selected={directory || base} select={setDirectory} root />
      </section>
      <section className="surface content-list">
        <header className="pane-top"><strong>{directory || base}</strong><span className="muted">{available.length} 个文件</span></header>
        {catalog.loading ? <Pending /> : available.length === 0 ? <Empty title={search ? '没有匹配的内容' : '此目录暂无内容'} /> :
          available.map(item => <button key={item.path} className="content-row" onClick={() => setEditing(item)}>
            <FileText size={17} />
            <span><strong>{item.title}</strong><small>{item.path}</small></span>
            {item.malformed && <span className="text-error">元数据异常</span>}
            {item.draft && <span className="badge">草稿</span>}
            <time>{when(item.updated)}</time><ChevronRight size={15} />
          </button>)}
      </section>
    </div>
    {adding && <CategoryDialog root={root} kind={kind} base={base} directory={directory} onClose={() => setAdding(false)} onCreated={name => {
      setAdding(false); setDirectory(`${base}/${name}`); reload()
    }} />}
    {images && <ImagesDialog kind={kind} onClose={() => setImages(false)} />}
    {editing && <MetadataDialog key={editing.path} entry={editing} kind={kind} onClose={() => setEditing(undefined)} />}
  </div>
}

type Directory = { name: string; path: string; children: Directory[] }

function buildTree(base: string, paths: string[]): Directory {
  const root: Directory = { name: baseName(base), path: base, children: [] }
  const nodes = new Map([[base, root]])
  for (const path of paths) {
    const node = { name: baseName(path), path, children: [] }
    nodes.set(path, node)
    nodes.get(path.slice(0, path.lastIndexOf('/')))?.children.push(node)
  }
  return root
}

function Tree({ node, selected, select, root = false }: { node: Directory; selected: string; select: (value: string) => void; root?: boolean }) {
  const [expand, expanded] = useState(root || selected.startsWith(node.path + '/'))
  return <div className={root ? 'tree-root' : 'tree-node'}>
    <div className={`tree-item ${selected === node.path ? 'selected' : ''}`}>
      {!!node.children.length && <IconButton label={expand ? `折叠 ${node.name}` : `展开 ${node.name}`} aria-expanded={expand} onClick={() => expanded(!expand)}>
        {expand ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </IconButton>}
      <button className="tree-name" title={node.path} onClick={() => { select(node.path); if (node.children.length) expanded(true) }}><Folder size={15} />{node.name}</button>
    </div>
    {expand && node.children.map(child => <Tree key={child.path} node={child} selected={selected} select={select} />)}
  </div>
}

function CategoryDialog({ root, kind, base, directory, onClose, onCreated }: {
  root: string; kind: Kind; base: string; directory: string; onClose: () => void; onCreated: (name: string) => void
}) {
  const local = useAction()
  const [name, setName] = useState('')
  const prefix = directory.startsWith(base + '/') ? directory.slice(base.length + 1) + '/' : ''
  return <Modal title="新建分类" description={`位置 · ${directory || base}`} onClose={onClose}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault()
      void local.run('创建分类', async () => {
        const path = `${prefix}${name.trim()}`
        await repository(root, 'createCategory', { kind, name: path })
        onCreated(path)
      })
    }}>
      <Field label="目录名"><input autoFocus value={name} onChange={event => setName(event.target.value)} /></Field>
      <Message>{local.error}</Message>
      <footer className="modal-actions"><Button onClick={onClose}>取消</Button><Button type="submit" variant="primary" disabled={!name.trim() || !!local.pending}>创建目录</Button></footer>
    </form>
  </Modal>
}
