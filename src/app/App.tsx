import { lazy, Suspense, useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ArrowUpRight, BookOpenText, CheckCircle2, CircleHelp, Files, FolderGit2, GitBranch, GitPullRequest, History, LayoutGrid, Plus, Settings2, X } from 'lucide-react'
import { AppContext, type Location, type Page } from './context'
import { Button, Empty, IconButton, Message, Pending } from '../components/ui'
import { Select } from '../components/ui/Select'
import { ScrollArea } from '../components/ui/ScrollArea'
import { useAction, useLoad, useProgress } from '../hooks/useAsync'
import { displayPath, repository, request, type Kind, type Profile, type Settings, type Status } from '../services/api'
import { Workspace } from '../pages/Workspace'
import { Content } from '../pages/Content'
import { CreateContent } from '../features/content/CreateContent'
import { PreviewDialog } from '../features/preview/PreviewDialog'

const Changes = lazy(() => import('../pages/Changes').then(module => ({ default: module.Changes })))
const HistoryPage = lazy(() => import('../pages/History').then(module => ({ default: module.HistoryPage })))
const SettingsPage = lazy(() => import('../pages/Settings').then(module => ({ default: module.SettingsPage })))

const navigation = [
  { page: 'workspace', title: '工作台', icon: LayoutGrid },
  { page: 'content', title: '内容', icon: Files },
  { page: 'changes', title: '更改', icon: GitPullRequest },
  { page: 'history', title: '历史', icon: History },
  { page: 'settings', title: '设置', icon: Settings2 },
] as const

export function App() {
  const [location, go] = useState<Location>({ page: 'workspace' })
  const [createKind, setCreateKind] = useState<Kind>()
  const [preview, setPreview] = useState(false)
  const [cached, setCached] = useState<Settings>()
  const [revision, setRevision] = useState(0)
  const settingsLoad = useLoad('settings', () => request<Settings>('settings').then(value => { setCached(value); return value }))
  const settings = cached ?? settingsLoad.data
  const repo = settings?.repositories.find(value => value.root === settings.active)
  const status = useLoad(repo?.root ?? null, () => repository<Status>(repo!.root, 'status'))
  const profile = useLoad(repo?.root ?? null, () => repository<Profile>(repo!.root, 'profile'))
  const action = useAction()
  const events = useProgress()
  const clearFeedback = action.clear
  const refreshStatus = status.reload
  const refreshProfile = profile.reload

  function reload() {
    settingsLoad.reload()
    status.reload()
    profile.reload()
    setRevision(value => value + 1)
  }

  useEffect(() => {
    const update = () => {
      refreshStatus()
      refreshProfile()
      setRevision(value => value + 1)
    }
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [refreshStatus, refreshProfile])

  const [toast, setToast] = useState<string | null>(null)
  useEffect(() => {
    if (!action.notice) return
    setToast(action.notice)
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [action.notice])

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const render = () => {
      const theme = settings?.theme === 'dark' || settings?.theme === 'system' && query.matches ? 'dark' : 'light'
      document.documentElement.dataset.theme = theme
      void getCurrentWindow().setTheme(theme).catch(() => { /* Some window managers do not expose theme control. */ })
    }
    render()
    query.addEventListener('change', render)
    return () => query.removeEventListener('change', render)
  }, [settings?.theme])

  async function activate(root: string) {
    const selected = await action.run('切换仓库', () => request<Settings>('activate', { root }))
    if (selected) { setCached(selected); go({ page: 'workspace' }) }
  }

  const context = settings && {
    settings, repo, status: status.data, statusError: status.error, statusLoading: status.loading,
    profile: profile.data, action, events, location, go, saveSettings: setCached, reload, revision,
    create: setCreateKind, showPreview: () => setPreview(true),
  }
  const title = navigation.find(nav => nav.page === location.page)!.title
  const pages: Record<Page, React.ReactNode> = { workspace: <Workspace />, content: <Content />, changes: <Changes />, history: <HistoryPage />, settings: <SettingsPage /> }

  return <div className="app-shell">
    <aside className="sidebar" aria-label="主导航">
      <div className="app-title"><span className="app-mark"><BookOpenText size={19} strokeWidth={1.9} /></span> BlogManager</div>
      <div className="sidebar-group">
        <div className="sidebar-label">仓库</div>
        <div className="repo-picker">
          {repo && settings ? <Select label="当前仓库" value={repo.root} title={displayPath(repo.root)} disabled={!!action.pending}
            icon={<FolderGit2 size={17} aria-hidden />} onChange={root => void activate(root)}
            options={settings.repositories.map(item => ({ value: item.root, label: item.name, title: displayPath(item.root) }))} /> :
            <Button className="repo-add" onClick={() => go({ page: 'settings' })}><FolderGit2 size={17} />添加仓库<Plus size={14} /></Button>}
        </div>
      </div>
      <nav>
        {navigation.map(({ page, title, icon: Icon }) => <button key={page} onClick={() => go({ page })} aria-current={location.page === page ? 'page' : undefined}>
          <Icon size={17} strokeWidth={1.8} /><span>{title}</span>
          {page === 'changes' && !!status.data?.changes.length && <small>{status.data.changes.length}</small>}
        </button>)}
      </nav>
      <div className="sidebar-end">
        <button className="guide-link" onClick={() => void action.run('打开使用说明', () => request('openUrl', { url: 'https://github.com/hardyz0517/blog-manager#readme' }))}>
          <CircleHelp size={16} />使用说明<ArrowUpRight size={13} />
        </button>
      </div>
    </aside>
    <main className="main">
      {!context ? <div className="page">
        <div className="page-header"><h1>{title}</h1></div>
        {settingsLoad.error ? <><Message>{settingsLoad.error}</Message><Button onClick={settingsLoad.reload}>重试</Button></> : <Pending />}
      </div> : <AppContext.Provider value={context}>
        {action.error && <div className="global-message">
          <ScrollArea label="操作错误"><Message>{action.error}</Message></ScrollArea>
          <IconButton label="关闭错误提示" onClick={clearFeedback}><X size={14} /></IconButton>
        </div>}
        {profile.error && location.page !== 'settings' && <div className="global-message"><ScrollArea label="仓库配置错误"><Message>{profile.error}</Message></ScrollArea></div>}
        {!repo && location.page !== 'settings' && location.page !== 'workspace'
          ? <div className="page"><div className="page-header"><h1>{title}</h1></div>
              <Empty title="请先添加博客仓库" action={<Button onClick={() => go({ page: 'settings' })}><Plus size={16} />添加仓库</Button>} /></div>
          : <Suspense fallback={<Pending />}>{pages[location.page]}</Suspense>}
        {repo && createKind && <CreateContent key={`${repo.root}:${createKind}`} kind={createKind} onClose={() => setCreateKind(undefined)} />}
        {repo && preview && <PreviewDialog key={repo.root} onClose={() => setPreview(false)} />}
      </AppContext.Provider>}
      {toast && <div className="toast">
        <CheckCircle2 size={16} aria-hidden /><span role="status">{toast}</span>
        <IconButton label="关闭提示" onClick={() => setToast(null)}><X size={14} /></IconButton>
      </div>}
    </main>
    <footer className="status-bar">
      <span><GitBranch size={14} />{status.data?.branch ?? '未选择分支'}</span>
      <span><i className={status.error ? 'signal signal--error' : 'signal'} />{status.error ? 'Git 状态异常' : status.data ? '本地仓库就绪' : repo ? '等待 Git 状态' : '未绑定仓库'}</span>
      {settings && <span className="status-proxy">{({ system: '系统代理', direct: '直连', http: 'HTTP 代理', socks5: 'SOCKS5 代理' })[settings.proxy.mode]}</span>}
      <span className="status-end" aria-live="polite">{action.pending ? (events.progress.git && ['拉取', '获取', '推送'].some(s => action.pending?.includes(s)) ? events.progress.git.detail : action.pending + '…') : (repo?.name ?? 'BlogManager')}</span>
    </footer>
  </div>
}
