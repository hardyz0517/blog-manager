import { ExternalLink, FilePlus2 } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Field, Message, Modal, Pending } from '../../components/ui'
import { SelectField } from '../../components/ui/Select'
import { useAction, useLoad } from '../../hooks/useAsync'
import { kindLabel, repository, type Catalog, type Kind, type NewContent } from '../../services/api'

export function CreateContent({ kind, category, onClose, onCreated }: {
  kind: Kind; category?: string; onClose: () => void; onCreated?: (path: string) => void
}) {
  const { repo } = useApp()
  const catalog = useLoad(repo ? `${repo.root}:${kind}` : null, () => repository<Catalog>(repo!.root, 'catalog', { kind }))
  return <Modal title={`新建${kindLabel[kind]}`} onClose={onClose}>
    <Message>{catalog.error}</Message>
    {catalog.loading && <Pending />}
    {catalog.data && <Form key={kind} kind={kind} catalog={catalog.data} initialCategory={category} onClose={onClose} onCreated={onCreated} />}
  </Modal>
}

function Form({ kind, catalog, initialCategory, onClose, onCreated }: {
  kind: Kind; catalog: Catalog; initialCategory?: string; onClose: () => void; onCreated?: (path: string) => void
}) {
  const { repo, reload, go, action } = useApp()
  const local = useAction()
  const moment = kind === 'moments'
  const categories = initialCategory && !catalog.categories.includes(initialCategory)
    ? [initialCategory, ...catalog.categories] : catalog.categories
  const [openEditor, setOpenEditor] = useState(!moment)
  const [form, setForm] = useState<NewContent>(() => {
    const preferred = kind === 'blog' ? 'life' : kind === 'docs' ? 'note' : ''
    const defaultCategory = (catalog.recentCategory != null && (!catalog.recentCategory || catalog.categories.includes(catalog.recentCategory)))
      ? catalog.recentCategory : catalog.categories.includes(preferred) ? preferred : catalog.categories[0] ?? ''
    const category = initialCategory ?? defaultCategory
    const authors = Object.keys(catalog.authors)
    return { kind, category, title: '', description: '', stem: '', date: catalog.date, authors: authors.length ? [authors[0]] : [],
      tags: catalog.defaultTags[category] ?? [], draft: false, body: '' }
  })
  const set = <K extends keyof NewContent>(key: K, value: NewContent[K]) => setForm(form => ({ ...form, [key]: value }))
  const ready = (moment || Boolean(form.title.trim())) && Boolean(form.date.trim()) && !local.pending

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!repo || !ready) return
    const path = await local.run('正在创建内容', () => repository<string>(repo.root, 'create', { input: form }))
    if (!path) return
    onClose()
    onCreated?.(path)
    go({ page: 'content', kind })
    reload()
    if (openEditor) void action.run('打开编辑器', () => repository(repo.root, 'openEditor', { path }))
  }

  return <form className="form-stack" noValidate onSubmit={event => void submit(event)}>
    <Message>{local.error}</Message>
    <Field label={moment ? '标题（可选）' : '标题'}><input autoFocus required={!moment} value={form.title} maxLength={250} onChange={event => set('title', event.target.value)} /></Field>
    {!moment && <Field label="简短描述"><input value={form.description} onChange={event => set('description', event.target.value)} placeholder="默认使用标题" /></Field>}
    <div className="form-grid">
      {!moment && <SelectField label="分类" value={form.category}
        onChange={category => setForm(form => ({ ...form, category, tags: catalog.defaultTags[category] ?? [] }))}
        options={[{ value: '', label: '目录根级' }, ...categories.map(path => ({ value: path, label: path, title: path }))]} />}
      <Field label="时间"><input required value={form.date} onChange={event => set('date', event.target.value)} spellCheck={false} /></Field>
      {!moment && <Field label="文件名" detail={`.${catalog.extension} · 同名时追加序号`}><input value={form.stem}
        onChange={event => set('stem', event.target.value)} placeholder={`${kind === 'blog' ? 'post' : 'note'}-${form.date.slice(0, 10)}`} /></Field>}
      {kind === 'blog' && Object.keys(catalog.authors).length > 0 && <SelectField label="作者" value={form.authors[0] ?? ''}
        onChange={author => set('authors', author ? [author] : [])}
        options={[{ value: '', label: '未指定' }, ...Object.entries(catalog.authors).map(([value, label]) => ({ value, label }))]} />}
    </div>
    {kind === 'blog' && Object.keys(catalog.tags).length > 0 && <fieldset className="tags-picker"><legend>标签</legend>
      {Object.entries(catalog.tags).map(([id, label]) => <label key={id} className="checkbox"><input type="checkbox" checked={form.tags.includes(id)}
        onChange={event => set('tags', event.target.checked ? [...form.tags, id] : form.tags.filter(item => item !== id))} />{label}</label>)}
    </fieldset>}
    {moment && <Field label="正文"><textarea rows={6} placeholder="记录此刻…" value={form.body} onChange={event => set('body', event.target.value)} /></Field>}
    <div className="actions wrap">
      <label className="checkbox"><input type="checkbox" checked={form.draft} onChange={event => set('draft', event.target.checked)} />保存为草稿</label>
      <label className="checkbox"><input type="checkbox" checked={openEditor} onChange={event => setOpenEditor(event.target.checked)} /><ExternalLink size={13} />创建后打开编辑器</label>
    </div>
    {moment && form.draft && <p className="muted">草稿使用 <code>-draft.md</code> 文件名。准备发布时，在编辑器中移除 <code>-draft</code>。</p>}
    <footer className="modal-actions"><Button onClick={onClose} disabled={!!local.pending}>取消</Button>
      <Button type="submit" variant="primary" disabled={!ready}><FilePlus2 size={16} />{local.pending ?? '创建文件'}</Button></footer>
  </form>
}
