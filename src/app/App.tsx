import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ArrowUpRight, CheckCircle2, GitBranch, Github, Globe, Plus, RefreshCw, X } from 'lucide-react'
import { AppContext, type Location, type Page } from './context'
import { Sidebar, pageDetails, useSidebar } from './Sidebar'
import { resolveTheme, windowTheme } from './theme'
import { TitleBar } from './TitleBar'
import { Button, Empty, IconButton, Message, Pending } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { useAction, useLoad, useProgress } from '../hooks/useAsync'
import { githubUrl, repository, request, type Kind, type PreferenceChanges, type Profile, type Settings, type Status } from '../services/api'
import { Workspace } from '../pages/Workspace'
import { Content } from '../pages/Content'
import { CreateContent } from '../features/content/CreateContent'
import { PreviewDialog } from '../features/preview/PreviewDialog'
import { PreviewProvider } from '../features/preview/PreviewProvider'
import { useStaging } from '../features/git/useStaging'

const Changes = lazy(() => import('../pages/Changes').then(module => ({ default: module.Changes })))
const HistoryPage = lazy(() => import('../pages/History').then(module => ({ default: module.HistoryPage })))
const SettingsPage = lazy(() => import('../pages/Settings').then(module => ({ default: module.SettingsPage })))

export function App() {
  const [location, go] = useState<Location>({ page: 'workspace' })
  const [createKind, setCreateKind] = useState<Kind>()
  const [preview, setPreview] = useState(false)
  const [cached, setCached] = useState<Settings>()
  const [preferences, setPreferences] = useState<PreferenceChanges>({})
  const preferenceWrites = useRef(Promise.resolve())
  const [revision, setRevision] = useState(0)
  const sidebar = useSidebar()
  const settingsLoad = useLoad('settings', () => request<Settings>('settings').then(value => { setCached(value); return value }))
  // A repository operation may return a snapshot taken before the latest preference write.
  const storedSettings = cached ?? settingsLoad.data
  const settings = storedSettings && { ...storedSettings, ...preferences }
  const repo = settings?.repositories.find(value => value.root === settings.active)
  const status = useLoad(repo?.root ?? null, () => repository<Status>(repo!.root, 'status'))
  const profile = useLoad(repo?.root ?? null, () => repository<Profile>(repo!.root, 'profile'))
  const action = useAction()
  const staging = useStaging(repo?.root, action, status.replace, status.reload)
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

  function updatePreferences(changes: PreferenceChanges) {
    const write = preferenceWrites.current.then(async () => {
      await request('preferences', changes)
      setPreferences(current => ({ ...current, ...changes }))
    })
    preferenceWrites.current = write.catch(() => {})
    return write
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
    const preference = settings?.theme ?? 'system'
    const render = () => {
      document.documentElement.dataset.theme = resolveTheme(preference, query.matches)
      void getCurrentWindow().setTheme(windowTheme(preference)).catch(() => { /* Some window managers do not expose theme control. */ })
    }
    render()
    query.addEventListener('change', render)
    return () => query.removeEventListener('change', render)
  }, [settings?.theme])

  async function activate(root: string) {
    const selected = await action.run('切换仓库', () => request<Settings>('activate', { root }))
    if (selected) { setCached(selected); go({ page: 'workspace' }) }
  }

  function openUrl(url: string) {
    void action.run('打开浏览器', () => request('openUrl', { url }))
  }

  function pageActions() {
    if (!repo) return
    switch (location.page) {
      case 'workspace': {
        const website = profile.data?.website
        const github = githubUrl(status.data?.remoteUrl)
        if (!website && !github) return
        return <>
          {website && <Button variant="plain" onClick={() => openUrl(website)}><Globe size={15} aria-hidden />访问博客<ArrowUpRight size={13} aria-hidden /></Button>}
          {github && <IconButton label="打开 GitHub 仓库" onClick={() => openUrl(github)}><Github size={17} aria-hidden /></IconButton>}
        </>
      }
      case 'content':
        return <IconButton label="刷新内容" onClick={reload}><RefreshCw size={16} aria-hidden /></IconButton>
      case 'changes':
        return <IconButton label="刷新文件状态" disabled={!!action.pending} onClick={reload}><RefreshCw size={16} aria-hidden /></IconButton>
      case 'history':
        return <IconButton label="Fetch 并刷新历史" disabled={!!action.pending || !status.data?.remoteUrl} onClick={async () => {
          events.reset('git')
          await action.run('获取远端历史', () => repository(repo.root, 'fetch'))
          reload()
        }}><RefreshCw size={16} aria-hidden /></IconButton>
    }
  }

  const context = settings && {
    settings, repo, status: status.data, statusError: status.error, statusLoading: status.loading,
    staging,
    profile: profile.data, action, events, location, go, saveSettings: setCached, updatePreferences, reload, revision,
    create: setCreateKind, showPreview: () => setPreview(true),
  }
  const pages: Record<Page, React.ReactNode> = { workspace: <Workspace />, content: <Content />, changes: <Changes />, history: <HistoryPage />, settings: <SettingsPage /> }

  return <div className="app-shell" data-sidebar-collapsed={sidebar.collapsed}>
    <Sidebar {...sidebar} page={location.page} go={page => go({ page })} repo={repo} repositories={settings?.repositories ?? []}
      changeCount={status.data?.changes.length ?? 0} busy={!!action.pending} activate={root => void activate(root)}
      openGuide={() => void action.run('打开使用说明', () => request('openUrl', { url: 'https://github.com/hardyz0517/blog-manager#readme' }))} />
    <TitleBar {...pageDetails[location.page]} actions={pageActions()} />
    <main className="main">
      {!context ? <div className="page">
        {settingsLoad.error ? <><Message>{settingsLoad.error}</Message><Button onClick={settingsLoad.reload}>重试</Button></> : <Pending />}
      </div> : <AppContext.Provider value={context}><PreviewProvider root={repo?.root} refresh={revision} events={events}>
        {action.error && <div className="global-message">
          <ScrollArea label="操作错误"><Message>{action.error}</Message></ScrollArea>
          <IconButton label="关闭错误提示" onClick={clearFeedback}><X size={14} /></IconButton>
        </div>}
        {profile.error && location.page !== 'settings' && <div className="global-message"><ScrollArea label="仓库配置错误"><Message>{profile.error}</Message></ScrollArea></div>}
        {!repo && location.page !== 'settings' && location.page !== 'workspace'
          ? <div className="page">
              <Empty title="请先添加博客仓库" action={<Button onClick={() => go({ page: 'settings' })}><Plus size={16} />添加仓库</Button>} /></div>
          : <Suspense fallback={<Pending />}>{pages[location.page]}</Suspense>}
        {repo && createKind && <CreateContent key={`${repo.root}:${createKind}`} kind={createKind} onClose={() => setCreateKind(undefined)} />}
        {repo && preview && <PreviewDialog key={repo.root} onClose={() => setPreview(false)} />}
      </PreviewProvider></AppContext.Provider>}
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
