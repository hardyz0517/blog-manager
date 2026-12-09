type StageIntent = { path: string; paths: string[]; staged: boolean; refreshIndex?: boolean }
type StageChange = { intent: StageIntent; initiallyStaged: boolean }
type WriteBatch = (paths: string[], staged: boolean) => Promise<void>

export function createStagingQueue(write: WriteBatch) {
  const queued = new Map<string, StageIntent>()
  const checked = new Map<string, boolean>()
  const touched = new Set<string>()
  let writes = Promise.resolve()
  let draining = false
  let failure: { error: unknown } | undefined

  async function drain() {
    while (queued.size) {
      const batch: StageIntent[] = []
      for (const intent of queued.values()) {
        if (batch.length && batch[0].staged !== intent.staged) break
        batch.push(intent)
        queued.delete(intent.path)
      }
      const paths = [...new Set(batch.flatMap(intent => intent.paths))]
      for (const path of paths) touched.add(path)
      try {
        await write(paths, batch[0].staged)
      } catch (error) {
        failure ??= { error }
      }
    }
    draining = false
  }

  function enqueueBatch(changes: StageChange[]) {
    for (const { intent, initiallyStaged } of changes) {
      checked.set(intent.path, intent.staged)
      queued.delete(intent.path)
      // A toggle back to the displayed Git state needs no write if this path
      // has never been sent to Git and no queued rename will affect it.
      const affectsPath = (other: StageIntent) => other.paths.some(path => intent.paths.includes(path))
      if (intent.refreshIndex || intent.staged !== initiallyStaged || intent.paths.some(path => touched.has(path)) ||
          [...queued.values()].some(affectsPath)) {
        queued.set(intent.path, intent)
      }
    }
    if (!draining && queued.size) {
      draining = true
      writes = writes.then(drain)
    }
    return new Map(checked)
  }

  return {
    enqueue(intent: StageIntent, initiallyStaged: boolean) {
      return enqueueBatch([{ intent, initiallyStaged }])
    },
    enqueueBatch,
    async reconcile<T>(read: () => Promise<T>, apply: (status: T) => void) {
      for (;;) {
        const checkpoint = writes
        await checkpoint
        if (checkpoint !== writes) continue
        try {
          const status = await read()
          if (checkpoint !== writes) continue
          apply(status)
        } catch (error) {
          if (checkpoint !== writes) continue
          throw failure ? failure.error : error
        }
        if (failure) throw failure.error
        return
      }
    },
    touched,
  }
}
