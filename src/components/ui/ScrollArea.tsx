import { OverlayScrollbarsComponent } from 'overlayscrollbars-react'
import type { ReactNode } from 'react'
import type { EventListeners } from 'overlayscrollbars'

const vertical = { overflow: { x: 'hidden', y: 'scroll' }, scrollbars: { theme: 'os-theme-blog', autoHide: 'move', autoHideDelay: 650, autoHideSuspend: false } } as const
const both = { ...vertical, overflow: { x: 'scroll', y: 'scroll' } } as const
const focusViewport: EventListeners = { initialized: instance => {
  instance.elements().viewport.tabIndex = 0
} }

export function ScrollArea({ label, children, className = '', horizontal = false }: {
  label: string; children: ReactNode; className?: string; horizontal?: boolean
}) {
  return <OverlayScrollbarsComponent className={`scroll-area ${className}`}
    role="region" aria-label={label} options={horizontal ? both : vertical} events={focusViewport}>
    {children}
  </OverlayScrollbarsComponent>
}
