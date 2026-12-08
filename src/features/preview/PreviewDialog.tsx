import { ArrowUpRight, Download, Play, RotateCw, Square, Terminal } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import { useApp } from '../../app/context'
import { Button, Message, Modal, Pending } from '../../components/ui'
import { ScrollArea } from '../../components/ui/ScrollArea'
import { useAction, useLoad } from '../../hooks/useAsync'
import { repository, request, type PreviewInfo, type PreviewSnapshot } from '../../services/api'

export function PreviewDialog({ onClose }: { onClose: () => void }) {
  const { repo, events } = useApp()
  const root = repo!.root
  const info = useLoad(root, () => repository<PreviewInfo>(root, 'previewInfo'))
  const status = useLoad('preview-snapshot', () => request<PreviewSnapshot>('previewSnapshot'))
  const local = useAction()
  const [restart, setRestart] = useState(false)
  const phase = status.data?.phase
  const working = phase === 'starting' || phase === 'running' || phase === 'installing'
  const nodeDownload = local.pending === '安装便携 Node.js'
  const progress = events.progress.node
  const refreshStatus = status.reload
  const onPhaseChanged = useEffectEvent((currentPhase: typeof phase, restartRequested: boolean) => {
    if (currentPhase === 'installed') info.reload()
    if (currentPhase === 'stopped' && restartRequested) { setRestart(false); void start(false) }
  })

  useEffect(() => {
    const timer = window.setInterval(refreshStatus, 750)
    return () => window.clearInterval(timer)
  }, [refreshStatus])
  useEffect(() => {
    onPhaseChanged(phase, restart)
  }, [phase, restart])

  async function start(install: boolean) {
    await local.run(install ? '准备依赖安装' : '启动开发服务器', () => repository(root, install ? 'previewInstall' : 'previewStart'))
    status.reload()
  }
  async function stop(andRestart: boolean) {
    await local.run('停止进程', async () => {
      await request('previewStop')
      setRestart(andRestart)
    })
    status.reload()
  }
  async function installNode() {
    events.reset('node')
    await local.run('安装便携 Node.js', () => request('install', { name: 'node', root }))
    info.reload()
  }

  const labels = { idle: '未启动', starting: '正在启动', running: '运行中', installing: '正在安装依赖', stopped: '已停止', installed: '依赖已安装', failed: '失败' }
  return <Modal title="本地预览" description="开发服务器仅监听 127.0.0.1。生产部署由 GitHub Pages 工作流执行。" onClose={onClose}>
    <div className="form-stack">
      <Message>{info.error || status.error || local.error || status.data?.detail}</Message>
      {info.loading && !info.data && <Pending />}
      {info.data && <>
        <div className="preview-info">
          <strong>Node.js</strong><span>{info.data.nodeVersion ?? info.data.missing} · 要求 {info.data.requirement}</span>
          <strong>博客依赖</strong><span>{info.data.dependenciesCurrent ? '与锁文件一致' : '需要执行 npm ci'}</span>
          <strong>预览状态</strong><span>{phase ? labels[phase] : '正在检查'}</span>
        </div>
        {!info.data.nodeVersion && <div className="actions">
          <Button disabled={!!local.pending || working} onClick={() => void installNode()}><Download size={16} />{nodeDownload ? progress?.detail ?? local.pending : '下载便携 Node.js'}</Button>
          {nodeDownload && <Button onClick={() => request('cancel', { job: 'node' }).catch(() => {})}>取消</Button>}
          {nodeDownload && progress?.total && <progress value={progress.received} max={progress.total} />}
        </div>}
        <div className="preview-commands">
          <div><code>{info.data.installCommand}</code><Button disabled={working || !info.data.nodeVersion || !!local.pending} onClick={() => void start(true)}>安装依赖</Button></div>
          <div><code>{info.data.previewCommand}</code><Button variant="primary" disabled={working || !info.data.dependenciesCurrent || !!local.pending} onClick={() => void start(false)}><Play size={15} />启动预览</Button></div>
        </div>
      </>}
      {(working || status.data?.logs.length) ? <div className="preview-output">
        <div className="section-top"><h3><Terminal size={16} />运行日志</h3>{phase === 'running' && <code>{status.data?.url}</code>}</div>
        <ScrollArea label="预览进程日志" className="preview-log" horizontal>
          <pre className="log">{status.data?.logs.join('\n') || '正在等待输出…'}</pre>
        </ScrollArea>
      </div> : null}
      <footer className="modal-actions">
        <Button onClick={onClose}>关闭面板</Button>
        {working && <Button disabled={!!local.pending} onClick={() => void stop(false)}><Square size={14} />停止</Button>}
        {phase === 'running' && <><Button disabled={!!local.pending} onClick={() => void stop(true)}><RotateCw size={15} />重启</Button>
          <Button variant="primary" onClick={() => void local.run('打开本地预览', () => request('openUrl', { url: status.data?.url }))}>打开预览<ArrowUpRight size={15} /></Button></>}
      </footer>
    </div>
  </Modal>
}
