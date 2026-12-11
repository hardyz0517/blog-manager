import { useEffect, useRef } from 'react'
import { repository } from '../../services/api'

const period = 180_000
const maxDelay = 1_800_000

export function useAutoFetch(root: string | undefined, enabled: boolean, idle: boolean, lastFetch: string | null | undefined, refresh: (root: string) => void) {
  const attempts = useRef(new Map<string, { pending: boolean; delay: number; next: number }>())

  useEffect(() => {
    if (!root || !enabled || !idle) return
    const repo = root
    const attempt = attempts.current.get(root) ?? { pending: false, delay: period, next: 0 }
    attempts.current.set(root, attempt)
    let active = true
    let timer: number | undefined

    function schedule() {
      const next = Math.max(attempt.next, (Date.parse(lastFetch ?? '') || 0) + period)
      timer = window.setTimeout(run, Math.max(0, next - Date.now()))
    }

    async function run() {
      if (attempt.pending) {
        timer = window.setTimeout(run, 1000)
        return
      }
      attempt.pending = true
      try {
        await repository(repo, 'autoFetch')
        attempt.delay = period
      } catch {
        attempt.delay = Math.min(attempt.delay * 2, maxDelay)
      } finally {
        refresh(repo)
        attempt.next = Date.now() + attempt.delay
        attempt.pending = false
        if (active) schedule()
      }
    }

    schedule()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [root, enabled, idle, lastFetch, refresh])
}
