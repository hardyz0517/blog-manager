import * as Dialog from '@radix-ui/react-dialog'
import * as Tooltip from '@radix-ui/react-tooltip'
import { CheckCircle2, CircleAlert, LoaderCircle, X } from 'lucide-react'
import { useId, useRef, useState, type ComponentPropsWithRef, type ReactNode, type RefObject } from 'react'
import { ScrollArea } from './ScrollArea'

type ButtonProps = ComponentPropsWithRef<'button'> & { variant?: 'primary' | 'secondary' | 'outline' | 'plain' | 'danger' }
export function Button({ variant = 'secondary', className = '', type = 'button', ...props }: ButtonProps) {
  return <button type={type} className={`button button--${variant} ${className}`} {...props} />
}

export function IconButton({ label, children, className = '', ...props }: ButtonProps & { label: string }) {
  const button = <Button variant="plain" className={`icon-button ${className}`} aria-label={label} {...props}>{children}</Button>
  if (props.disabled || props['aria-haspopup'] || props['aria-expanded'] !== undefined) return button
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{button}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="tooltip" sideOffset={6} collisionPadding={8}>{label}</Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>
}

export function Message({ children, tone = 'error' }: { children?: ReactNode; tone?: 'error' | 'notice' }) {
  if (!children) return null
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`message message--${tone}`}>
    {tone === 'error' ? <CircleAlert size={16} /> : <CheckCircle2 size={16} />}<span>{children}</span>
  </div>
}

export function Skeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return <div className="skeleton" role="status" aria-label={label}>
    {Array.from({ length: rows }, (_, index) => <div key={index} aria-hidden><i /><span /></div>)}
  </div>
}

export function Pending({ label = '正在加载…' }: { label?: string }) {
  return <div className="loading" role="status"><LoaderCircle size={16} className="spin" />{label}</div>
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}{action && <div>{action}</div>}</div>
}

export function Modal({ title, description, onClose, children, footer, wide = false, className = '', dismissible = true, initialFocus, hideHeader = false }: {
  title: string; description?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean;
  className?: string; dismissible?: boolean; initialFocus?: RefObject<HTMLElement | null>; hideHeader?: boolean
}) {
  const assistId = useId()
  return <Dialog.Root open onOpenChange={open => { if (!open && dismissible) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className={`modal ${wide ? 'modal--wide' : ''} ${className}`} aria-describedby={description ? undefined : assistId}
        onOpenAutoFocus={event => {
          if (!(event.currentTarget instanceof HTMLElement)) return
          event.preventDefault()
          const target = initialFocus?.current ?? event.currentTarget
          target.focus({ preventScroll: true })
        }}>
        {hideHeader ? <Dialog.Title className="sr-only">{title}</Dialog.Title> :
          <div className="modal-heading"><div><Dialog.Title title={title}>{title}</Dialog.Title>
            </div><Dialog.Close asChild><IconButton label="关闭" disabled={!dismissible}><X size={17} /></IconButton></Dialog.Close></div>}
        <Dialog.Description id={description ? undefined : assistId} title={description} className={description ? 'modal-description' : 'sr-only'}>{description ?? title}</Dialog.Description>
        <ScrollArea className="modal-body" label={title}>{children}</ScrollArea>
        {footer && <footer className="modal-actions">{footer}</footer>}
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

export function Split({ left, right, initial = 294, minWidth = 148, label }: {
  left: ReactNode; right: ReactNode; initial?: number; minWidth?: number; label: string
}) {
  const [width, setWidth] = useState(initial)
  const container = useRef<HTMLDivElement>(null)
  const resize = (value: number) => setWidth(Math.max(minWidth, Math.min((container.current?.clientWidth ?? 1000) * .56, value)))
  return <div ref={container} className="split" style={{ gridTemplateColumns: `minmax(0, min(${width}px, 56%)) 7px minmax(0, 1fr)` }}>
    <div className="split-pane">{left}</div>
    <div className="split-handle" tabIndex={0} role="separator" aria-label={label} aria-orientation="vertical"
      onKeyDown={event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const current = Math.min(width, (container.current?.clientWidth ?? 1000) * .56)
          resize(current + (event.key === 'ArrowLeft' ? -20 : 20))
        }
      }}
      onPointerDown={event => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId) && container.current) resize(event.clientX - container.current.getBoundingClientRect().left)
      }} />
    <div className="split-pane">{right}</div>
  </div>
}
