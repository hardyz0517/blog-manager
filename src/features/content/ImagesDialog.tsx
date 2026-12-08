import { getCurrentWebview } from '@tauri-apps/api/webview'
import { open } from '@tauri-apps/plugin-dialog'
import { Clipboard, FileImage, FolderOpen, Upload } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message, Modal } from '../../components/ui'
import { useAction } from '../../hooks/useAsync'
import { kindLabel, repository, type ImportedImage, type Kind } from '../../services/api'

export function ImagesDialog({ kind, onClose }: { kind: Kind; onClose: () => void }) {
  const { repo, reload } = useApp()
  const [images, setImages] = useState<ImportedImage[]>([])
  const [hover, setHover] = useState(false)
  const local = useAction()

  async function importFiles(files: string[]) {
    if (!repo || !files.length) return
    await local.run('导入图片中…', async () => {
      for (const source of files) {
        const result = await repository<ImportedImage>(repo.root, 'importImage', { kind, source })
        setImages(current => [result, ...current])
      }
    })
    reload()
  }

  const importDrop = useEffectEvent(importFiles)
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') setHover(true)
      if (payload.type === 'leave' || payload.type === 'drop') setHover(false)
      if (payload.type === 'drop') void importDrop(payload.paths)
    })
    return () => { unlisten.then(stop => stop()).catch(() => {}) }
  }, [])

  async function pick() {
    const list = await open({ multiple: true, filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico'] }] })
    if (Array.isArray(list)) await importFiles(list)
  }

  return <Modal title="导入图片" description={`将原始图片复制到${kindLabel[kind]}的资源目录。`} onClose={onClose}>
    <div className={`drop-area ${hover ? 'drop-area--active' : ''}`}>
      <Upload size={21} /><span>拖入图片，或选择本机文件</span>
      <Button onClick={() => void pick()} disabled={!!local.pending}><FileImage size={15} />{local.pending ?? '选择图片'}</Button>
    </div>
    <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
    <div className="stack image-import-list">{images.map(image => <div className="imported" key={image.path}>
      {image.preview ? <img src={image.preview} alt="" /> : <FileImage size={20} />}
      <div><strong>{image.path}</strong><code>{kind === 'moments' ? image.publicUrl : image.markdown}</code>
        <div className="actions wrap">
          <Button variant="plain" onClick={() => void local.run('复制 Markdown', () => navigator.clipboard.writeText(image.markdown), '已复制 Markdown 引用')}><Clipboard size={15} />复制 Markdown</Button>
          {kind === 'moments' && <Button variant="plain" onClick={() => void local.run('复制路径', () => navigator.clipboard.writeText(image.publicUrl), '已复制 images 路径')}>复制 images 路径</Button>}
          <Button variant="plain" onClick={() => void local.run('定位图片', () => repository(repo!.root, 'reveal', { path: image.path }))}><FolderOpen size={15} />定位</Button>
        </div>
      </div>
    </div>)}</div>
  </Modal>
}
