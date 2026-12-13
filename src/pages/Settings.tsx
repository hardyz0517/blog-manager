import { getVersion } from '@tauri-apps/api/app'
import { open } from '@tauri-apps/plugin-dialog'
import * as Tabs from '@radix-ui/react-tabs'
import * as Collapsible from '@radix-ui/react-collapsible'
import { ArrowRightLeft, ArrowUpRight, ChevronRight, Download, ExternalLink, FolderOpen, FolderPlus, Github, Link2, Network, RefreshCw, Save, Unlink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../app/context'
import { settingsSections, type SettingsSection } from '../app/settingsSections'
import { Button, Empty, Field, IconButton, Message, Modal, Pending, Segments } from '../components/ui'
import { Select } from '../components/ui/Select'
import { ScrollArea } from '../components/ui/ScrollArea'
import { ActionMenu } from '../components/ui/Menu'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { installableTools } from '../features/tools/useToolDownloads'
import { useAction, useLoad } from '../hooks/useAsync'
import { baseName, displayPath, errorText, onProgress, repository, request, type Auth, type Diagnostics, type Identity, type Progress, type Proxy, type Settings, type Theme, type Tool } from '../services/api'

const themes = [{ id: 'light', label: '浅色' }, { id: 'dark', label: '深色' }, { id: 'system', label: '跟随系统' }] as const
const projectUrl = 'https://github.com/hardyz0517/blog-manager'
const proxyModes = [
  { value: 'system', label: '跟随系统' },
  { value: 'direct', label: '直连' },
  { value: 'http', label: 'HTTP' },
  { value: 'socks5', label: 'SOCKS5' },
] as const
export function SettingsPage({ section }: { section: SettingsSection }) {
  const [visited, setVisited] = useState<SettingsSection[]>([section])
  useEffect(() => {
    setVisited(previous => previous.includes(section) ? previous : [...previous, section])
  }, [section])

  const opened = (id: SettingsSection) => section === id || visited.includes(id)
  return <div className="page settings-page">
    <SettingsPanel id="general"><GeneralSettings /></SettingsPanel>
    <SettingsPanel id="repositories"><RepositorySettings /></SettingsPanel>
    <SettingsPanel id="network"><NetworkSettings /></SettingsPanel>
    <SettingsPanel id="tools">{opened('tools') && <ToolsSettings />}</SettingsPanel>
    <SettingsPanel id="github">{opened('github') && <AccountSettings />}</SettingsPanel>
    <SettingsPanel id="about">{opened('about') && <AboutSettings />}</SettingsPanel>
  </div>
}

function SettingsPanel({ id, children }: { id: SettingsSection; children: React.ReactNode }) {
  return <Tabs.Content value={id} forceMount className="settings-panel" tabIndex={-1}>
    <ScrollArea label={settingsSections[id].title}>{children}</ScrollArea>
  </Tabs.Content>
}

function AboutSettings() {
  const { action } = useApp()
  const version = useLoad('app-version', getVersion)

  return <section className="settings-group">
    <div className="settings-rows">
      <div className="settings-row">
        <strong>当前版本</strong>
        {version.data ? <code>{version.data}</code>
          : version.error ? <Button variant="plain" onClick={version.reload}>读取失败，重试</Button>
            : <span className="muted" role="status">读取中…</span>}
      </div>
      <div className="settings-row">
        <strong>使用说明</strong>
        <Button variant="plain" disabled={!!action.pending} onClick={() =>
          void action.run('打开使用说明', () => request('openUrl', { url: `${projectUrl}#readme` }))}>
          查看说明<ArrowUpRight size={14} aria-hidden />
        </Button>
      </div>
      <div className="settings-row">
        <strong>GitHub 仓库</strong>
        <Button variant="plain" disabled={!!action.pending} onClick={() =>
          void action.run('打开 BlogManager 仓库', () => request('openUrl', { url: projectUrl }))}>
          打开仓库<ArrowUpRight size={14} aria-hidden />
        </Button>
      </div>
    </div>
  </section>
}

function RepositorySettings() {
  const { settings, repo, action, saveSettings, reload } = useApp()
  const [cloning, setCloning] = useState(false)

  async function bind() {
    const result = await action.run('绑定本地仓库', async () => {
      const path = await open({ directory: true })
      if (typeof path === 'string') return request<Settings>('bind', { path })
    })
    if (result) saveSettings(result)
  }

  async function activate(root: string) {
    const result = await action.run('切换仓库', () => request<Settings>('activate', { root }))
    if (result) saveSettings(result)
  }

  return <section className="settings-group">
    <div className="section-top"><p>管理本机工作副本。</p>
      <div className="actions"><Button variant="outline" disabled={!!action.pending} onClick={() => setCloning(true)}><Link2 size={15} />克隆仓库</Button>
        <Button variant="primary" disabled={!!action.pending} onClick={() => void bind()}><FolderPlus size={16} />绑定本地仓库</Button></div></div>
    <div className="settings-rows">
      {!settings.repositories.length && <Empty title="暂无已绑定仓库" />}
      {settings.repositories.map(item => <div className="settings-row" key={item.root}>
        <div><strong title={item.name}>{item.name}{item.root === repo?.root && <span className="badge">当前</span>}</strong><small title={displayPath(item.root)}>{displayPath(item.root)}</small></div>
        <div className="actions">
          <Button variant="plain" title="打开本地目录" onClick={() => void action.run('打开目录', () => repository(item.root, 'reveal'))}><FolderOpen size={15} />打开目录</Button>
          <ActionMenu label={`${item.name} 的仓库操作`} items={[
            ...(item.root === repo?.root ? [] : [{ label: '切换到此仓库', icon: <ArrowRightLeft size={15} />, disabled: !!action.pending, onSelect: () => void activate(item.root) }]),
            { label: '在编辑器中打开', icon: <ExternalLink size={15} />, onSelect: () => void action.run('打开编辑器', () => repository(item.root, 'openEditor')) },
            { label: '解绑仓库', icon: <Unlink size={15} />, disabled: !!action.pending, onSelect: async () => {
              const value = await action.run('解绑仓库', () => request<Settings>('unbind', { root: item.root }))
              if (value) { saveSettings(value); reload() }
            } },
          ]} />
        </div>
      </div>)}
    </div>
    {cloning && <CloneDialog onClose={() => setCloning(false)} />}
  </section>
}

function CloneDialog({ onClose }: { onClose: () => void }) {
  const { saveSettings, go } = useApp()
  const local = useAction()
  const attempt = useRef<{ ready: boolean; cancel: boolean; cancellation?: Promise<void> } | null>(null)
  const [progress, setProgress] = useState<Progress>()
  const [cancelling, setCancelling] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [cancelError, setCancelError] = useState<string>()
  const [remote, setRemote] = useState('')
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const destination = `${folder.replace(/[\\/]+$/, '')}\\${name.trim() || baseName(remote.trim()).replace(/\.git$/, '')}`

  function cancelClone() {
    const current = attempt.current
    if (!current || current.cancel) return
    current.cancel = true
    setCancelling(true)
    if (current.ready) sendCancellation(current)
  }

  function sendCancellation(current: NonNullable<typeof attempt.current>) {
    setCancelError(undefined)
    current.cancellation = request<void>('cancel', { job: 'clone' }).catch(error => {
      current.cancel = false
      setCancelling(false)
      setCancelError(errorText(error))
    })
  }

  async function clone() {
    await local.run('克隆仓库', async () => {
      const current: NonNullable<typeof attempt.current> = { ready: false, cancel: false }
      attempt.current = current
      setProgress(undefined)
      setCancelled(false)
      setCancelError(undefined)
      try {
        const unlisten = await onProgress(update => {
          if (update.job !== 'clone' || attempt.current !== current) return
          setProgress(update)
          if (!current.ready) {
            current.ready = true
            if (current.cancel) sendCancellation(current)
          }
        })
        try {
          if (current.cancel) {
            setCancelled(true)
            return
          }
          const result = await request<Settings>('clone', { remote: remote.trim(), path: destination })
          saveSettings(result)
          onClose()
          go({ page: 'workspace' })
        } finally {
          unlisten()
        }
      } catch (error) {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'cancelled') {
          setCancelled(true)
        } else {
          throw error
        }
      } finally {
        await current.cancellation
        attempt.current = null
        setCancelling(false)
      }
    })
  }

  return <Modal title="克隆博客仓库" description="在所选位置创建 Git 工作副本。" dismissible={!local.pending} onClose={onClose}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault()
      void clone()
    }}>
      <Field label="HTTPS 仓库地址"><input autoFocus type="url" required placeholder="https://github.com/owner/repository" value={remote} disabled={!!local.pending} onChange={event => setRemote(event.target.value)} /></Field>
      <Field label="保存位置"><div className="actions"><input value={folder} onChange={event => setFolder(event.target.value)} disabled={!!local.pending} required />
        <Button disabled={!!local.pending} onClick={async () => {
          const selected = await open({ directory: true })
          if (typeof selected === 'string' && !attempt.current) setFolder(selected)
        }}><FolderOpen size={15} />选择</Button></div></Field>
      <Field label="目录名（可选）" detail={folder && remote ? destination : undefined}><input value={name} disabled={!!local.pending} onChange={event => setName(event.target.value)} /></Field>
      <Message>{local.error || cancelError}</Message>
      {cancelled && <Message tone="notice">已取消克隆</Message>}
      {local.pending && <div className="clone-progress">
        <small role="status">{cancelling ? '正在取消克隆…' : progress?.detail ?? '正在准备克隆…'}</small>
        <progress aria-label="当前克隆阶段进度" max={progress?.total ?? undefined}
          value={cancelling || progress?.total == null ? undefined : progress.received} />
      </div>}
      <footer className="modal-actions"><Button disabled={cancelling || (!!local.pending && progress?.stage === 'binding')}
        onClick={local.pending ? cancelClone : onClose}>{local.pending ? '取消克隆' : '取消'}</Button>
        <Button variant="primary" type="submit" disabled={!!local.pending || !folder || !remote}>克隆并绑定</Button></footer>
    </form>
  </Modal>
}

function GeneralSettings() {
  const { settings, updatePreferences } = useApp()
  const [editorDraft, setEditorDraft] = useState<string>()
  const editorEdited = useRef(false)
  const editorRevision = useRef(0)
  const [themeError, setThemeError] = useState<string>()
  const [editorError, setEditorError] = useState<string>()
  const picker = useAction()
  const fetchPreference = useAction()
  const editor = editorDraft ?? settings.editor

  function changeTheme(theme: Theme) {
    setThemeError(undefined)
    void updatePreferences({ theme }).then(
      () => setThemeError(undefined),
      error => setThemeError(errorText(error)),
    )
  }

  async function changeEditor(path: string) {
    const editor = path.trim()
    const revision = ++editorRevision.current
    editorEdited.current = false
    setEditorDraft(editor)
    setEditorError(undefined)
    try {
      await updatePreferences({ editor })
      if (editorRevision.current === revision) setEditorDraft(undefined)
    } catch (error) {
      if (editorRevision.current === revision) setEditorError(errorText(error))
    }
  }

  return <section className="settings-group">
    <div className="settings-rows">
      <div className="settings-row"><strong>界面外观</strong><Segments choices={themes} value={settings.theme} label="界面外观" onChange={changeTheme} /></div>
      <div className="settings-row"><div><strong>外部编辑器</strong><small>默认自动查找 VS Code。</small></div>
        <div className="actions setting-editor">
          <input aria-label="外部编辑器路径" aria-invalid={!!editorError} title={editor || undefined} value={editor}
            placeholder="自动查找 VS Code" onChange={event => {
              editorEdited.current = true
              editorRevision.current++
              setEditorDraft(event.target.value)
              setEditorError(undefined)
            }} onBlur={event => {
              if (editorEdited.current) void changeEditor(event.currentTarget.value)
            }} onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.currentTarget.blur()
              }
            }} />
          <Button disabled={!!picker.pending} onClick={() => void picker.run('选择编辑器', async () => {
            const path = await open({ filters: [{ name: 'Windows 可执行文件', extensions: ['exe'] }] })
            if (typeof path === 'string') await changeEditor(path)
          })}>选择 EXE</Button>
        </div>
      </div>
      <div className="settings-row"><div><strong>自动 Fetch</strong><small>窗口在前台且仓库空闲时，约每 3 分钟获取一次远端状态。</small></div>
        <Segments choices={[{ id: 'off', label: '关闭' }, { id: 'on', label: '开启' }]}
          value={settings.autoFetch ? 'on' : 'off'} label="自动 Fetch" onChange={value => {
            void fetchPreference.run('保存自动 Fetch 设置', () => updatePreferences({ autoFetch: value === 'on' }))
          }} />
      </div>
    </div>
    <Message>{themeError}</Message><Message>{editorError || picker.error}</Message><Message>{fetchPreference.error}</Message>
  </section>
}

const diagnosticChecks = [
  ['google', 'Google 官网'],
  ['github', 'GitHub 官网'],
  ['git', 'Git'],
  ['gh', 'GitHub CLI'],
  ['download', '下载器'],
] as const satisfies ReadonlyArray<readonly [keyof Diagnostics, string]>

function NetworkSettings() {
  const { settings, updatePreferences } = useApp()
  const [proxy, setProxy] = useState<Proxy>(settings.proxy)
  const [diagnosis, setDiagnosis] = useState<Diagnostics>()
  const local = useAction()
  const custom = proxy.mode === 'http' || proxy.mode === 'socks5'
  const networkDirty = proxy.mode !== settings.proxy.mode || proxy.host !== settings.proxy.host || proxy.port !== settings.proxy.port

  return <section className="settings-group">
    <div className="section-top"><p>代理用于 BlogManager 启动的网络进程。</p>
      <Button disabled={!networkDirty || !!local.pending} onClick={() => void local.run('保存代理设置',
        async () => {
          await updatePreferences({ proxy })
          setDiagnosis(undefined)
        }, '代理设置已保存')}><Save size={15} />保存</Button></div>
    <div className="settings-rows">
      <div className="settings-row"><strong>代理模式</strong><div className="setting-control">
        <Select label="代理模式" value={proxy.mode} options={proxyModes} onChange={mode => {
          setProxy({ ...proxy, mode })
          setDiagnosis(undefined)
        }} />
      </div></div>
      {custom && <div className="settings-row"><strong>代理地址</strong><div className="form-grid proxy-form setting-control"><Field label="代理主机"><input value={proxy.host} onChange={event => setProxy({ ...proxy, host: event.target.value })} placeholder="127.0.0.1" /></Field>
          <Field label="代理端口"><input type="number" min={1} max={65535} value={proxy.port || ''} onChange={event => setProxy({ ...proxy, port: Math.max(0, Math.min(65535, Number(event.target.value))) })} /></Field>
      </div></div>}
    </div>
    {proxy.mode === 'socks5' && <p className="muted">SOCKS5 适用于官网测试、Git 和工具下载器。gh 和 npm 请使用系统、直连或 HTTP 模式。</p>}
    <div className="settings-row"><div><strong>网络连通性</strong><small>{networkDirty ? '保存代理设置后可以测试。' : '使用已保存的代理设置测试官网和开发工具。'}</small></div>
      <Button disabled={networkDirty || !!local.pending} onClick={() => void local.run('正在测试网络连通性', async () => {
        setDiagnosis(undefined)
        setDiagnosis(await request<Diagnostics>('diagnose'))
      })}><Network size={16} />{local.pending === '正在测试网络连通性' ? '测试中…' : '测试连接'}</Button></div>
    {!networkDirty && diagnosis && <div className="diagnosis" role="status">{diagnosticChecks.map(([name, label]) => {
      const result = diagnosis[name]
      return <div key={name}>
        <strong>{label}</strong>
        <span className={result.ok ? 'text-success' : 'text-error'}>{result.detail ?? '连接成功'}</span>
      </div>
    })}</div>}
    <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
  </section>
}

function ToolsSettings() {
  const { repo, events, toolDownloads } = useApp()
  const tools = useLoad('tools', () => request<Tool[]>('tools'), toolDownloads.revision)

  return <section className="settings-group">
    <div className="section-top"><p>缺少时可下载经 SHA-256 校验的官方发行包。</p>
      <IconButton label="重新检测工具" onClick={tools.reload}><RefreshCw size={16} /></IconButton></div>
    <div className="settings-rows">
      <Message>{tools.error}</Message>
      {tools.loading && !tools.data && <Pending />}
      {tools.data?.map(tool => {
        const label = { git: 'Git', gh: 'GitHub CLI', node: 'Node.js', npm: 'npm', WebView2: 'WebView2' }[tool.name] ?? tool.name
        const name = installableTools.find(name => name === tool.name)
        const download = name && toolDownloads.downloads[name]
        const progress = name && events.progress[name]
        return <div className="settings-row" key={tool.name}>
          <div><strong>{label}{tool.version && <code>{tool.version}</code>}</strong>
            <small title={tool.path ?? undefined}>{tool.path ? `${/[\\/]tools[\\/](git|gh|node)[\\/]/i.test(tool.path) ? '应用目录' : '系统路径'} · ${tool.path}` : tool.error ?? 'Windows 运行时'}</small>
            {download?.pending && <div className="download-progress">
              <small role="status">{progress?.detail ?? '正在准备…'}</small>
              <progress aria-label={`${label} 下载进度`} value={progress?.total ? progress.received : undefined} max={progress?.total ?? undefined} />
            </div>}
            <Message>{download?.error}</Message>
          </div>
          {name && (download?.pending
            ? <Button aria-label={`取消下载 ${label}`} disabled={download.cancelling || !progress || progress.stage === 'done'}
              onClick={() => void toolDownloads.cancel(name).catch(() => {})}>{download.cancelling ? '取消中…' : '取消'}</Button>
            : !tool.version && <Button aria-label={`下载安装 ${label}`}
              onClick={() => void toolDownloads.install(name, name === 'node' ? repo?.root : undefined).catch(() => {})}>
              <Download size={16} />下载安装
            </Button>)}
        </div>
      })}
    </div>
  </section>
}

function AccountSettings() {
  const { repo, settings, events } = useApp()
  const local = useAction()
  const browser = useAction()
  const auth = useLoad(`auth:${JSON.stringify(settings.proxy)}`, () => request<Auth>('auth'))
  const identity = useLoad(repo?.root ?? null, () => repository<Identity>(repo!.root, 'identity'))
  const [logout, confirmLogout] = useState(false)
  const authorizing = local.pending === 'GitHub 设备授权'
  const device = authorizing ? events.progress.auth : undefined
  const deviceUrl = 'https://github.com/login/device'

  function openDevicePage() {
    return browser.run('打开授权页', () => request('openUrl', { url: deviceUrl }))
  }

  async function login() {
    events.reset('auth')
    void openDevicePage()
    const result = await local.run('GitHub 设备授权', () => request<Auth>('login'))
    if (result) auth.replace(result)
    events.reset('auth')
  }

  return <section className="settings-group">
    <div className="section-top"><p>通过 GitHub CLI 管理 HTTPS 推送凭据。</p>
      <IconButton label="刷新 GitHub 登录状态" onClick={auth.reload}><RefreshCw size={16} /></IconButton></div>
    <div className="settings-rows">
      <div className="settings-row"><div><strong><Github size={16} />{auth.data?.account ?? 'GitHub'}</strong>
        <small>{auth.loading ? '正在检查登录状态…' : auth.data?.account ? '已认证' : '未能验证登录状态'}</small></div>
        {authorizing ? <Button onClick={() => request('cancel', { job: 'auth' }).catch(() => {})}>取消授权</Button> :
          auth.data?.account ? <Button disabled={!!local.pending} onClick={() => confirmLogout(true)}>退出并清理凭据</Button> :
            <div className="actions"><Button disabled={!!local.pending} onClick={() => confirmLogout(true)}>清理本机凭据</Button>
              <Button disabled={!!local.pending || auth.loading} onClick={() => void login()}>浏览器授权</Button></div>}
      </div>
      {(authorizing || (!auth.data?.account && local.error)) && <div className="device-code">
        {device ? <><span>设备码</span><strong>{device.detail}</strong></> : <code>{deviceUrl}</code>}
        <Button disabled={!!browser.pending} onClick={() => void openDevicePage()}>打开授权页<ArrowUpRight size={14} /></Button>
      </div>}
      {device && <p className="muted" role="status">{device.stage === 'deviceCopied'
        ? '设备码已复制到剪贴板。在 GitHub 授权页按 Ctrl+V 粘贴，或手动输入上方的码。'
        : '请在 GitHub 授权页输入上方的设备码。'}</p>}
      {browser.error && !auth.data?.account && <Message tone="notice">Windows 无法打开默认浏览器。请在浏览器中手动访问 {deviceUrl}。</Message>}
      {local.pending && <Pending label={authorizing ? device ? '正在等待浏览器授权…' : '正在向 GitHub 获取设备码…' : local.pending} />}
      {(auth.error || auth.data?.error) && !auth.loading && !authorizing && <Collapsible.Root className="diagnostic-detail">
        <Collapsible.Trigger className="disclosure-trigger"><ChevronRight size={14} />查看登录诊断</Collapsible.Trigger>
        <Collapsible.Content className="disclosure-content"><pre>{auth.error || auth.data?.error}</pre></Collapsible.Content>
      </Collapsible.Root>}
      <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
      {identity.error && <Message>{identity.error}</Message>}
      {repo && identity.data && <CommitIdentity key={repo.root} root={repo.root} data={identity.data} suggestion={auth.data?.identity} />}
    </div>
    {logout && <ConfirmDialog title="清理 GitHub CLI 凭据" description="退出当前 GitHub CLI 账号会影响使用同一账号的本机终端和 Git 客户端。"
      confirm="退出当前账号" onClose={() => confirmLogout(false)} onConfirm={async () => {
        confirmLogout(false)
        await local.run('正在清理凭据', () => request('logout'), '已退出 GitHub CLI')
        auth.reload()
      }} />}
  </section>
}

function CommitIdentity({ root, data, suggestion }: { root: string; data: Identity; suggestion?: Auth['identity'] }) {
  const [edits, setEdits] = useState<Partial<Identity>>({})
  const [saved, setSaved] = useState(data)
  const local = useAction()
  const value = {
    name: edits.name ?? (saved.name.trim() ? saved.name : suggestion?.name ?? ''),
    email: edits.email ?? (saved.email.trim() ? saved.email : suggestion?.email ?? ''),
  }
  const dirty = value.name !== saved.name || value.email !== saved.email
  return <form className="form-stack settings-form" onSubmit={event => {
    event.preventDefault()
    void local.run('保存提交者', async () => {
      await repository(root, 'setIdentity', value)
      setSaved(value)
    }, '已保存到当前仓库')
  }}>
    <div className="form-grid"><Field label="提交者姓名"><input required value={value.name} onChange={event => setEdits({ ...edits, name: event.target.value })} /></Field>
      <Field label="提交者邮箱"><input required type="email" value={value.email} onChange={event => setEdits({ ...edits, email: event.target.value })} /></Field></div>
    <div><Button type="submit" disabled={!dirty || !!local.pending}><Save size={15} />保存提交者</Button></div>
    <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
  </form>
}
