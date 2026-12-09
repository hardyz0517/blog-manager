import { useRef, useState } from 'react'
import type { useAction } from '../../hooks/useAsync'
import { repository, type Change, type Status } from '../../services/api'
import { createStagingQueue } from './stagingQueue'

export function useStaging(root: string | undefined, action: ReturnType<typeof useAction>,
  replaceStatus: (status: Status) => void, reloadStatus: () => void) {
  const session = useRef<{ root: string; queue: ReturnType<typeof createStagingQueue> }>(null)
  const [pending, setPending] = useState<{ root: string; checked: ReadonlyMap<string, boolean> }>()
  const [finished, setFinished] = useState<{ root: string; versions: ReadonlyMap<string, number> }>()

  function stage(file: Change, staged: boolean) {
    if (!root) return
    const intent = { path: file.path, paths: file.oldPath ? [file.path, file.oldPath] : [file.path], staged }
    const enqueue = (queue: ReturnType<typeof createStagingQueue>) => {
      setPending({ root, checked: queue.enqueue(intent, file.index !== '.' && file.index !== '?') })
    }
    if (session.current?.root === root) {
      enqueue(session.current.queue)
      return
    }

    void action.run('正在更新暂存区', async () => {
      const queue = createStagingQueue((paths, staged) => repository<void>(root, 'stage', { paths, staged }))
      session.current = { root, queue }
      enqueue(queue)
      let reconciled = false
      try {
        await queue.reconcile(() => repository<Status>(root, 'status'), status => {
          reconciled = true
          replaceStatus(status)
        })
      } finally {
        if (!reconciled) reloadStatus()
        setFinished(previous => {
          const versions = new Map(previous?.root === root ? previous.versions : undefined)
          for (const path of queue.touched) versions.set(path, (versions.get(path) ?? 0) + 1)
          return { root, versions }
        })
        session.current = null
        setPending(undefined)
      }
    })
  }

  return {
    stage,
    checked: pending?.root === root ? pending?.checked : undefined,
    versions: finished?.root === root ? finished?.versions : undefined,
  }
}
