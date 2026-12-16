import { ArrowRight, Images } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Empty, Message, Modal, Pending } from '../../components/ui'
import { Select, SelectField } from '../../components/ui/Select'
import { useAction } from '../../hooks/useAsync'
import { repository, type Kind } from '../../services/api'

type ImageKind = 'repository' | 'local' | 'site' | 'remote' | 'invalid'
type ImageRow = {
  id: number
  kind: ImageKind
  name: string
  references: { source: string; line: number }[]
  warning: string | null
  thumbnail: string | null
}
type Scan = { id: string; images: ImageRow[] }
type Preview = {
  id: string
  files: { id: number; operation: 'copy' | 'download'; source: string; destination: string; thumbnail: string | null }[]
  changes: { line: number; before: string; after: string }[]
  warnings: { id: number; message: string }[]
}
type Applied = { files: number; changes: number; warnings: number }
type RemoteChoice = 'keep' | 'download'
const choices: { value: RemoteChoice; label: string }[] = [
  { value: 'keep', label: '保留原始链接' },
  { value: 'download', label: '原样下载并保存' },
]
const applyingLabel = '正在整理图片…'
const longLinkLength = 96
const groups: { kind: ImageKind; title: string; action: string }[] = [
  { kind: 'repository', title: '仓库内图片', action: '保留现有引用' },
  { kind: 'local', title: '本机图片', action: '复制并替换引用' },
  { kind: 'site', title: '站点图片', action: '更新图片地址' },
  { kind: 'remote', title: '其他网络图片', action: '尚未检查远程文件' },
  { kind: 'invalid', title: '异常引用', action: '保留原文' },
]

export function ArticleImagesDialog({ root, kind, path, onClose }: {
  root: string; kind: Exclude<Kind, 'moments'>; path: string; onClose: () => void
}) {
  const { reload, action } = useApp()
  const local = useAction()
  const [scan, setScan] = useState<Scan>()
  const [preview, setPreview] = useState<Preview>()
  const [downloads, setDownloads] = useState<Set<number>>(() => new Set())
  const session = useRef<string | undefined>(undefined)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (session.current) void repository(root, 'closeArticleImages', { session: session.current }).catch(() => {})
    }
  }, [root])

  async function scanImages() {
    setPreview(undefined)
    const next = await local.run('正在扫描图片…', async () => {
      const { collectImageReferences } = await import('./articleImageReferences')
      const { text, revision } = await repository<{ text: string; revision: string }>(root, 'readArticleImages', { path, kind })
      const references = await collectImageReferences(text, path.toLowerCase().endsWith('.mdx'))
      return repository<Scan>(root, 'scanArticleImages', { path, kind, revision, references })
    })
    if (!next) return
    if (!mounted.current) {
      void repository(root, 'closeArticleImages', { session: next.id }).catch(() => {})
      return
    }
    session.current = next.id
    setScan(next)
    setDownloads(new Set())
  }

  async function prepare() {
    if (!scan) return
    const next = await local.run(downloads.size ? '正在下载所选图片并生成预览…' : '正在生成预览…', () =>
      repository<Preview>(root, 'previewArticleImages', { session: scan.id, downloads: [...downloads] }))
    if (next && mounted.current) setPreview(next)
  }

  async function apply() {
    if (!scan || !preview?.changes.length) return
    action.clear()
    const done = await local.run(applyingLabel, () =>
      repository<Applied>(root, 'applyArticleImages', { session: scan.id, preview: preview.id }))
    if (!done) {
      setPreview(undefined)
      return
    }
    session.current = undefined
    reload()
    action.notify('已整理图片资源，新增 ' + done.files + ' 个文件，修改 ' + done.changes + ' 处原文' +
      (done.warnings ? '，保留 ' + done.warnings + ' 项异常引用' : ''))
    onClose()
  }

  function choose(id: number, choice: RemoteChoice) {
    setDownloads(current => {
      const next = new Set(current)
      if (choice === 'download') next.add(id)
      else next.delete(id)
      return next
    })
  }

  const remote = scan?.images.filter(image => image.kind === 'remote') ?? []
  const count = scan?.images.reduce((total, image) => total + image.references.length, 0) ?? 0
  const allRemote = (downloads.size === 0 ? 'keep' : downloads.size === remote.length ? 'download' : 'mixed') as RemoteChoice | 'mixed'
  const busy = !!local.pending
  const applying = local.pending === applyingLabel
  return <Modal title="管理图片资源" description={path} onClose={onClose} dismissible={!applying}
    className="article-images-dialog" footer={<>
      <Button variant="plain" disabled={applying} onClick={onClose}>取消</Button>
      {scan && <Button disabled={busy} onClick={() => void scanImages()}>重新扫描</Button>}
      {preview && <Button disabled={busy} onClick={() => setPreview(undefined)}>返回扫描结果</Button>}
      {!scan && <Button variant="primary" disabled={busy} onClick={() => void scanImages()}><Images size={16} />扫描图片</Button>}
      {scan && !preview && <Button variant="primary" disabled={busy || !count} onClick={() => void prepare()}>预览修改</Button>}
      {preview && <Button variant="primary" disabled={busy || !preview.changes.length} onClick={() => void apply()}>确认整理</Button>}
    </>}>
    <div className="stack">
      <p className="muted">请先保存外部编辑器中的文章。确认整理前，仓库文件不会变更。</p>
      <Message>{local.error}</Message>
      {local.pending && <Pending label={local.pending} />}
      {preview ? <PreviewChanges preview={preview} images={scan?.images ?? []} /> : scan && (
        count === 0 ? <Empty title="没有找到图片引用" /> : <>
          <div className="article-images-summary">
            <strong>{count} 个引用 · {scan.images.length} 项资源</strong>
            {remote.length > 0 && <SelectField<RemoteChoice | 'mixed'> label="当前文章的远程图片" value={allRemote}
              options={[...choices, { value: 'mixed', label: '逐项设置', disabled: true }]} disabled={busy}
              onChange={choice => setDownloads(new Set(choice === 'download' ? remote.map(image => image.id) : []))} />}
          </div>
          {groups.map(group => {
            const images = scan.images.filter(image => image.kind === group.kind)
            return images.length > 0 && <section key={group.kind} className="article-images-group">
              <h3>{group.title} <span className="muted">· {images.length}</span></h3>
              <ul>{images.map(image => <li key={image.id} className="article-image">
                {image.thumbnail ? <img src={image.thumbnail} alt="" /> : <div className="article-image-placeholder"><Images size={18} aria-hidden /></div>}
                <div className="article-image-meta">
                  <strong>{image.name}</strong>
                  {image.references.map((reference, index) => group.kind === 'remote' && reference.source.length > longLinkLength
                    ? <OriginalLink key={index} source={reference.source} label={'第 ' + reference.line + ' 行 · 原始链接'} />
                    : <small key={index} className="muted">
                      第 {reference.line} 行 <code>{reference.source || '（空地址）'}</code>
                    </small>)}
                  <small className={image.warning ? 'text-error' : 'muted'}>{image.warning ?? group.action}</small>
                </div>
                {group.kind === 'remote' && <Select label={'第 ' + image.references[0].line + ' 行 · ' + image.name + '的处理方式'} options={choices}
                  value={downloads.has(image.id) ? 'download' : 'keep'} disabled={busy} onChange={choice => choose(image.id, choice)} />}
              </li>)}</ul>
            </section>
          })}
        </>
      )}
    </div>
  </Modal>
}

function OriginalLink({ source, label }: { source: string; label: string }) {
  return <details className="article-image-link muted">
    <summary>{label}</summary>
    <code>{source}</code>
  </details>
}

function PreviewChanges({ preview, images }: { preview: Preview; images: ImageRow[] }) {
  return <>
    {!preview.changes.length && <Empty title="没有需要写入的修改" />}
    {preview.files.length > 0 && <section className="article-images-group">
      <h3>文件操作 <span className="muted">· {preview.files.length}</span></h3>
      <ul>{preview.files.map(file => {
        const thumbnail = file.thumbnail ?? images[file.id]?.thumbnail
        return <li key={file.id} className="article-image">
          {thumbnail && <img src={thumbnail} alt="" />}
          <div className="article-image-meta">
            <small>{file.operation === 'download' ? '下载' : '复制'}</small>
            {file.operation === 'download' && file.source.length > longLinkLength
              ? <OriginalLink source={file.source} label="原始链接" />
              : <code>{file.source}</code>}
            <span className="article-image-destination"><ArrowRight size={14} aria-hidden /><code>{file.destination}</code></span>
          </div>
        </li>
      })}</ul>
    </section>}
    {preview.changes.length > 0 && <section className="article-images-group">
      <h3>原文修改 <span className="muted">· {preview.changes.length}</span></h3>
      <ul>{preview.changes.map(change => <li key={change.line} className="article-image-diff">
        <small className="muted">第 {change.line} 行</small>
        <pre aria-label="修改前" className="article-image-before">{change.before}</pre>
        <pre aria-label="修改后" className="article-image-after">{change.after}</pre>
      </li>)}</ul>
    </section>}
    {preview.warnings.length > 0 && <section className="article-images-group">
      <h3>保留原文的异常引用 <span className="muted">· {preview.warnings.length}</span></h3>
      <ul>{preview.warnings.map(warning => {
        const image = images[warning.id]
        const source = image?.references[0]?.source
        return <li key={warning.id} className="article-image-warning">
          {image?.kind === 'remote' && source && source.length > longLinkLength
            ? <><strong>{image.name}</strong><OriginalLink source={source} label="原始链接" /></>
            : <strong>{source || '（空地址）'}</strong>}
          <small className="text-error">{warning.message}</small>
        </li>
      })}</ul>
    </section>}
  </>
}
