import { useRef, useState } from 'react'
import { errorText, request } from '../../services/api'

export const installableTools = ['git', 'gh', 'node'] as const
type ToolName = typeof installableTools[number]
type Download = { pending: boolean; cancelling?: boolean; error?: string }

export function useToolDownloads(resetProgress: (job: string) => void) {
  const active = useRef(new Map<ToolName, { cancellation?: Promise<unknown> }>())
  const [downloads, setDownloads] = useState<Partial<Record<ToolName, Download>>>({})
  const [revision, setRevision] = useState(0)

  async function install(name: ToolName, root?: string) {
    if (active.current.has(name)) throw new Error('相同任务正在进行')
    const job: { cancellation?: Promise<unknown> } = {}
    active.current.set(name, job)
    resetProgress(name)
    setDownloads(current => ({ ...current, [name]: { pending: true } }))
    let failure: string | undefined
    try {
      await request('install', { name, root })
      setRevision(current => current + 1)
    } catch (error) {
      failure = errorText(error)
      throw error
    } finally {
      // Let a cancellation request finish before allowing a retry with the same tool name.
      await job.cancellation?.catch(() => {})
      active.current.delete(name)
      setDownloads(current => ({ ...current, [name]: { pending: false, error: failure } }))
    }
  }

  async function cancel(name: ToolName) {
    const job = active.current.get(name)
    if (!job || job.cancellation) return
    setDownloads(current => ({ ...current, [name]: { pending: true, cancelling: true } }))
    const cancellation = request('cancel', { job: name })
    job.cancellation = cancellation
    try {
      await cancellation
    } catch (error) {
      job.cancellation = undefined
      setDownloads(current => ({ ...current, [name]: { pending: true, error: errorText(error) } }))
      throw error
    }
  }

  return { downloads, revision, install, cancel }
}
