import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUpRight, BookOpenText, ChevronDown, CircleHelp, Files, FolderGit2, GitBranch, GitPullRequest, History, LayoutGrid, Plus, Settings2 } from 'lucide-react'
import { AppContext, type Location, type Page } from './context'
import { Button, Empty, IconButton, Message, Pending } from '../components/ui'
import { useAction, useLoad, useProgress } from '../hooks/useAsync'
import { displayPath, repository, request, type Kind, type Profile, type Settings, type Status } from '../services/api'
import { Workspace } from '../pages/Workspace'
import { Content } from '../pages/Content'
import { SettingsPage } from '../pages/Settings'
import { CreateContent } from '../features/content/CreateContent'
import { PreviewDialog } from '../features/preview/PreviewDialog'

const Changes = lazy(() => import('../pages/Changes').then(module => ({ default: module.Changes })))
const HistoryPage = lazy(() => import('../pages/History').then(module => ({ default: module.HistoryPage })))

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

  function reload() {
    settingsLoad.reload()
    status.reload()
    profile.reload()
    setRevision(value => value + 1)
  }

  useEffect(() => {
    const update = () => {
      status.reload()
      profile.reload()
      setRevision(value => value + 1)
    }
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [repo?.root])

  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)')
    const render = () => {
      document.documentElement.dataset.theme = settings?.theme === 'dark' || settings?.theme === 'system' && query.matches ? 'dark' : 'light'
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
          <FolderGit2 size={17} />
          {repo ? <><select aria-label="当前仓库" value={repo.root} title={displayPath(repo.root)} disabled={!!action.pending} onChange={event => void activate(event.target.value)}>
            {settings?.repositories.map(item => <option key={item.root} value={item.root}>{item.name}</option>)}
          </select><ChevronDown size={14} className="repo-chevron" /></> :
            <button onClick={() => go({ page: 'settings' })}>添加仓库<Plus size={14} /></button>}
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
        {(action.error || action.notice) && <div className="global-message">
          <Message tone={action.error ? 'error' : 'notice'}>{action.error || action.notice}</Message>
          <IconButton label="关闭操作提示" onClick={action.clear}>×</IconButton>
        </div>}
        {profile.error && location.page !== 'settings' && <div className="global-message"><Message>{profile.error}</Message></div>}
        {!repo && location.page !== 'settings' && location.page !== 'workspace'
          ? <div className="page"><div className="page-header"><h1>{title}</h1></div>
              <Empty title="请先添加博客仓库" action={<Button onClick={() => go({ page: 'settings' })}><Plus size={16} />添加仓库</Button>} /></div>
          : <Suspense fallback={<Pending />}>{pages[location.page]}</Suspense>}
        {repo && createKind && <CreateContent key={`${repo.root}:${createKind}`} kind={createKind} onClose={() => setCreateKind(undefined)} />}
        {repo && preview && <PreviewDialog key={repo.root} onClose={() => setPreview(false)} />}
      </AppContext.Provider>}
    </main>
    <footer className="status-bar">
      <span><GitBranch size={14} />{status.data?.branch ?? '未选择分支'}</span>
      <span><i className={status.data ? 'signal signal--ok' : 'signal'} />{status.data ? '本地仓库就绪' : repo ? '等待 Git 状态' : '未绑定仓库'}</span>
      {settings && <span className="status-proxy">{({ system: '系统代理', direct: '直连', http: 'HTTP 代理', socks5: 'SOCKS5 代理' })[settings.proxy.mode]}</span>}
      <span className="status-end" aria-live="polite">{action.pending ? (events.progress.git && ['拉取', '获取', '推送'].some(s => action.pending?.includes(s)) ? events.progress.git.detail : action.pending + '…') : (repo?.name ?? 'BlogManager')}</span>
    </footer>
  </div>
}
