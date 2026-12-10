import { useCallback, useEffect, useRef, useState } from 'react'
import { errorText, onGitChange, repository, request, type Status } from '../../services/api'

const cooldown = 1500
const pageMaxAge = 15_000
const recoveryInterval = 30_000

type Snapshot = {
  root: string
  data?: Status
  error?: string
  loading: boolean
  revision: number
  paths: ReadonlyMap<string, number>
}

type Session = {
  root: string
  dirty: boolean
  urgent: boolean
  all: boolean
  paths: Set<string>
  checkedAt: number
  loading: boolean
  timer?: number
}

function emptySnapshot(root: string): Snapshot {
  return { root, loading: true, revision: 0, paths: new Map() }
}

export function useGitStatus(root: string | undefined, page: string, visible: boolean, focused: boolean, busy: boolean, refreshProfile: () => void) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [wake, schedule] = useState(0)
  const session = useRef<Session>(null)
  const reads = useRef(new Map<string, Promise<unknown>>())

  const read = useCallback((root: string) => {
    // Staging reconciliation and automatic checks share the same read queue.
    const queue = reads.current
    const load = () => repository<Status>(root, 'status')
    const result = (queue.get(root) ?? Promise.resolve()).then(load, load)
    const done = () => { if (queue.get(root) === result) queue.delete(root) }
    queue.set(root, result)
    void result.then(done, done)
    return result
  }, [])

  const reload = useCallback(() => {
    const current = session.current
    if (!current) return
    current.dirty = current.urgent = current.all = true
    current.paths.clear()
    schedule(value => value + 1)
  }, [])

  const replace = useCallback((root: string, data: Status) => {
    if (session.current?.root !== root) return
    setSnapshot(previous => ({
      ...(previous?.root === root ? previous : emptySnapshot(root)),
      data, error: undefined, loading: false,
    }))
  }, [])

  const refreshFetched = useCallback((root: string) => {
    const current = session.current
    if (current?.root !== root) return
    current.dirty = current.urgent = true
    schedule(value => value + 1)
  }, [])

  useEffect(() => {
    if (!root) return
    const current: Session = { root, dirty: true, urgent: true, all: false, paths: new Set(), checkedAt: 0, loading: false }
    session.current = current
    setSnapshot(emptySnapshot(root))
    const subscription = onGitChange(change => {
      if (session.current !== current || change.root !== root) return
      current.dirty = true
      const paths = change.paths.map(path => path.toLowerCase())
      if (change.all || paths.some(path => path === 'blogmanager.json' || path === 'docusaurus.config.ts')) refreshProfile()
      if (change.all || paths.some(path => path.split('/').includes('.gitattributes'))) current.all = true
      for (const path of paths) {
        if (current.all || current.paths.size >= 256) {
          current.all = true
          current.paths.clear()
          break
        }
        current.paths.add(path)
      }
      schedule(value => value + 1)
    })
    // Listen before registering the native watcher. Recheck after registration to cover that gap.
    void subscription.then(async () => {
      if (session.current !== current) return
      await request('watchRepository', { root })
      if (session.current === current) {
        current.dirty = current.all = true
        schedule(value => value + 1)
      }
    }).catch(() => {})
    return () => {
      session.current = null
      window.clearTimeout(current.timer)
      void subscription.then(stop => stop(), () => {})
    }
  }, [root, refreshProfile])

  useEffect(() => {
    if (!visible || !['workspace', 'changes', 'history'].includes(page)) return
    const current = session.current
    if (!current) return
    // Check once when returning to the repo, including changes missed by the watcher.
    if (!current.loading && (current.dirty || Date.now() - current.checkedAt >= pageMaxAge)) {
      current.dirty = current.urgent = true
      if (Date.now() - current.checkedAt >= pageMaxAge) current.all = true
      schedule(value => value + 1)
    }
    const timer = window.setInterval(() => {
      if (current.loading || current.dirty || Date.now() - current.checkedAt < recoveryInterval) return
      // Filesystem notifications can be lost, especially around directory replacement.
      current.dirty = current.all = true
      schedule(value => value + 1)
    }, recoveryInterval)
    return () => window.clearInterval(timer)
  }, [root, page, visible, focused])

  useEffect(() => {
    const current = session.current
    if (!root || current?.root !== root || busy || !current.dirty || current.loading || (!visible && !current.urgent)) return
    const delay = current.urgent ? 0 : Math.max(0, current.checkedAt + cooldown - Date.now())
    current.timer = window.setTimeout(async () => {
      const { paths, all } = current
      current.paths = new Set()
      current.dirty = current.urgent = current.all = false
      current.loading = true
      setSnapshot(previous => previous?.root === root ? { ...previous, loading: true } : emptySnapshot(root))
      try {
        const data = await read(root)
        if (session.current !== current) return
        setSnapshot(previous => {
          const before = previous?.root === root ? previous : emptySnapshot(root)
          const versions = new Map<string, number>()
          const affects = (path: string | undefined) => {
            if (!path) return false
            if (paths.has(path)) return true
            for (let separator = path.lastIndexOf('/'); separator > 0; separator = path.lastIndexOf('/', separator - 1)) {
              if (paths.has(path.slice(0, separator))) return true
            }
            return false
          }
          for (const file of data.changes) {
            const path = file.path.toLowerCase()
            const changed = affects(path) || affects(file.oldPath?.toLowerCase())
            const version = (before.paths.get(path) ?? 0) + Number(changed)
            if (version) versions.set(path, version)
          }
          return { root, data, loading: false, revision: before.revision + Number(all), paths: versions }
        })
      } catch (error) {
        if (session.current !== current) return
        for (const path of paths) current.paths.add(path)
        current.all ||= all
        setSnapshot(previous => ({
          ...(previous?.root === root ? previous : emptySnapshot(root)),
          error: errorText(error), loading: false,
        }))
      } finally {
        current.loading = false
        current.checkedAt = Date.now()
        if (session.current === current && current.dirty) schedule(value => value + 1)
      }
    }, delay)
    return () => window.clearTimeout(current.timer)
  }, [root, visible, wake, busy, read])

  const view = snapshot?.root === root ? snapshot : undefined
  return { ...view, loading: view?.loading ?? !!root, reload, read, replace, refreshFetched }
}
