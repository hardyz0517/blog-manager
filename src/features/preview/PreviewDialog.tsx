import * as Collapsible from '@radix-ui/react-collapsible'
import { ChevronRight, Download } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { OverlayScrollbarsComponentRef } from 'overlayscrollbars-react'
import { useApp } from '../../app/context'
import { Button, Message, Modal } from '../../components/ui'
import { ScrollArea } from '../../components/ui/ScrollArea'
import { displayPath, type PreviewSnapshot } from '../../services/api'
import { CopyButton, PreviewActions, PreviewAddress, PreviewStatus } from './PreviewControls'
import { usePreviewContext } from './PreviewProvider'
import { dependenciesLabel, previewLogWindow, type LogPosition } from './previewState'

function SettingRow({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="preview-setting">
    <div><strong>{title}</strong><p className="muted">{description}</p></div>
    {children && <div className="actions wrap">{children}</div>}
  </div>
}

function TechnicalValue({ label, value }: { label: string; value: string }) {
  return <div className="preview-technical-row">
    <dt>{label}</dt>
    <dd><code>{value}</code><CopyButton label={`复制${label}`} value={value} /></dd>
  </div>
}

function PreviewLog({ snapshot }: { snapshot?: PreviewSnapshot }) {
  const area = useRef<OverlayScrollbarsComponentRef>(null)
  const follow = useRef(true)
  const [cleared, setCleared] = useState<LogPosition>()
  const { first, lines } = previewLogWindow(snapshot, cleared)
  const count = snapshot?.logCount
  const pending = snapshot?.phase === 'starting' || snapshot?.phase === 'installing' || snapshot?.phase === 'running'

  useLayoutEffect(() => {
    const scrollToEnd = () => {
      const viewport = area.current?.osInstance()?.elements().viewport ?? area.current?.getElement()
      if (viewport && follow.current) viewport.scrollTop = viewport.scrollHeight
    }
    scrollToEnd()
    const frame = window.requestAnimationFrame(scrollToEnd)
    return () => window.cancelAnimationFrame(frame)
  }, [count])

  return <section className="preview-log-section">
    <div className="section-top">
      <h3>运行日志</h3>
      <div className="actions">
        <CopyButton label="复制显示日志" value={lines.join('\n')} />
        <Button variant="plain" disabled={!lines.length} onClick={() => {
          follow.current = true
          if (snapshot) setCleared({ runId: snapshot.runId, logCount: snapshot.logCount })
        }}>清空显示</Button>
      </div>
    </div>
    <ScrollArea ref={area} label="预览进程日志" className="preview-log" onScroll={viewport => {
      follow.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8
    }}>
      <pre className="log">{lines.length
        ? lines.map((line, index) => <span key={first + index}>{line}{'\n'}</span>)
        : cleared ? '已清空显示，诊断记录仍保留。' : pending ? '正在等待进程输出…' : '暂无运行日志。'}</pre>
    </ScrollArea>
  </section>
}

export function PreviewDialog({ onClose }: { onClose: () => void }) {
  const { repo } = useApp()
  const preview = usePreviewContext()
  const { info, snapshot, operation, progress } = preview
  const port = snapshot?.operation === 'serve' ? snapshot.port : null
  // The run ID also resets the log scroll position when the next process starts.
  return <Modal title="本地预览" description="环境与运行日志" className="preview-dialog" onClose={onClose}
    footer={<><Button onClick={onClose}>关闭面板</Button><PreviewActions /></>}>
    <div className="preview-details">
      <PreviewStatus />
      <Message>{preview.issue}</Message>
      <Message>{preview.feedback}</Message>
      <section className="preview-section">
        <h3>预览环境</h3>
        {info ? <>
          <SettingRow title="Node.js" description={`${info.nodeVersion ?? info.missing ?? '缺少兼容版本'} · 要求 ${info.requirement}`}>
            {operation === 'node' ? <Button disabled={!preview.canCancelDownload} onClick={() => void preview.cancelNode()}>
              {preview.cancellingDownload ? '取消中…' : '取消下载'}
            </Button>
              : info.nodeVersion ? <span className="muted">就绪</span>
                : <Button disabled={!preview.canDownload} onClick={() => void preview.installNode()}><Download size={15} />下载便携 Node.js</Button>}
          </SettingRow>
          {operation === 'node' && <div className="preview-progress">
            <p className="muted">{progress?.detail ?? '正在准备下载…'}</p>
            <progress aria-label="便携 Node.js 下载进度" value={progress?.total ? progress.received : undefined} max={progress?.total ?? undefined} />
          </div>}
          <SettingRow title="博客依赖" description={dependenciesLabel(info)}>
            <Button disabled={!preview.canInstall} onClick={() => void preview.start(true)}>
              {info.dependenciesInstalled ? '重新安装' : '安装依赖'}
            </Button>
          </SettingRow>
        </> : <p className="muted">{preview.checkingFailed ? '暂时无法读取预览环境' : '正在检查 Node.js 与博客依赖…'}</p>}
      </section>
      <section className="preview-section">
        <h3>开发服务器</h3>
        {preview.running ? <PreviewAddress /> : <p className="muted">
          {snapshot?.phase === 'starting' ? '等待开发服务器响应' : '开发服务器未运行'}
        </p>}
      </section>
      <PreviewLog key={snapshot?.runId ?? 0} snapshot={snapshot} />
      <Collapsible.Root className="preview-technical">
        <Collapsible.Trigger asChild>
          <Button variant="plain" className="preview-technical-toggle"><ChevronRight size={15} />技术详情</Button>
        </Collapsible.Trigger>
        <Collapsible.Content className="disclosure-content">
          <dl>
            {info && <TechnicalValue label="依赖安装命令" value={info.installCommand} />}
            {info && <TechnicalValue label="预览启动命令" value={port ? info.previewCommand.replace('<端口>', String(port)) : info.previewCommand} />}
            {repo && <TechnicalValue label="工作目录" value={displayPath(repo.root)} />}
            <TechnicalValue label="监听地址" value="127.0.0.1" />
            <TechnicalValue label={port && !preview.running && snapshot?.phase !== 'starting' ? '上次分配的端口' : '端口'} value={port ? String(port) : '启动时分配'} />
          </dl>
        </Collapsible.Content>
      </Collapsible.Root>
    </div>
  </Modal>
}
