import { OverlayScrollbarsComponent } from 'overlayscrollbars-react'
import type { OverlayScrollbarsComponentRef } from 'overlayscrollbars-react'
import type { ReactNode, Ref } from 'react'
import type { EventListeners } from 'overlayscrollbars'

const vertical = { overflow: { x: 'hidden', y: 'scroll' }, scrollbars: { theme: 'os-theme-blog', autoHide: 'move', autoHideDelay: 650, autoHideSuspend: false } } as const
const both = { ...vertical, overflow: { x: 'scroll', y: 'scroll' } } as const
const focusViewport: EventListeners = { initialized: instance => {
  instance.elements().viewport.tabIndex = 0
} }

export function ScrollArea({ label, children, className = '', horizontal = false, ref, onScroll }: {
  label: string; children: ReactNode; className?: string; horizontal?: boolean
  ref?: Ref<OverlayScrollbarsComponentRef>; onScroll?: (viewport: HTMLElement) => void
}) {
  const events: EventListeners = onScroll ? {
    ...focusViewport,
    scroll: instance => onScroll(instance.elements().viewport),
  } : focusViewport
  return <OverlayScrollbarsComponent ref={ref} className={`scroll-area ${className}`}
    role="region" aria-label={label} options={horizontal ? both : vertical} events={events}>
    {children}
  </OverlayScrollbarsComponent>
}
