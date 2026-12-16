import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ArrowUpRight, CheckCircle2, GitBranch, Github, Globe, Plus, RefreshCw, X } from 'lucide-react'
import { AppContext, type Location, type Page } from './context'
import { Sidebar, pageDetails, useSidebar } from './Sidebar'
import { isSettingsSection, settingsSections } from './settingsSections'
import { resolveTheme, windowTheme } from './theme'
import { TitleBar } from './TitleBar'
import { Button, Empty, IconButton, Message, Pending } from '../components/ui'
import { ScrollArea } from '../components/ui/ScrollArea'
import { useAction, useLoad, useProgress } from '../hooks/useAsync'
import { displayPath, githubUrl, repository, request, type Kind, type PreferenceChanges, type Profile, type Settings } from '../services/api'
import { Workspace } from '../pages/Workspace'
import { Content } from '../pages/Content'
import { CreateContent } from '../features/content/CreateContent'
import { PreviewDialog } from '../features/preview/PreviewDialog'
import { PreviewProvider } from '../features/preview/PreviewProvider'
import { useStaging } from '../features/git/useStaging'
import { useGitStatus } from '../features/git/useGitStatus'
import { useAutoFetch } from '../features/git/useAutoFetch'
import { useToolDownloads } from '../features/tools/useToolDownloads'

const Changes = lazy(() => import('../pages/Changes').then(module => ({ default: module.Changes })))
const HistoryPage = lazy(() => import('../pages/History').then(module => ({ default: module.HistoryPage })))
const SettingsPage = lazy(() => import('../pages/Settings').then(module => ({ default: module.SettingsPage })))

export function App() {
  const [{ location, returnTo }, navigate] = useState<{ location: Location; returnTo: Location }>({
    location: { page: 'workspace' }, returnTo: { page: 'workspace' },
  })
  const [createKind, setCreateKind] = useState<Kind>()
  const [preview, setPreview] = useState(false)
  const [showRepositoryPath, setShowRepositoryPath] = useState(false)
  const [cached, setCached] = useState<Settings>()
  const [preferences, setPreferences] = useState<PreferenceChanges>({})
  const preferenceWrites = useRef(Promise.resolve())
  const [revision, setRevision] = useState(0)
  const [foreground, setForeground] = useState(false)
  const [minimized, setMinimized] = useState(false)
  const sidebar = useSidebar()
  const settingsLoad = useLoad('settings', () => request<Settings>('settings').then(value => { setCached(value); return value }))
  // A repository operation may return a snapshot taken before the latest preference write.
  const storedSettings = cached ?? settingsLoad.data
  const settings = storedSettings && { ...storedSettings, ...preferences }
  const repo = settings?.repositories.find(value => value.root === settings.active)
  const repositoryLabel = repo && (showRepositoryPath ? displayPath(repo.root) : repo.name)
  const repositoryToggleLabel = showRepositoryPath ? '切换为仓库名称' : '显示仓库完整路径'
  const inSettings = location.page === 'settings'
  const settingsSection = location.section ?? (repo ? 'general' : 'repositories')
  const profile = useLoad(repo?.root ?? null, () => repository<Profile>(repo!.root, 'profile'))
  const action = useAction()
  const status = useGitStatus(repo?.root, location.page, !minimized, foreground, !!action.pending, profile.reload)
  const staging = useStaging(repo?.root, action, status.read, status.replace, status.reload)
  useAutoFetch(repo?.root, !!settings?.autoFetch && !!status.data?.remoteUrl,
    foreground && !action.pending && !status.loading, status.data?.lastFetch, status.refreshFetched)
  const events = useProgress()
  const toolDownloads = useToolDownloads(events.reset)
  const clearFeedback = action.clear
  const refreshProfile = profile.reload

  function go(next: Location) {
    navigate(current => ({
      location: next,
      returnTo: next.page === 'settings' && current.location.page !== 'settings' ? current.location : current.returnTo,
    }))
  }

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
    const appWindow = getCurrentWindow()
    let active = true
    let receivedEvent = false
    let timer: number | undefined
    const checkMinimized = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        void appWindow.isMinimized().then(value => { if (active) setMinimized(value) }, () => {})
      }, 80)
    }
    const focus = appWindow.onFocusChanged(({ payload }) => {
      if (!active) return
      receivedEvent = true
      setForeground(payload)
      checkMinimized()
    })
    const resize = appWindow.onResized(checkMinimized)
    void focus.then(() => appWindow.isFocused()).then(value => {
      if (active && !receivedEvent) setForeground(value)
    }, () => {})
    void resize.then(checkMinimized, () => {})
    document.addEventListener('visibilitychange', checkMinimized)
    return () => {
      active = false
      window.clearTimeout(timer)
      void focus.then(stop => stop(), () => {})
      void resize.then(stop => stop(), () => {})
      document.removeEventListener('visibilitychange', checkMinimized)
    }
  }, [])

  useEffect(() => {
    if (!foreground) return
    refreshProfile()
    setRevision(value => value + 1)
  }, [foreground, refreshProfile])

  const [toast, setToast] = useState<string | null>(null)
  useEffect(() => {
    setToast(action.notice)
    if (!action.notice) return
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
        return <IconButton label="刷新文件状态" disabled={!!action.pending} onClick={status.reload}><RefreshCw size={16} aria-hidden /></IconButton>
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
    diffRevision: status.revision ?? 0, worktreeVersions: status.paths,
    staging,
    profile: profile.data, action, events, toolDownloads, location, go, saveSettings: setCached, updatePreferences, reload, revision,
    create: (kind: Kind) => {
      if (kind === 'docs') go({ page: 'content', kind })
      else setCreateKind(kind)
    },
    showPreview: () => setPreview(true),
  }
  const pages: Record<Page, React.ReactNode> = { workspace: <Workspace />, content: <Content />, changes: <Changes />, history: <HistoryPage />, settings: <SettingsPage section={settingsSection} /> }

  return <Tabs.Root className="app-shell" data-sidebar-collapsed={sidebar.collapsed} orientation="vertical" value={settingsSection}
    onValueChange={section => { if (isSettingsSection(section)) go({ page: 'settings', section }) }}>
    <Sidebar {...sidebar} page={location.page} go={page => go({ page })}
      changeCount={status.data?.changes.length ?? 0} backFromSettings={() => go(returnTo)} />
    <TitleBar {...(inSettings ? settingsSections[settingsSection] : pageDetails[location.page])} actions={pageActions()} />
    <main className="main">
      {!context ? <div className="page">
        {settingsLoad.error ? <><Message>{settingsLoad.error}</Message><Button onClick={settingsLoad.reload}>重试</Button></> : <Pending />}
      </div> : <AppContext.Provider value={context}><PreviewProvider root={repo?.root} refresh={revision} events={events} toolDownloads={toolDownloads}>
        {action.error && <div className="global-message">
          <ScrollArea label="操作错误"><Message>{action.error}</Message></ScrollArea>
          <IconButton label="关闭错误提示" onClick={clearFeedback}><X size={14} /></IconButton>
        </div>}
        {profile.error && location.page !== 'settings' && <div className="global-message"><ScrollArea label="仓库配置错误"><Message>{profile.error}</Message></ScrollArea></div>}
        {!repo && location.page !== 'settings' && location.page !== 'workspace'
          ? <div className="page empty-page">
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
      <span className={repo && !action.pending ? 'sr-only' : 'status-end'} aria-live="polite">
        {action.pending ? (events.progress.git && ['拉取', '获取', '合并', '推送'].some(s => action.pending?.includes(s)) ? events.progress.git.detail : action.pending + '…') : repo ? '' : 'BlogManager'}
      </span>
      {repo && !action.pending && <button type="button" className="status-end status-repository"
        aria-label={`${repositoryLabel}，${repositoryToggleLabel}`} title={showRepositoryPath ? repositoryLabel : repositoryToggleLabel}
        onClick={() => setShowRepositoryPath(value => !value)}>{repositoryLabel}</button>}
    </footer>
  </Tabs.Root>
}
