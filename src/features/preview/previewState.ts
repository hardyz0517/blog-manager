import type { PreviewInfo, PreviewSnapshot } from '../../services/api'

export function previewBusy(snapshot?: PreviewSnapshot) {
  return snapshot?.phase === 'starting' || snapshot?.phase === 'running' || snapshot?.phase === 'installing'
}

export function previewForRepository(snapshot: PreviewSnapshot | undefined, root: string | undefined) {
  return root && snapshot?.root === root ? snapshot : undefined
}

export function dependenciesLabel(info: PreviewInfo) {
  if (info.dependenciesCurrent) return '与锁文件一致'
  return info.dependenciesInstalled ? '已安装，需按当前锁文件重新安装' : '尚未安装'
}

export type LogPosition = Pick<PreviewSnapshot, 'runId' | 'logCount'>

export function previewLogWindow(snapshot?: PreviewSnapshot, cleared?: LogPosition) {
  if (!snapshot) return { first: 0, lines: [] }
  const first = snapshot.logCount - snapshot.logs.length
  const hidden = cleared?.runId === snapshot.runId ? Math.max(0, cleared.logCount - first) : 0
  return { first: first + hidden, lines: snapshot.logs.slice(hidden) }
}
