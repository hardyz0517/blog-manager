import { Sigma } from 'lucide-react'
import { useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Empty, Message, Modal, Pending } from '../../components/ui'
import { useAction } from '../../hooks/useAsync'
import { repository, type Kind } from '../../services/api'
import type { scanArticleFormulas } from './articleFormulas'

type Scan = ReturnType<typeof scanArticleFormulas> & { revision: string }
const applyingLabel = '正在写入公式…'
const delimiterLabels = { single: '单反斜杠', double: '双反斜杠' } as const

export function ArticleFormulasDialog({ root, kind, path, onClose }: {
  root: string; kind: Exclude<Kind, 'moments'>; path: string; onClose: () => void
}) {
  const { reload, action } = useApp()
  const local = useAction()
  const [scan, setScan] = useState<Scan>()
  const [hasScanned, setHasScanned] = useState(false)
  const [includeDoubleEscaped, setIncludeDoubleEscaped] = useState(true)
  const busy = !!local.pending
  const applying = local.pending === applyingLabel

  async function scanFormulas() {
    setScan(undefined)
    setHasScanned(true)
    const result = await local.run('正在扫描公式…', async () => {
      const { scanArticleFormulas } = await import('./articleFormulas')
      const document = await repository<{ text: string; revision: string; bodyStart: number }>(root, 'readArticleFormulas', { kind, path })
      return { revision: document.revision, ...scanArticleFormulas(document.text, document.bodyStart, path, includeDoubleEscaped) }
    })
    if (result) setScan(result)
  }

  async function apply() {
    if (!scan?.edits.length) return
    action.clear()
    const { revision, edits, issues } = scan
    const count = await local.run(applyingLabel, async () => {
      try {
        return await repository<number>(root, 'applyArticleFormulas', { kind, path, revision, edits })
      } catch (reason) {
        if (typeof reason === 'object' && reason && 'code' in reason && reason.code === 'changed') setScan(undefined)
        throw reason
      }
    })
    if (count === undefined) return
    reload()
    action.notify(`已转换 ${count} 个公式，跳过 ${issues.length} 个异常`)
    onClose()
  }

  return <Modal title="整理公式格式" description={path} className="article-formulas-dialog" onClose={onClose}
    dismissible={!applying} footer={<>
      <Button variant="plain" disabled={applying} onClick={onClose}>取消</Button>
      <Button variant={scan ? 'secondary' : 'primary'} disabled={busy} onClick={() => void scanFormulas()}>
        {!hasScanned && <Sigma size={16} />}{hasScanned ? '重新扫描' : '扫描公式'}
      </Button>
      {scan && <Button variant="primary" disabled={busy || !scan.edits.length} onClick={() => void apply()}>确认转换</Button>}
    </>}>
    <div className="stack">
      <p className="muted">请先保存外部编辑器中的文章。确认转换后才会写入当前文件。</p>
      <label className="checkbox">
        <input type="checkbox" checked={includeDoubleEscaped} disabled={busy} onChange={event => {
          setIncludeDoubleEscaped(event.target.checked)
          setScan(undefined)
          local.clear()
        }} />
        <span>识别双反斜杠定界符（<code>{String.raw`\\(…\\)`}</code>、<code>{String.raw`\\[…\\]`}</code>）</span>
      </label>
      <Message>{local.error}</Message>
      {local.pending && <Pending label={local.pending} />}
      {scan && <>
        <div className="article-formulas-summary" role="status">
          <strong>可转换 {scan.changes.length} 个</strong>
          {(['single', 'double'] as const).map(style => {
            const { inline, block } = scan.counts[style]
            return <span key={style}>{delimiterLabels[style]} {inline + block} 个（行内 {inline} · 块级 {block}）</span>
          })}
          <span>异常 {scan.issues.length} 个</span>
        </div>
        {scan.changes.length ? <section className="article-formulas-group">
          <h3>转换预览</h3>
          <ul>{scan.changes.map((change, index) => <li key={index} className="article-formula-diff">
            <small className="muted">第 {change.line} 行 · {delimiterLabels[change.delimiterStyle]} · {change.kind === 'inline' ? '行内公式' : '块级公式'}</small>
            <div className="article-formula-pair">
              <div><small>原始</small><pre className="article-formula-before">{change.before}</pre></div>
              <div><small>转换后</small><pre className="article-formula-after">{change.after}</pre></div>
            </div>
          </li>)}</ul>
        </section> : <Empty title="没有可转换的公式" />}
        {!!scan.issues.length && <section className="article-formulas-group">
          <h3>跳过的异常</h3>
          <ul>{scan.issues.map((issue, index) => <li key={index} className="article-formula-warning">
            <small className="muted">第 {issue.line} 行</small> <code>{issue.delimiter}</code>
            <span>{issue.message}</span>
          </li>)}</ul>
        </section>}
      </>}
    </div>
  </Modal>
}
