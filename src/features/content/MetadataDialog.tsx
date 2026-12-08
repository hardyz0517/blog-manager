import { FilePenLine, FolderOpen, Save, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { parseDocument } from 'yaml'
import { Button, Field, Message, Modal, Pending, Segments } from '../../components/ui'
import { useApp } from '../../app/context'
import { useAction, useLoad } from '../../hooks/useAsync'
import { repository, type Entry, type Kind, type Metadata } from '../../services/api'
import { updateYaml } from './metadata'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'

const modes = [{ id: 'fields', label: '字段' }, { id: 'yaml', label: 'YAML 源文' }] as const

export function MetadataDialog({ entry, kind, onClose }: { entry: Entry; kind: Kind; onClose: () => void }) {
  const { repo } = useApp()
  const meta = useLoad(repo ? `${repo.root}:${entry.path}` : null, () => repository<Metadata>(repo!.root, 'metadata', { path: entry.path }))
  return <Modal title={entry.title} description={entry.path} onClose={onClose}>
    <Message>{meta.error}</Message>
    {meta.loading && <Pending />}
    {meta.data && <Editor key={meta.data.revision} entry={entry} kind={kind} data={meta.data} onClose={onClose} reloadMetadata={meta.reload} />}
  </Modal>
}

function Editor({ entry, kind, data, onClose, reloadMetadata }: { entry: Entry; kind: Kind; data: Metadata; onClose: () => void; reloadMetadata: () => void }) {
  const { repo, reload } = useApp()
  const { path } = entry
  const parsed = parseDocument(data.yaml)
  const defaults = {
    title: String(parsed.get('title') ?? ''),
    description: String(parsed.get('description') ?? ''),
    date: String(parsed.get('date') ?? ''),
    draft: parsed.get('draft') === true,
  }
  const [fields, setFields] = useState(defaults)
  const [mode, selectMode] = useState<'fields' | 'yaml'>(parsed.errors.length ? 'yaml' : 'fields')
  const [yaml, setYaml] = useState(data.yaml)
  const [remove, confirmRemove] = useState(false)
  const [notice, setNotice] = useState('')
  const local = useAction()
  const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => defaults[key as keyof typeof defaults] !== value))
  const dirty = mode === 'yaml' ? yaml !== data.yaml : Object.keys(changes).length > 0

  function call<T>(name: string, params: Record<string, unknown> = {}) { return repository<T>(repo!.root, name, { path, ...params }) }

  async function save() {
    const next = await local.run('保存中', () => call<Metadata>('saveMetadata', {
      revision: data.revision, yaml: mode === 'yaml' ? yaml : updateYaml(data.yaml, changes),
    }))
    if (next) { setNotice('元数据已保存'); reload(); reloadMetadata() }
  }

  async function deleteFile() {
    await local.run('移至回收站', async () => {
      await call('remove', { revision: data.revision })
      onClose()
      reload()
    })
  }

  return <div className="form-stack">
    <div className="actions wrap">
      <Button disabled={!!local.pending} onClick={() => void local.run('打开编辑器', () => call('openEditor'))}><FilePenLine size={15} />外部编辑</Button>
      <Button disabled={!!local.pending} onClick={() => void local.run('定位文件', () => call('reveal'))}><FolderOpen size={15} />定位文件</Button>
      {!dirty && <Segments choices={modes} value={mode} label="编辑元数据的方式" onChange={selectMode} />}
    </div>
    <Message>{!remove && local.error}</Message><Message tone="notice">{notice}</Message>
    {mode === 'yaml'
      ? <Field label="Front Matter"><textarea spellCheck={false} className="code-input" rows={10} value={yaml} onChange={event => setYaml(event.target.value)} /></Field>
      : <>
        <Field label="标题"><input value={fields.title} onChange={event => setFields({ ...fields, title: event.target.value })} /></Field>
        {kind !== 'moments' && <Field label="描述"><input value={fields.description} onChange={event => setFields({ ...fields, description: event.target.value })} /></Field>}
        <Field label="日期"><input value={fields.date} onChange={event => setFields({ ...fields, date: event.target.value })} /></Field>
        {kind !== 'moments' && <label className="checkbox"><input type="checkbox" checked={fields.draft} onChange={event => setFields({ ...fields, draft: event.target.checked })} />草稿</label>}
      </>}
    {remove && <ConfirmDialog title="删除文件" description={<>将 <strong>{path}</strong> 移至 Windows 回收站？</>}
      confirm="移至回收站" onClose={() => confirmRemove(false)} onConfirm={() => void deleteFile()} pending={!!local.pending} error={local.error} />}
    <footer className="modal-actions">
      <Button variant="plain" className="text-error" disabled={!!local.pending || remove} onClick={() => confirmRemove(true)}><Trash2 size={15} />删除</Button>
      <Button onClick={onClose}>关闭</Button>
      <Button variant="primary" disabled={!dirty || !!local.pending} onClick={() => void save()}><Save size={16} />保存元数据</Button>
    </footer>
  </div>
}
