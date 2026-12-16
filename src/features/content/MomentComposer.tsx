import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview'
import { open } from '@tauri-apps/plugin-dialog'
import { Grip, ImageOff, Plus, X } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useApp } from '../../app/context'
import { Button, IconButton, Message, Modal } from '../../components/ui'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { useAction } from '../../hooks/useAsync'
import { baseName, errorText, imagePickerFilter, readMomentPhoto, repository, type MomentPhoto } from '../../services/api'

type Photo = MomentPhoto & { url: string; failed: boolean }

export function movePhoto(photos: Photo[], source: string, destination: string) {
  const from = photos.findIndex(photo => photo.source === source)
  const to = photos.findIndex(photo => photo.source === destination)
  if (from < 0 || to < 0 || from === to) return photos
  const next = [...photos]
  const [photo] = next.splice(from, 1)
  next.splice(to, 0, photo)
  return next
}

export function MomentComposer({ onClose, onCreated }: {
  onClose: () => void; onCreated?: (path: string) => void
}) {
  const { repo, action, go, reload } = useApp()
  const local = useAction()
  const formId = useId()
  const text = useRef<HTMLTextAreaElement>(null)
  const urls = useRef(new Set<string>())
  const mounted = useRef(false)
  const sorting = useRef<string | null>(null)
  const [body, setBody] = useState('')
  const [photos, setPhotos] = useState<Photo[]>([])
  const [dropActive, setDropActive] = useState(false)
  const [insertAt, setInsertAt] = useState<string>()
  const [preview, setPreview] = useState<Photo>()
  const [discard, setDiscard] = useState(false)
  const [dropError, setDropError] = useState('')
  const busy = !!local.pending
  const hasBrokenPhoto = photos.some(photo => photo.failed)
  const ready = !busy && !hasBrokenPhoto && (Boolean(body.trim()) || photos.length > 0)

  useLayoutEffect(() => {
    const field = text.current
    if (!field || CSS.supports('field-sizing', 'content')) return

    const fitBody = () => {
      field.style.height = 'auto'
      field.style.height = `${field.scrollHeight}px`
    }

    fitBody()
    window.addEventListener('resize', fitBody)
    return () => window.removeEventListener('resize', fitBody)
  }, [body])

  async function addPhotos(sources: string[]) {
    const known = new Set(photos.map(photo => photo.source.toLowerCase()))
    const errors: string[] = []
    for (const source of sources) {
      const key = source.toLowerCase()
      if (known.has(key)) continue
      known.add(key)
      try {
        const { revision, image: blob } = await readMomentPhoto(source)
        if (!mounted.current) return
        const url = URL.createObjectURL(blob)
        urls.current.add(url)
        const image = new Image()
        image.src = url
        const failed = await image.decode().then(() => false, () => true)
        if (!mounted.current) return
        setPhotos(current => [...current, { source, revision, url, failed }])
      } catch (error) {
        errors.push(`${baseName(source)}：${errorText(error)}`)
      }
    }
    if (errors.length) throw new Error(errors.join('\n'))
  }

  function pickPhotos() {
    void local.run('正在载入图片…', async () => {
      const files = await open({ multiple: true, filters: [imagePickerFilter] })
      if (Array.isArray(files)) await addPhotos(files)
    })
  }

  const nativeDrop = useEffectEvent((payload: DragDropEvent) => {
    const bounds = text.current?.closest('.moment-composer')?.getBoundingClientRect()
    const available = !busy && !preview && !discard && !sorting.current
    const within = 'position' in payload && bounds && (() => {
      const x = payload.position.x / window.devicePixelRatio
      const y = payload.position.y / window.devicePixelRatio
      return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
    })()
    setDropActive(Boolean(available && within && (payload.type === 'enter' || payload.type === 'over')))
    if (available && within && payload.type === 'drop') {
      void local.run('正在载入图片…', () => addPhotos(payload.paths))
    }
  })

  useEffect(() => {
    mounted.current = true
    let active = true
    const previews = urls.current
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (active) nativeDrop(payload)
    })
    void subscription.catch(error => {
      if (active) setDropError(`无法启用文件拖放，可用加号选图。${errorText(error)}`)
    })
    function preventFileNavigation(event: DragEvent) {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      active = false
      mounted.current = false
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
      void subscription.then(stop => stop(), () => {})
      for (const url of previews) URL.revokeObjectURL(url)
      previews.clear()
    }
  }, [])

  function close() {
    if (busy) return
    if (body || photos.length) setDiscard(true)
    else onClose()
  }

  function removePhoto(photo: Photo) {
    setPhotos(current => current.filter(item => item.source !== photo.source))
    URL.revokeObjectURL(photo.url)
    urls.current.delete(photo.url)
  }

  function pointerTarget(event: PointerEvent<HTMLButtonElement>) {
    return document.elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>('.moment-photo[data-source]')?.dataset.source
  }

  function stopSorting() {
    sorting.current = null
    setInsertAt(undefined)
  }

  async function save() {
    if (!repo || !ready) return
    const path = await local.run('正在保存动态…', () => repository<string>(repo.root, 'createMoment', {
      body, photos: photos.map(({ source, revision }) => ({ source, revision })),
    }))
    if (!path) return
    action.notify(`动态已保存 · ${baseName(path)}`)
    onClose()
    if (onCreated) onCreated(path)
    else go({ page: 'content', kind: 'moments', path })
    reload()
  }

  return <>
    <Modal title="新建动态" hideHeader className={`moment-composer${dropActive ? ' moment-composer--drop' : ''}`}
      onClose={close} dismissible={false} initialFocus={text} footer={<>
        <Button disabled={busy} onClick={close}>取消</Button>
        <Button type="submit" form={formId} variant="primary" disabled={!ready}>
          {local.pending ?? '保存'}
        </Button>
      </>}>
      <form id={formId} className="form-stack" onSubmit={event => { event.preventDefault(); void save() }}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.ctrlKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.requestSubmit()
          }
        }}>
        <textarea ref={text} className="moment-body" rows={2} aria-label="动态正文" placeholder="记录这一刻的想法……"
          value={body} disabled={busy} onChange={event => setBody(event.target.value)} />
        <section aria-label="动态图片" className="moment-photos">
          <ul className="moment-photo-grid">
            {photos.map((photo, index) => <li key={photo.source} className="moment-photo" data-source={photo.source}
              data-target={insertAt === photo.source || undefined}>
              <button type="button" className="moment-photo-preview" disabled={busy || photo.failed}
                aria-label={`预览图片 ${index + 1}`} onClick={() => setPreview(photo)}>
                {photo.failed
                  ? <span><ImageOff size={21} />图片无法预览</span>
                  : <img src={photo.url} alt="" />}
              </button>
              <div className="moment-photo-tools">
                <IconButton label={`移动图片 ${index + 1}（也可用方向键）`} disabled={busy || photos.length < 2}
                  className="moment-photo-handle"
                  onPointerDown={event => {
                    if (event.button !== 0) return
                    event.currentTarget.setPointerCapture(event.pointerId)
                    sorting.current = photo.source
                  }}
                  onPointerMove={event => {
                    if (sorting.current === photo.source) setInsertAt(pointerTarget(event))
                  }}
                  onPointerUp={event => {
                    const target = pointerTarget(event)
                    if (sorting.current === photo.source && target) setPhotos(current => movePhoto(current, photo.source, target))
                    stopSorting()
                  }}
                  onLostPointerCapture={stopSorting}
                  onKeyDown={event => {
                    const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : 0
                    const target = photos[index + delta]
                    if (delta && target) {
                      event.preventDefault()
                      setPhotos(current => movePhoto(current, photo.source, target.source))
                    }
                  }}><Grip size={15} /></IconButton>
                <IconButton label={`移除图片 ${index + 1}`} disabled={busy} onClick={() => removePhoto(photo)}><X size={15} /></IconButton>
              </div>
            </li>)}
            <li className="moment-photo"><button type="button" className="moment-photo-add" aria-label="添加图片" disabled={busy} onClick={pickPhotos}>
              <Plus size={24} aria-hidden />
            </button></li>
          </ul>
        </section>
        <Message>{hasBrokenPhoto && '请移除无法预览的图片后再保存。'}</Message>
        <Message>{local.error ?? dropError}</Message>
      </form>
    </Modal>
    {preview && <Modal title="图片预览" className="moment-large-preview" wide onClose={() => setPreview(undefined)}>
      <img src={preview.url} alt="所选图片" />
    </Modal>}
    {discard && <ConfirmDialog title="放弃这条动态？" description="当前文字和所选图片尚未保存。"
      confirm="放弃动态" onClose={() => setDiscard(false)} onConfirm={onClose} />}
  </>
}
