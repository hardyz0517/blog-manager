import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Square, X, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { IconButton } from '../components/ui'

export function TitleBar({ title, icon: Icon, actions }: {
  title: string; icon: LucideIcon; actions?: ReactNode
}) {
  const [appWindow] = useState(getCurrentWindow)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let disposed = false
    let request = 0
    async function syncMaximized() {
      if (disposed) return
      const id = ++request
      try {
        const value = await appWindow.isMaximized()
        if (!disposed && id === request) setMaximized(value)
      } catch (error) {
        if (!disposed) console.error('读取窗口状态失败', error)
      }
    }

    const resize = appWindow.onResized(() => void syncMaximized())
    void resize.then(() => syncMaximized(), error => {
      if (!disposed) console.error('订阅窗口尺寸失败', error)
      return syncMaximized()
    })
    return () => {
      disposed = true
      void resize.then(unlisten => unlisten(), () => {})
    }
  }, [appWindow])

  return <header className="title-bar">
    <div className="title-bar-drag" data-tauri-drag-region="deep">
      <Icon size={19} aria-hidden />
      <h1>{title}</h1>
    </div>
    {actions && <div className="actions title-bar-actions">{actions}</div>}
    <div className="window-controls" role="group" aria-label="窗口控制">
      <IconButton label="最小化" onClick={() => void appWindow.minimize().catch(reportWindowError)}><Minus size={14} aria-hidden /></IconButton>
      <IconButton label={maximized ? '还原' : '最大化'} onClick={() => void appWindow.toggleMaximize().catch(reportWindowError)}>
        {maximized ? <Copy size={13} aria-hidden /> : <Square size={12} aria-hidden />}
      </IconButton>
      <IconButton className="window-close" label="关闭窗口" onClick={() => void appWindow.close().catch(reportWindowError)}><X size={16} aria-hidden /></IconButton>
    </div>
  </header>
}

function reportWindowError(error: unknown) {
  console.error('窗口操作失败', error)
}
