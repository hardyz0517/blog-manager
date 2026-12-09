import { ArrowRight, ArrowUpRight, Check, CircleAlert, Copy, LoaderCircle, Play, RotateCw, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, IconButton } from '../../components/ui'
import { usePreviewContext } from './PreviewProvider'
import { dependenciesLabel } from './previewState'

export function CopyButton({ label, value }: { label: string; value: string }) {
  const [result, setResult] = useState<{ value: string; copied: boolean }>()
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [result])

  const copied = result?.value === value && result.copied
  const failed = result?.value === value && !result.copied
  const feedback = copied ? '已复制' : failed ? '复制失败，可选中文字后手动复制' : ''
  return <span className="preview-copy">
    <IconButton label={feedback || label} disabled={!value} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value)
        setResult({ value, copied: true })
      } catch {
        setResult({ value, copied: false })
      }
    }}>{copied ? <Check size={15} /> : failed ? <CircleAlert size={15} className="text-error" /> : <Copy size={15} />}</IconButton>
    <span role="status" className="sr-only">{feedback}</span>
  </span>
}

export function PreviewStatus() {
  const preview = usePreviewContext()
  return <div className="preview-status" role="status">
    {preview.loading ? <LoaderCircle size={14} className="spin" aria-hidden />
      : <i className={`signal ${preview.running ? 'preview-signal--running' : preview.failed || preview.checkingFailed ? 'signal--error' : ''}`} aria-hidden />}
    <span>{preview.label}</span>
  </div>
}

export function PreviewAddress() {
  const preview = usePreviewContext()
  const url = preview.running ? preview.snapshot?.url : undefined
  return url && <div className="preview-address">
    <code>{url}</code><CopyButton label="复制预览地址" value={url} />
  </div>
}

export function PreviewActions({ showDetails, primaryVariant = 'primary' }: {
  showDetails?: () => void; primaryVariant?: 'primary' | 'secondary'
}) {
  const preview = usePreviewContext()
  if (preview.running) return <>
    <Button variant={primaryVariant} disabled={preview.busy || !preview.snapshot?.url} onClick={() => void preview.open()}>打开预览<ArrowUpRight size={14} /></Button>
    <Button disabled={!preview.canStop} onClick={() => void preview.stop()}><Square size={13} />停止</Button>
    <IconButton label="重启预览" disabled={!preview.canStop} onClick={() => void preview.stop(true)}><RotateCw size={15} /></IconButton>
  </>
  if (preview.snapshot?.phase === 'starting' || preview.snapshot?.phase === 'installing') {
    return <Button disabled={!preview.canStop} onClick={() => void preview.stop()}>
      {preview.snapshot.phase === 'starting' ? '取消启动' : '取消安装'}
    </Button>
  }
  if (preview.busy) return null
  if (preview.checkingFailed) return <Button onClick={preview.reload}>重新检查</Button>
  if (preview.canStart) return <Button variant={primaryVariant} onClick={() => void preview.start()}>
    <Play size={15} />{preview.failed && !preview.needsInstall ? '重试启动' : '启动预览'}
  </Button>
  if (showDetails && preview.info && !preview.ready) {
    return <Button onClick={showDetails}>{preview.needsInstall ? '重新准备环境' : '准备预览环境'}</Button>
  }
  return null
}

export function PreviewPanel({ showDetails }: { showDetails: () => void }) {
  const preview = usePreviewContext()
  const reason = preview.info && !preview.ready && !preview.running && !preview.loading
    ? !preview.info.nodeVersion ? '需要兼容的 Node.js 和 npm' : dependenciesLabel(preview.info)
    : undefined
  return <section className="workspace-card preview-panel">
    <div className="section-top"><h2>本地预览</h2></div>
    <PreviewStatus />
    <div className="preview-panel-info">
      <PreviewAddress />
      {(preview.issue || preview.feedback) && <p className="text-error">{preview.feedback || preview.issue}</p>}
      {reason && !preview.issue && <p className="muted">{reason}</p>}
    </div>
    <div className="actions wrap preview-panel-actions"><PreviewActions showDetails={showDetails} primaryVariant="secondary" /></div>
    <div className="workspace-card-footer">
      <Button variant="plain" onClick={showDetails}>环境与运行日志<ArrowRight size={14} /></Button>
    </div>
  </section>
}
