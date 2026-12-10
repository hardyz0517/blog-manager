import * as Tooltip from '@radix-ui/react-tooltip'
import * as Tabs from '@radix-ui/react-tabs'
import { ArrowLeft, BookOpenText, Files, GitPullRequest, History, LayoutGrid, PanelLeftClose, PanelLeftOpen, Settings, type LucideIcon } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { IconButton } from '../components/ui'
import type { Page } from './context'
import { settingsSections } from './settingsSections'

export const pageDetails = {
  workspace: { title: '工作台', icon: LayoutGrid },
  content: { title: '内容', icon: Files },
  changes: { title: '更改', icon: GitPullRequest },
  history: { title: '历史', icon: History },
  settings: { title: '设置', icon: Settings },
} satisfies Record<Page, { title: string; icon: LucideIcon }>

const mainPages = ['workspace', 'content', 'changes', 'history'] as const
const collapsedKey = 'blogmanager.sidebar.collapsed'

export function useSidebar() {
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(collapsedKey) === '1' }
    catch { return false }
  })
  return {
    collapsed,
    toggle() {
      const next = !collapsed
      setCollapsed(next)
      try { localStorage.setItem(collapsedKey, next ? '1' : '0') }
      catch { /* A storage failure should not prevent toggling the sidebar. */ }
    },
  }
}

export function Sidebar({ collapsed, toggle, page, go, changeCount, backFromSettings }: {
  collapsed: boolean; toggle: () => void; page: Page; go: (page: Page) => void
  changeCount: number; backFromSettings: () => void
}) {
  function pageButton(value: Page) {
    const { title, icon: Icon } = pageDetails[value]
    const count = value === 'changes' ? changeCount : 0
    const label = count ? `${title} · ${count} 个文件` : title
    return <SidebarTip key={value} label={label} enabled={collapsed}>
      <button type="button" className="sidebar-link" aria-label={label} aria-current={page === value ? 'page' : undefined} onClick={() => go(value)}>
        <Icon size={17} strokeWidth={1.8} aria-hidden /><span className="sidebar-text">{title}</span>
        {count > 0 && <small className="sidebar-count" aria-hidden>{collapsed && count > 9 ? '9+' : count}</small>}
      </button>
    </SidebarTip>
  }

  return <aside className="sidebar" aria-label="侧边栏">
    <div className="sidebar-heading">
      <div className="app-title" data-tauri-drag-region="deep">
        <BookOpenText size={19} strokeWidth={1.8} aria-hidden /><span className="sidebar-text">BlogManager</span>
      </div>
      <IconButton className="sidebar-toggle" label={collapsed ? '展开侧边栏' : '折叠侧边栏'} onClick={toggle}>
        {collapsed ? <PanelLeftOpen size={17} aria-hidden /> : <PanelLeftClose size={17} aria-hidden />}
      </IconButton>
    </div>
    {page === 'settings' ? <>
      <div className="sidebar-group">
        <SidebarTip label="返回" enabled={collapsed}>
          <button type="button" className="sidebar-link settings-back" aria-label="返回" onClick={backFromSettings}>
            <ArrowLeft size={17} aria-hidden /><span className="sidebar-text">返回</span>
          </button>
        </SidebarTip>
      </div>
      <div className="sidebar-label sidebar-text">设置</div>
      <Tabs.List className="sidebar-primary settings-nav" aria-label="设置分类">
        {Object.entries(settingsSections).map(([id, { label, icon: Icon }]) =>
          <SidebarTip key={id} label={label} enabled={collapsed}>
            <Tabs.Trigger className="sidebar-link" value={id} aria-label={label}>
              <Icon size={17} strokeWidth={1.8} aria-hidden /><span className="sidebar-text">{label}</span>
            </Tabs.Trigger>
          </SidebarTip>
        )}
      </Tabs.List>
    </> : <>
      <nav className="sidebar-primary" aria-label="主导航">{mainPages.map(pageButton)}</nav>
      <nav className="sidebar-end" aria-label="辅助导航">{pageButton('settings')}</nav>
    </>}
  </aside>
}

function SidebarTip({ label, enabled, children }: { label: string; enabled: boolean; children: ReactElement }) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    {enabled && <Tooltip.Portal><Tooltip.Content className="tooltip" side="right" sideOffset={8}>{label}</Tooltip.Content></Tooltip.Portal>}
  </Tooltip.Root>
}
