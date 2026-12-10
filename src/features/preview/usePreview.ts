import { useEffect, useRef, useState } from 'react'
import { useLoad, type useProgress } from '../../hooks/useAsync'
import { errorText, repository, request, type PreviewInfo, type PreviewSnapshot } from '../../services/api'
import type { useToolDownloads } from '../tools/useToolDownloads'
import { previewBusy, previewForRepository } from './previewState'

type Operation = 'start' | 'stop' | 'restart' | 'install' | 'node'
type Feedback = { root: string; operation?: Operation; error?: string }

const interval = 650
const readSnapshot = () => request<PreviewSnapshot>('previewSnapshot')

async function waitForStop(previous: PreviewSnapshot) {
  const until = Date.now() + 12_000
  while (Date.now() < until) {
    const latest = await readSnapshot()
    if (latest.runId !== previous.runId || !previewBusy(latest)) return latest
    await new Promise(resolve => window.setTimeout(resolve, 250))
  }
  throw new Error('仍在等待进程退出，请稍后刷新状态')
}

export function usePreview(root: string | undefined, refresh: number, events: ReturnType<typeof useProgress>,
  toolDownloads: ReturnType<typeof useToolDownloads>) {
  const environment = useLoad(root ?? null, () => repository<PreviewInfo>(root!, 'previewInfo'), refresh + toolDownloads.revision)
  const status = useLoad(root ?? null, readSnapshot)
  const snapshot = previewForRepository(status.data, root)
  const active = previewBusy(snapshot)
  const [inFlight, setInFlight] = useState<Feedback>()
  const [failure, setFailure] = useState<Feedback>()
  const [feedback, setFeedback] = useState<Feedback>()
  const lock = useRef(false)
  const nodeDownload = toolDownloads.downloads.node
  const ownOperation = inFlight?.root === root ? inFlight?.operation : undefined
  const operation = ownOperation ?? (root && !active && nodeDownload?.pending ? 'node' : undefined)
  const info = environment.data
  const ready = !!info?.nodeVersion && info.dependenciesCurrent
  const refreshEnvironment = environment.reload
  const refreshStatus = status.reload
  const completedInstall = snapshot?.operation === 'install' && !active ? snapshot.runId : undefined
  const statusUnavailable = !!status.error

  useEffect(() => {
    if (!root || (!active && !statusUnavailable)) return
    const timer = window.setInterval(() => {
      if (!lock.current) refreshStatus()
    }, interval)
    return () => window.clearInterval(timer)
  }, [active, root, statusUnavailable, refreshStatus])

  useEffect(() => {
    if (completedInstall !== undefined) refreshEnvironment()
  }, [completedInstall, refreshEnvironment])

  async function run(operation: Operation, task: (root: string) => Promise<void>) {
    if (!root || lock.current) return
    lock.current = true
    setInFlight({ root, operation })
    setFailure(undefined)
    setFeedback(undefined)
    try {
      await task(root)
    } catch (error) {
      setFailure({ root, operation, error: errorText(error) })
      refreshEnvironment()
      refreshStatus()
    } finally {
      lock.current = false
      setInFlight(undefined)
    }
  }

  function start(install = false) {
    if (active || !status.data || status.error || (install ? !info?.nodeVersion : !ready)) return
    return run(install ? 'install' : 'start', async root => {
      status.replace(await repository<PreviewSnapshot>(root, install ? 'previewInstall' : 'previewStart'))
      if (install) refreshEnvironment()
    })
  }

  function stop(restart = false) {
    if (!snapshot || !active || (restart && snapshot.phase !== 'running')) return
    return run(restart ? 'restart' : 'stop', async root => {
      await request('previewStop', { root, runId: snapshot.runId })
      const latest = await waitForStop(snapshot)
      status.replace(latest)
      if (restart) {
        if (latest.runId !== snapshot.runId || latest.phase !== 'stopped') {
          throw new Error(latest.detail ?? '预览进程已变更，请重新启动')
        }
        status.replace(await repository<PreviewSnapshot>(root, 'previewStart'))
      }
    })
  }

  function installNode() {
    if (active || nodeDownload?.pending || !info || info.nodeVersion || !status.data || status.error) return
    return run('node', root => toolDownloads.install('node', root))
  }

  async function cancelNode() {
    if (!root || operation !== 'node') return
    try {
      await toolDownloads.cancel('node')
    } catch (error) {
      setFeedback({ root, error: errorText(error) })
    }
  }

  async function open() {
    if (!root || lock.current || snapshot?.phase !== 'running' || !snapshot.url) return
    setFeedback(undefined)
    try {
      await request('openUrl', { url: snapshot.url })
    } catch (error) {
      setFeedback({ root, error: errorText(error) })
    }
  }

  function reload() {
    setFailure(undefined)
    refreshEnvironment()
    refreshStatus()
  }

  const ownFailure = failure?.root === root ? failure : undefined
  const failed = ownFailure?.operation === 'start' || ownFailure?.operation === 'restart' || snapshot?.phase === 'failed'
  const needsInstall = snapshot?.phase === 'failed' && snapshot.operation === 'install'
  const issue = ownFailure?.error ?? snapshot?.detail ?? status.error ?? environment.error
  let label: string
  if (operation === 'restart') label = '正在重启'
  else if (operation === 'stop') label = '正在停止'
  else if (operation === 'node') label = '正在准备 Node.js'
  else if (operation === 'install' || snapshot?.phase === 'installing') label = '正在安装依赖'
  else if (operation === 'start' || snapshot?.phase === 'starting') label = '正在启动'
  else if (snapshot?.phase === 'running') label = '运行中'
  else if (failed) label = needsInstall ? '依赖安装失败' : '预览失败'
  else if (environment.error || status.error) label = '检查失败'
  else if (!info || !status.data) label = '正在检查环境'
  else label = ready ? '未启动' : '环境未就绪'

  return {
    info, snapshot, ready, label, issue, failed, needsInstall, operation, busy: !!inFlight || operation === 'node',
    loading: operation !== undefined || snapshot?.phase === 'starting' || snapshot?.phase === 'installing'
      || (!issue && (!status.data || !info)),
    running: snapshot?.phase === 'running',
    canStart: ready && !!status.data && !status.error && !active && !inFlight,
    canInstall: !!info?.nodeVersion && !!status.data && !status.error && !active && !inFlight,
    canDownload: !!info && !info.nodeVersion && !!status.data && !status.error && !active && !inFlight && !nodeDownload?.pending,
    canCancelDownload: !!nodeDownload?.pending && !nodeDownload.cancelling && !!events.progress.node && events.progress.node.stage !== 'done',
    cancellingDownload: !!nodeDownload?.cancelling,
    canStop: active && !inFlight,
    progress: operation === 'node' ? events.progress.node : undefined,
    feedback: feedback?.root === root ? feedback?.error : undefined,
    checkingFailed: !!environment.error || !!status.error,
    start, stop, installNode, cancelNode, open, reload,
  }
}
