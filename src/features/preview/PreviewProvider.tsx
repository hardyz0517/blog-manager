import { createContext, useContext, type ReactNode } from 'react'
import { usePreview } from './usePreview'
import type { useProgress } from '../../hooks/useAsync'

const PreviewContext = createContext<ReturnType<typeof usePreview> | null>(null)

export function PreviewProvider({ root, refresh, events, children }: {
  root?: string; refresh: number; events: ReturnType<typeof useProgress>; children: ReactNode
}) {
  const preview = usePreview(root, refresh, events)
  return <PreviewContext.Provider value={preview}>{children}</PreviewContext.Provider>
}

export function usePreviewContext() {
  const value = useContext(PreviewContext)
  if (!value) throw new Error('PreviewContext is missing')
  return value
}
