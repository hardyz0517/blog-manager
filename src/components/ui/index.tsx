import * as Dialog from '@radix-ui/react-dialog'
import { CircleAlert, LoaderCircle, X } from 'lucide-react'
import { useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'plain' | 'danger' }
export function Button({ variant = 'secondary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`button button--${variant} ${className}`} {...props} />
}

export function IconButton({ label, children, ...props }: ButtonProps & { label: string }) {
  return <Button variant="plain" className="icon-button" aria-label={label} title={label} {...props}>{children}</Button>
}

export function Message({ children, tone = 'error' }: { children?: ReactNode; tone?: 'error' | 'notice' }) {
  if (!children) return null
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`message message--${tone}`}>
    {tone === 'error' && <CircleAlert size={16} />}<span>{children}</span>
  </div>
}

export function Pending({ label = '正在加载…' }: { label?: string }) {
  return <div className="loading" role="status"><LoaderCircle size={16} className="spin" />{label}</div>
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}{action && <div>{action}</div>}</div>
}

export function Modal({ title, description, onClose, children, wide = false }: {
  title: string; description?: string; onClose: () => void; children: ReactNode; wide?: boolean
}) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className={`modal ${wide ? 'modal--wide' : ''}`} aria-describedby={description ? undefined : 'modal-assist'}>
        <div className="modal-heading"><div><Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description id={description ? undefined : 'modal-assist'} className={description ? 'muted' : 'sr-only'}>{description ?? title}</Dialog.Description>
        </div><Dialog.Close asChild><IconButton label="关闭"><X size={17} /></IconButton></Dialog.Close></div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function Field({ label, children, detail }: { label: string; children: ReactNode; detail?: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{detail && <small>{detail}</small>}</label>
}

export function Segments<T extends string>({ choices, value, onChange, label }: {
  choices: readonly { id: T; label: string }[]; value: T; onChange: (value: T) => void; label: string
}) {
  return <div className="segments" aria-label={label} role="group">
    {choices.map(choice => <button key={choice.id} type="button" aria-pressed={choice.id === value} onClick={() => onChange(choice.id)}>{choice.label}</button>)}
  </div>
}

export function Split({ left, right, initial = 330, label }: { left: ReactNode; right: ReactNode; initial?: number; label: string }) {
  const [width, setWidth] = useState(initial)
  const container = useRef<HTMLDivElement>(null)
  const resize = (value: number) => setWidth(Math.max(200, Math.min(Math.max(220, (container.current?.clientWidth ?? 1000) - 300), value)))
  return <div ref={container} className="split" style={{ gridTemplateColumns: `minmax(185px, min(${width}px, calc(100% - 285px))) 7px minmax(0, 1fr)` }}>
    <div className="split-pane">{left}</div>
    <div className="split-handle" tabIndex={0} role="separator" aria-label={label} aria-orientation="vertical"
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          resize(width + (event.key === 'ArrowLeft' ? -20 : 20))
        }
      }}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId) && container.current) resize(event.clientX - container.current.getBoundingClientRect().left)
      }} />
    <div className="split-pane">{right}</div>
  </div>
}
