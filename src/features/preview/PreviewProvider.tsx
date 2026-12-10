import { createContext, useContext, type ReactNode } from 'react'
import { usePreview } from './usePreview'
import type { useProgress } from '../../hooks/useAsync'
import type { useToolDownloads } from '../tools/useToolDownloads'

const PreviewContext = createContext<ReturnType<typeof usePreview> | null>(null)

export function PreviewProvider({ root, refresh, events, toolDownloads, children }: {
  root?: string; refresh: number; events: ReturnType<typeof useProgress>
  toolDownloads: ReturnType<typeof useToolDownloads>; children: ReactNode
}) {
  const preview = usePreview(root, refresh, events, toolDownloads)
  return <PreviewContext.Provider value={preview}>{children}</PreviewContext.Provider>
}

export function usePreviewContext() {
  const value = useContext(PreviewContext)
  if (!value) throw new Error('PreviewContext is missing')
  return value
}
