import { useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message, Pending } from '../../components/ui'
import { ScrollArea } from '../../components/ui/ScrollArea'
import { useLoad } from '../../hooks/useAsync'
import { baseName, repository, type Change, type ConflictData, type ConflictSide, type Resolution } from '../../services/api'
import { conflictLabels } from './changes'
import { assemble, withEditedLineEndings } from './conflictText'

export type ConflictDraft = { version: string; choices: Partial<Record<number, string>>; content: string; edited: boolean }

export function ConflictView({ root, file, revision, conflicts, draft, setDraft }: {
  root: string; file: Change; revision?: string; conflicts: number
  draft?: ConflictDraft; setDraft: (value?: ConflictDraft) => void
}) {
  const { action, reload } = useApp()
  const path = file.path
  const data = useLoad(JSON.stringify([root, path]), () => repository<ConflictData>(root, 'conflict', { path }), revision)
  const [position, navigate] = useState(0)
  const details = data.data
  const doc = details?.document
  const blocks = doc?.blocks ?? []
  const current = draft?.version === details?.version ? draft : undefined
  const stale = !!draft && !current
  const remaining = blocks.filter((_, index) => current?.choices[index] === undefined).length
  const index = Math.min(position, Math.max(0, blocks.length - 1))
  const choice = current?.choices[index]
  const block = blocks[index]
  const result = current?.content ?? (doc && assemble(doc, current?.choices ?? {}))
  const busy = !!action.pending || data.loading || !!data.error || stale

  function remember(replacement: string) {
    if (!details || !block || !doc || busy) return
    const choices = { ...current?.choices, [index]: replacement }
    setDraft({ version: details.version, choices, content: assemble(doc, choices), edited: false })
  }

  async function resolve(resolution: Resolution) {
    if (busy || !details) return
    await action.run('解决冲突', async () => {
      await repository(root, 'resolveConflict', { path, version: details.version, resolution })
      setDraft(undefined)
    })
    reload()
    data.reload()
  }

  return <div className="diff-view">
    <header className="pane-top">
      <div className="truncate"><strong title={path}>{baseName(path)}</strong><small title={path}>{path}</small></div>
      <Button disabled={!!action.pending || file.symlink || !!file.submodule || file.conflict === 'DD'}
        onClick={() => void action.run('打开编辑器', () => repository(root, 'openEditor', { path }))}>在编辑器中打开</Button>
    </header>
    <div className="diff-layers"><strong>{file.conflict && conflictLabels[file.conflict]}</strong><span className="muted">剩余 {conflicts} 个冲突文件</span></div>
    <ScrollArea className="diff-scroll" label="解决文件冲突">
      <div className="conflict-content">
        <Message>{data.error}</Message>
        {data.loading && !details && <Pending label="读取冲突版本…" />}
        {stale && <Message>文件已在外部变化。请复制需要保留的草稿，再重新载入。</Message>}
        {stale && <Button onClick={() => { setDraft(undefined); navigate(0); data.reload() }}>重新载入</Button>}
        {stale && <textarea aria-label="过期草稿" readOnly value={draft.content} rows={8} />}
        {details?.notice && <Message>{details.notice}</Message>}
        {details && <>
          <div className="conflict-sides">
            <Side title="当前版本" side={details.current} />
            <Side title="传入版本" side={details.incoming} />
          </div>
          {details.base.present && <Side title="共同祖先版本" side={details.base} />}
          {details.canChooseFile && <div className="actions wrap">
            <Button disabled={busy} onClick={() => void resolve({ kind: 'current' })}>{details.current.present ? '使用整个当前版本' : '采用当前一侧的删除'}</Button>
            <Button disabled={busy} onClick={() => void resolve({ kind: 'incoming' })}>{details.incoming.present ? '使用整个传入版本' : '采用传入一侧的删除'}</Button>
          </div>}
          {doc && details.version && <>
            {blocks.length > 0 && <div className="conflict-block">
              <div className="actions wrap">
                <Button disabled={index <= 0} onClick={() => navigate(index - 1)}>上一个</Button>
                <Button disabled={index >= blocks.length - 1} onClick={() => navigate(index + 1)}>下一个</Button>
                <span className="muted" role="status">第 {index + 1} / {blocks.length} 块 · 剩余 {remaining} 块</span>
              </div>
              {block && <>
                <div className="conflict-sides">
                  <div><strong>当前更改</strong><pre>{block.current}</pre></div>
                  <div><strong>传入更改</strong><pre>{block.incoming}</pre></div>
                </div>
                {block.base !== null && <details><summary>此块的共同祖先</summary><pre>{block.base}</pre></details>}
                <div className="actions wrap">
                  <Button disabled={busy || current?.edited} onClick={() => remember(block.current)}>接受当前更改</Button>
                  <Button disabled={busy || current?.edited} onClick={() => remember(block.incoming)}>接受传入更改</Button>
                  <Button disabled={busy || current?.edited} onClick={() => remember(block.current + block.incoming)}>保留双方更改</Button>
                  {choice !== undefined && <Button disabled={busy || current?.edited} onClick={() => {
                    if (!current) return
                    const choices = { ...current.choices }
                    delete choices[index]
                    setDraft({ ...current, choices, content: assemble(doc, choices) })
                  }}>撤销此块</Button>}
                </div>
              </>}
            </div>}
            <label className="field">
              <span>合并结果</span>
              <textarea key={details.version} rows={12} spellCheck={false} readOnly={busy} value={result ?? ''}
                onChange={event => setDraft({ version: details.version, choices: current?.choices ?? {},
                  content: withEditedLineEndings(result ?? '', event.target.value), edited: true })} />
            </label>
            <div className="actions wrap">
              {current && <Button disabled={busy} onClick={() => setDraft(undefined)}>撤销未保存的编辑</Button>}
              {details.canStage && !current
                ? <Button variant="primary" disabled={busy} onClick={() => void resolve({ kind: 'stage' })}>标记为已解决</Button>
                : <Button variant="primary" disabled={busy || !current || (!current.edited && remaining > 0)}
                  onClick={() => void resolve({ kind: 'text', content: result ?? '' })}>保存并标记为已解决</Button>}
            </div>
          </>}
        </>}
      </div>
    </ScrollArea>
  </div>
}

function Side({ title, side }: { title: string; side: ConflictSide }) {
  if (side.image) return <figure><figcaption>{title}</figcaption><img src={side.image} alt={title} /></figure>
  return <details>
    <summary>{title}{!side.present && ' · 此侧无文件'}</summary>
    {side.text !== null ? <pre>{side.text}</pre> : side.present && <p className="muted">没有可显示的文本或图片。</p>}
  </details>
}
