import { Save, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Button, Field, Message, Modal, Pending, Segments } from '../../components/ui'
import { useApp } from '../../app/context'
import { useAction, useLoad } from '../../hooks/useAsync'
import { errorText, repository, type Entry, type Kind, type Metadata } from '../../services/api'
import { readMetadataFields, updateYaml } from './metadata'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'

const modes = [{ id: 'fields', label: '字段' }, { id: 'yaml', label: 'YAML 源文' }] as const
type Mode = typeof modes[number]['id']
type Fields = ReturnType<typeof readMetadataFields>

export function MetadataDialog({ entry, kind, onClose, onRemoved }: { entry: Entry; kind: Kind; onClose: () => void; onRemoved: () => void }) {
  const { repo } = useApp()
  const meta = useLoad(repo ? `${repo.root}:${entry.path}` : null, () => repository<Metadata>(repo!.root, 'metadata', { path: entry.path }))
  return <Modal title={entry.title} description={entry.path} onClose={onClose}>
    <Message>{meta.error}</Message>
    {meta.loading && <Pending />}
    {meta.data && <Editor path={entry.path} kind={kind} data={meta.data} onClose={onClose} onRemoved={onRemoved} onSaved={meta.replace} />}
  </Modal>
}

function Editor({ path, kind, data, onClose, onRemoved, onSaved }: {
  path: string; kind: Kind; data: Metadata; onClose: () => void; onRemoved: () => void; onSaved: (next: Metadata) => void
}) {
  const { repo, reload } = useApp()
  const [yaml, setYaml] = useState(data.yaml)
  const [fieldDraft, setFieldDraft] = useState<{ initial: Fields; fields: Fields } | null>(() => {
    try {
      const fields = readMetadataFields(data.yaml)
      return { initial: fields, fields }
    } catch {
      return null
    }
  })
  const [remove, confirmRemove] = useState(false)
  const [saved, setSaved] = useState(false)
  const [modeError, setModeError] = useState('')
  const local = useAction()
  const fields = fieldDraft?.fields
  const mode = fields ? 'fields' : 'yaml'
  const changes = fieldDraft ? Object.fromEntries(Object.entries(fieldDraft.fields)
    .filter(([key, value]) => fieldDraft.initial[key as keyof Fields] !== value)) : {}
  const fieldsChanged = Object.keys(changes).length > 0
  const dirty = fieldsChanged || yaml !== data.yaml

  function call<T>(name: string, params: Record<string, unknown> = {}) { return repository<T>(repo!.root, name, { path, ...params }) }

  function currentYaml() { return fieldsChanged ? updateYaml(yaml, changes) : yaml }

  function selectMode(next: Mode) {
    if (next === mode || local.pending) return
    try {
      if (next === 'fields') {
        const fields = readMetadataFields(yaml)
        setFieldDraft({ initial: fields, fields })
      } else {
        setYaml(currentYaml())
        setFieldDraft(null)
      }
      setModeError('')
    } catch (error) {
      setModeError(errorText(error))
    }
  }

  function changeField<K extends keyof Fields>(name: K, value: Fields[K]) {
    setFieldDraft(draft => draft && { ...draft, fields: { ...draft.fields, [name]: value } })
  }

  async function save() {
    setModeError('')
    const next = await local.run('保存中', () => call<Metadata>('saveMetadata', {
      revision: data.revision, yaml: currentYaml(),
    }))
    if (next) {
      setYaml(next.yaml)
      if (fields) {
        const savedFields = readMetadataFields(next.yaml)
        setFieldDraft({ initial: savedFields, fields: savedFields })
      }
      setSaved(true)
      onSaved(next)
      reload()
    }
  }

  async function deleteFile() {
    await local.run('移至回收站', async () => {
      await call('remove', { revision: data.revision })
      onRemoved()
      onClose()
      reload()
    })
  }

  return <div className="form-stack">
    <div className="actions">
      <Segments choices={modes} value={mode} label="编辑元数据的方式" onChange={selectMode} />
    </div>
    <Message>{!remove && (modeError || local.error)}</Message>
    <Message tone="notice">{saved && !dirty && !local.error && '元数据已保存'}</Message>
    <fieldset className="form-stack metadata-fields" disabled={!!local.pending}>
      {fields ? <>
        <Field label="标题"><input value={fields.title} onChange={event => changeField('title', event.target.value)} /></Field>
        {kind !== 'moments' && <Field label="描述"><input value={fields.description} onChange={event => changeField('description', event.target.value)} /></Field>}
        <Field label="日期"><input value={fields.date} onChange={event => changeField('date', event.target.value)} /></Field>
        {kind !== 'moments' && <label className="checkbox"><input type="checkbox" checked={fields.draft} onChange={event => changeField('draft', event.target.checked)} />草稿</label>}
      </> : <Field label="Front Matter"><textarea spellCheck={false} className="code-input" rows={10} value={yaml} onChange={event => {
        setYaml(event.target.value)
        setModeError('')
        local.clear()
      }} /></Field>}
    </fieldset>
    {remove && <ConfirmDialog title="删除文件" description={<>将 <strong>{path}</strong> 移至 Windows 回收站？</>}
      confirm="移至回收站" onClose={() => confirmRemove(false)} onConfirm={() => void deleteFile()} pending={!!local.pending} error={local.error} />}
    <footer className="modal-actions">
      <Button variant="plain" className="text-error" disabled={!!local.pending || remove} onClick={() => confirmRemove(true)}><Trash2 size={15} />删除</Button>
      <Button onClick={onClose}>关闭</Button>
      <Button variant="primary" disabled={!dirty || !!local.pending} onClick={() => void save()}><Save size={16} />保存元数据</Button>
    </footer>
  </div>
}
