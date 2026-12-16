import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { errorText, onProgress, type Progress } from '../services/api'

type Result<T> = { data?: T; error?: string; loading: boolean }

export function useLoad<T>(key: string | null, load: () => Promise<T>, refresh: number | string = 0) {
  const [result, setResult] = useState<Result<T> & { key: string | null }>({ key: null, loading: false })
  const [revision, setRevision] = useState(0)
  const inFlight = useRef<{ key: string } | null>(null)
  const fetch = useEffectEvent(load)
  const reload = useCallback(() => setRevision(n => n + 1), [])
  const replace = useCallback((data: T) => {
    if (key === null) return
    if (inFlight.current?.key === key) inFlight.current = null
    setResult(previous => previous.key === key ? { key, data, loading: false } : previous)
  }, [key])
  useEffect(() => {
    if (key === null) return
    const request = { key }
    inFlight.current = request
    setResult(previous => ({ key, loading: true, data: previous.key === key ? previous.data : undefined }))
    fetch().then(
      data => {
        if (inFlight.current === request) setResult({ key, data, loading: false })
      },
      error => {
        if (inFlight.current === request) setResult(previous => ({ key, data: previous.data, error: errorText(error), loading: false }))
      },
    )
    return () => { if (inFlight.current === request) inFlight.current = null }
  }, [key, revision, refresh])
  const view = result.key === key ? result : { loading: key !== null, data: undefined, error: undefined }
  return { ...view, reload, replace }
}

export function useAction() {
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const busy = useRef(false)
  async function run<T>(label: string, task: () => Promise<T>, success?: string) {
    if (busy.current) return
    busy.current = true
    setPending(label)
    setError(null)
    setNotice(null)
    try {
      const result = await task()
      if (success) setNotice(success)
      return result
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      busy.current = false
      setPending(null)
    }
  }
  return { pending, error, notice, run, notify: setNotice, clear: () => { setError(null); setNotice(null) } }
}

export function useProgress() {
  const [progress, setProgress] = useState<Record<string, Progress>>({})
  useEffect(() => {
    const subscription = onProgress(update => setProgress(events => ({ ...events, [update.job]: update })))
    return () => { subscription.then(unlisten => unlisten()).catch(() => {}) }
  }, [])
  return { progress, reset: (job: string) => setProgress(events => {
    const next = { ...events }
    delete next[job]
    return next
  }) }
}
