import { ExternalLink, FilePlus2 } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Field, Message, Modal, Pending } from '../../components/ui'
import { SelectField } from '../../components/ui/Select'
import { useAction, useLoad } from '../../hooks/useAsync'
import { kindLabel, repository, type Catalog, type DocumentPathPreview, type Kind, type NewContent } from '../../services/api'
import { MomentComposer } from './MomentComposer'

type CreateProps = {
  kind: Kind; category?: string; onClose: () => void; onCreated?: (path: string) => void
}

export function CreateContent(props: CreateProps) {
  if (props.kind === 'moments') return <MomentComposer onClose={props.onClose} onCreated={props.onCreated} />
  return <CreateDocument {...props} />
}

function CreateDocument({ kind, category, onClose, onCreated }: CreateProps) {
  const { repo } = useApp()
  const catalog = useLoad(repo ? `${repo.root}:${kind}` : null, () => repository<Catalog>(repo!.root, 'catalog', { kind }))
  const directory = category !== undefined && catalog.data
    ? [catalog.data.directory, category].filter(Boolean).join('/') : undefined
  return <Modal title={`新建${kindLabel[kind]}`} description={directory && `创建位置 · ${directory}`}
    className="create-content-dialog" onClose={onClose}>
    <Message>{catalog.error}</Message>
    {catalog.loading && <Pending />}
    {catalog.data && <Form key={kind} kind={kind} catalog={catalog.data} initialCategory={category} onClose={onClose} onCreated={onCreated} />}
  </Modal>
}

function Form({ kind, catalog, initialCategory, onClose, onCreated }: {
  kind: Kind; catalog: Catalog; initialCategory?: string; onClose: () => void; onCreated?: (path: string) => void
}) {
  const { repo, reload, go, action, revision } = useApp()
  const local = useAction()
  const [openEditor, setOpenEditor] = useState(true)
  const [form, setForm] = useState<NewContent>(() => {
    const defaultCategory = (catalog.recentCategory != null && (!catalog.recentCategory || catalog.categories.includes(catalog.recentCategory)))
      ? catalog.recentCategory : catalog.categories.includes('life') ? 'life' : catalog.categories[0] ?? ''
    const category = initialCategory ?? (kind === 'blog' ? defaultCategory : '')
    const authors = Object.keys(catalog.authors)
    return { kind, category, title: '', description: '', stem: '', date: catalog.date, authors: authors.length ? [authors[0]] : [],
      tags: catalog.defaultTags[category] ?? [], draft: false, body: '' }
  })
  const set = <K extends keyof NewContent>(key: K, value: NewContent[K]) => setForm(form => ({ ...form, [key]: value }))
  const previewInput = { kind, category: form.category, title: form.title, stem: form.stem }
  const preview = useLoad(
    repo && form.title.trim() ? JSON.stringify([repo.root, previewInput]) : null,
    () => repository<DocumentPathPreview>(repo!.root, 'previewDocumentPath', previewInput),
    revision,
  )
  const ready = Boolean(preview.data && !preview.error && form.date.trim() && !local.pending)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!repo || !ready) return
    const path = await local.run('正在创建内容', () => repository<string>(repo.root, 'create', { input: form }))
    if (!path) return
    onClose()
    if (onCreated) onCreated(path)
    else go({ page: 'content', kind, path })
    reload()
    if (openEditor) void action.run('打开编辑器', () => repository(repo.root, 'openEditor', { path }))
  }

  return <form className="form-stack" noValidate onSubmit={event => void submit(event)}>
    <Message>{local.error}</Message>
    <Field label="标题"><input autoFocus required value={form.title} maxLength={250} onChange={event => set('title', event.target.value)} /></Field>
    <Field label="简短描述"><input value={form.description} onChange={event => set('description', event.target.value)} placeholder="默认使用标题" /></Field>
    <div className="form-grid">
      {kind === 'blog' && initialCategory === undefined && <SelectField label="分类" value={form.category}
        onChange={category => setForm(form => ({ ...form, category, tags: catalog.defaultTags[category] ?? [] }))}
        options={[{ value: '', label: '目录根级' }, ...catalog.categories.map(path => ({ value: path, label: path, title: path }))]} />}
      <Field label="时间"><input required value={form.date} onChange={event => set('date', event.target.value)} spellCheck={false} /></Field>
      <Field label="文件名" detail="留空时跟随标题 · .md"><input value={form.stem} aria-invalid={!!preview.error}
        onChange={event => set('stem', event.target.value)} placeholder={preview.data?.stem ?? '随标题生成'} /></Field>
      {kind === 'blog' && Object.keys(catalog.authors).length > 0 && <SelectField label="作者" value={form.authors[0] ?? ''}
        onChange={author => set('authors', author ? [author] : [])}
        options={[{ value: '', label: '未指定' }, ...Object.entries(catalog.authors).map(([value, label]) => ({ value, label }))]} />}
    </div>
    <Message>{preview.error}</Message>
    {preview.data && !preview.error && <p className="muted break-all">创建路径 · <code>{preview.data.path}</code></p>}
    {kind === 'blog' && Object.keys(catalog.tags).length > 0 && <fieldset className="tags-picker"><legend>标签</legend>
      {Object.entries(catalog.tags).map(([id, label]) => <label key={id} className="checkbox"><input type="checkbox" checked={form.tags.includes(id)}
        onChange={event => set('tags', event.target.checked ? [...form.tags, id] : form.tags.filter(item => item !== id))} />{label}</label>)}
    </fieldset>}
    <div className="actions wrap">
      <label className="checkbox"><input type="checkbox" checked={form.draft} onChange={event => set('draft', event.target.checked)} />保存为草稿</label>
      <label className="checkbox"><input type="checkbox" checked={openEditor} onChange={event => setOpenEditor(event.target.checked)} /><ExternalLink size={13} />创建后打开编辑器</label>
    </div>
    <footer className="modal-actions"><Button onClick={onClose} disabled={!!local.pending}>取消</Button>
      <Button type="submit" variant="primary" disabled={!ready}><FilePlus2 size={16} />{local.pending ?? '创建文件'}</Button></footer>
  </form>
}
