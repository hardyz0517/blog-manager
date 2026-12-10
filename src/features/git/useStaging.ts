import { useRef, useState } from 'react'
import type { useAction } from '../../hooks/useAsync'
import { repository, type Change, type Status } from '../../services/api'
import { createStagingQueue } from './stagingQueue'
import { indexChanged } from './changes'

export function useStaging(root: string | undefined, action: ReturnType<typeof useAction>,
  readStatus: (root: string) => Promise<Status>, replaceStatus: (root: string, status: Status) => void, reloadStatus: () => void) {
  const session = useRef<{ root: string; queue: ReturnType<typeof createStagingQueue> }>(null)
  const [pending, setPending] = useState<{ root: string; checked: ReadonlyMap<string, boolean> }>()

  function stage(files: readonly Change[], staged: boolean) {
    if (!root || !files.length) return
    const changes = files.map(file => {
      const initiallyStaged = indexChanged(file)
      const rename = (staged ? file.worktree : file.index) === 'R'
      return {
        initiallyStaged,
        intent: {
          path: file.path,
          paths: rename && file.oldPath ? [file.path, file.oldPath] : [file.path],
          staged,
          refreshIndex: staged && initiallyStaged && file.worktree !== '.',
        },
      }
    })
    const enqueue = (queue: ReturnType<typeof createStagingQueue>) => {
      setPending({ root, checked: queue.enqueueBatch(changes) })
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
        await queue.reconcile(() => readStatus(root), status => {
          reconciled = true
          replaceStatus(root, status)
        })
      } finally {
        if (!reconciled) reloadStatus()
        session.current = null
        setPending(undefined)
      }
    })
  }

  return {
    stage,
    checked: pending?.root === root ? pending?.checked : undefined,
  }
}
