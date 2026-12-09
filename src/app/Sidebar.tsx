import * as Tooltip from '@radix-ui/react-tooltip'
import { ArrowUpRight, BookOpenText, CircleHelp, Files, FolderGit2, GitPullRequest, History, LayoutGrid, PanelLeftClose, PanelLeftOpen, Plus, Settings2, type LucideIcon } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { Button, IconButton } from '../components/ui'
import { Select } from '../components/ui/Select'
import { displayPath, type Repository } from '../services/api'
import type { Page } from './context'

export const pageDetails = {
  workspace: { title: '工作台', icon: LayoutGrid },
  content: { title: '内容', icon: Files },
  changes: { title: '更改', icon: GitPullRequest },
  history: { title: '历史', icon: History },
  settings: { title: '设置', icon: Settings2 },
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

export function Sidebar({ collapsed, toggle, page, go, repo, repositories, changeCount, busy, activate, openGuide }: {
  collapsed: boolean; toggle: () => void; page: Page; go: (page: Page) => void
  repo?: Repository; repositories: Repository[]; changeCount: number; busy: boolean
  activate: (root: string) => void; openGuide: () => void
}) {
  const repositoryOptions = repositories.map(item => ({ value: item.root, label: item.name, title: displayPath(item.root) }))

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
    <div className="sidebar-group">
      <div className="sidebar-label sidebar-text">仓库</div>
      {repo ? <SidebarTip label={repo.name} enabled={collapsed}>
        <div className="repo-picker">
          <Select label={`当前仓库 · ${repo.name}`} value={repo.root} title={collapsed ? undefined : displayPath(repo.root)}
            disabled={busy} icon={<FolderGit2 size={17} aria-hidden />} onChange={activate} options={repositoryOptions} />
        </div>
      </SidebarTip> : <SidebarTip label="添加仓库" enabled={collapsed}>
        <Button className="repo-add" aria-label="添加仓库" onClick={() => go('settings')}>
          <FolderGit2 size={17} aria-hidden /><span className="sidebar-text">添加仓库</span><Plus size={14} aria-hidden />
        </Button>
      </SidebarTip>}
    </div>
    <nav className="sidebar-primary" aria-label="主导航">{mainPages.map(pageButton)}</nav>
    <nav className="sidebar-end" aria-label="辅助导航">
      <SidebarTip label="使用说明" enabled={collapsed}>
        <button type="button" className="sidebar-link guide-link" aria-label="使用说明" onClick={openGuide}>
          <CircleHelp size={17} aria-hidden /><span className="sidebar-text">使用说明</span><ArrowUpRight size={13} aria-hidden />
        </button>
      </SidebarTip>
      {pageButton('settings')}
    </nav>
  </aside>
}

function SidebarTip({ label, enabled, children }: { label: string; enabled: boolean; children: ReactElement }) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    {enabled && <Tooltip.Portal><Tooltip.Content className="tooltip" side="right" sideOffset={8}>{label}</Tooltip.Content></Tooltip.Portal>}
  </Tooltip.Root>
}
