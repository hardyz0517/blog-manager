import { open } from '@tauri-apps/plugin-dialog'
import { ArrowUpRight, Download, FolderOpen, FolderPlus, Github, HardDrive, Link2, Monitor, Network, RefreshCw, Save, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useApp } from '../app/context'
import { Button, Empty, Field, IconButton, Message, Modal, Pending, Segments } from '../components/ui'
import { useAction, useLoad } from '../hooks/useAsync'
import { baseName, displayPath, errorText, repository, request, type Auth, type Diagnostics, type Identity, type Proxy, type Settings, type Theme, type Tool } from '../services/api'

const themes = [{ id: 'light', label: '浅色' }, { id: 'dark', label: '深色' }, { id: 'system', label: '跟随系统' }] as const

export function SettingsPage() {
  return <div className="page settings-page">
    <header className="page-header"><h1>设置</h1></header>
    <RepositorySettings />
    <Preferences />
    <ToolsSettings />
    <AccountSettings />
  </div>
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

  return <section className="settings-group">
    <div className="section-top"><div><h2><FolderOpen size={18} />博客仓库</h2><p>绑定本机工作副本，或从 HTTPS 地址克隆。</p></div>
      <div className="actions"><Button disabled={!!action.pending} onClick={() => setCloning(true)}><Link2 size={15} />克隆仓库</Button>
        <Button variant="primary" disabled={!!action.pending} onClick={() => void bind()}><FolderPlus size={16} />绑定本地仓库</Button></div></div>
    <div className="settings-rows">
      {!settings.repositories.length && <Empty title="暂无已绑定仓库" />}
      {settings.repositories.map(item => <div className="settings-row" key={item.root}>
        <div><strong>{item.name}{item.root === repo?.root && <small className="badge">当前</small>}</strong><small>{displayPath(item.root)}</small></div>
        <div className="actions">
          <Button variant="plain" title="打开本地目录" onClick={() => void action.run('打开目录', () => repository(item.root, 'reveal'))}><FolderOpen size={15} />打开目录</Button>
          <Button variant="plain" onClick={() => void action.run('打开编辑器', () => repository(item.root, 'openEditor'))}>编辑器<ArrowUpRight size={13} /></Button>
          <Button variant="plain" disabled={!!action.pending} onClick={async () => {
            const value = await action.run('解绑仓库', () => request<Settings>('unbind', { root: item.root }))
            if (value) { saveSettings(value); reload() }
          }}>解绑</Button>
        </div>
      </div>)}
    </div>
    {cloning && <CloneDialog onClose={() => setCloning(false)} />}
  </section>
}

function CloneDialog({ onClose }: { onClose: () => void }) {
  const { saveSettings, go } = useApp()
  const local = useAction()
  const [remote, setRemote] = useState('')
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const destination = `${folder.replace(/[\\/]+$/, '')}\\${name.trim() || baseName(remote.trim()).replace(/\.git$/, '')}`
  return <Modal title="克隆博客仓库" description="在所选位置创建 Git 工作副本。" onClose={() => { if (!local.pending) onClose() }}>
    <form className="form-stack" onSubmit={event => {
      event.preventDefault()
      void local.run('正在克隆仓库…', async () => {
        const result = await request<Settings>('clone', { remote: remote.trim(), path: destination })
        saveSettings(result); onClose(); go({ page: 'workspace' })
      })
    }}>
      <Field label="HTTPS 仓库地址"><input autoFocus type="url" required placeholder="https://github.com/owner/repository" value={remote} onChange={event => setRemote(event.target.value)} /></Field>
      <Field label="保存位置"><div className="actions"><input value={folder} onChange={event => setFolder(event.target.value)} required />
        <Button onClick={async () => {
          const selected = await open({ directory: true })
          if (typeof selected === 'string') setFolder(selected)
        }}><FolderOpen size={15} />选择</Button></div></Field>
      <Field label="目录名（可选）" detail={folder && remote ? destination : undefined}><input value={name} onChange={event => setName(event.target.value)} /></Field>
      <Message>{local.error}</Message>{local.pending && <Pending label={local.pending} />}
      <footer className="modal-actions"><Button disabled={!!local.pending} onClick={onClose}>取消</Button>
        <Button variant="primary" type="submit" disabled={!!local.pending || !folder || !remote}>克隆并绑定</Button></footer>
    </form>
  </Modal>
}

function Preferences() {
  const { settings, saveSettings } = useApp()
  const [theme, setTheme] = useState<Theme>(settings.theme)
  const [proxy, setProxy] = useState<Proxy>(settings.proxy)
  const [editor, setEditor] = useState(settings.editor)
  const [diagnosis, setDiagnosis] = useState<Diagnostics>()
  const local = useAction()
  const custom = proxy.mode === 'http' || proxy.mode === 'socks5'
  const dirty = theme !== settings.theme || editor !== settings.editor || JSON.stringify(proxy) !== JSON.stringify(settings.proxy)

  async function save() {
    const value = await local.run('保存偏好设置', () => request<Settings>('preferences', { theme, proxy, editor }), '偏好设置已保存')
    if (value) saveSettings(value)
  }

  return <section className="settings-group">
    <div className="section-top"><div><h2><Monitor size={18} />外观、编辑器与网络</h2><p>代理作用于 BlogManager 启动的网络进程。</p></div>
      <Button disabled={!dirty || !!local.pending} onClick={() => void save()}><Save size={16} />保存偏好</Button></div>
    <div className="form-stack settings-rows settings-form">
      <div className="settings-row"><strong>界面外观</strong><Segments choices={themes} value={theme} label="界面外观" onChange={setTheme} /></div>
      <Field label="外部编辑器"><div className="actions"><input value={editor} onChange={event => setEditor(event.target.value)} placeholder="自动查找 VS Code" />
        <Button onClick={() => void local.run('选择编辑器', async () => {
          const path = await open({ filters: [{ name: 'Windows 可执行文件', extensions: ['exe'] }] })
          if (typeof path === 'string') setEditor(path)
        })}>选择 EXE</Button></div></Field>
      <div className="form-grid proxy-form">
        <Field label="代理模式"><select value={proxy.mode} onChange={event => { setProxy({ ...proxy, mode: event.target.value as Proxy['mode'] }); setDiagnosis(undefined) }}>
          <option value="system">跟随系统</option><option value="direct">直连</option><option value="http">HTTP</option><option value="socks5">SOCKS5</option>
        </select></Field>
        {custom && <><Field label="代理主机"><input value={proxy.host} onChange={event => setProxy({ ...proxy, host: event.target.value })} placeholder="127.0.0.1" /></Field>
          <Field label="代理端口"><input type="number" min={1} max={65535} value={proxy.port || ''} onChange={event => setProxy({ ...proxy, port: Math.max(0, Math.min(65535, Number(event.target.value))) })} /></Field></>}
      </div>
      {proxy.mode === 'socks5' && <p className="muted">SOCKS5 适用于 Git 和工具下载器。gh 和 npm 请使用系统、直连或 HTTP 模式。</p>}
      <div><Button disabled={dirty || !!local.pending} onClick={() => void local.run('正在测试 GitHub 连通性', async () => {
        setDiagnosis(await request<Diagnostics>('diagnose'))
      })}><Network size={16} />{local.pending ?? '测试 GitHub 连通性'}</Button>{dirty && <small className="muted ml-3">保存设置后执行测试</small>}</div>
      {diagnosis && <div className="diagnosis">{Object.entries(diagnosis).map(([name, result]) => <div key={name}>
        <strong>{({ git: 'Git', gh: 'GitHub CLI', download: '下载器' })[name as keyof Diagnostics]}</strong>
        <span className={result.ok ? 'text-success' : 'text-error'}>{result.ok ? '连接成功' : result.detail}</span>
      </div>)}</div>}
      <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
    </div>
  </section>
}

function ToolsSettings() {
  const { repo, events } = useApp()
  const local = useAction()
  const tools = useLoad('tools', () => request<Tool[]>('tools'))
  const [job, setJob] = useState<string>()
  const progress = job && events.progress[job]
  async function install(name: string) {
    events.reset(name)
    setJob(name)
    await local.run(`安装 ${name}`, () => request('install', { name, root: name === 'node' ? repo?.root : undefined }))
    tools.reload()
    setJob(undefined)
  }

  return <section className="settings-group">
    <div className="section-top"><div><h2><HardDrive size={18} />开发工具</h2><p>按需下载官方 Windows 压缩包，校验 SHA-256 后解压到应用目录。</p></div>
      <IconButton label="重新检测工具" onClick={tools.reload}><RefreshCw size={16} /></IconButton></div>
    <div className="settings-rows">
      <Message>{tools.error || local.error}</Message>
      {tools.loading && !tools.data && <Pending />}
      {tools.data?.map(tool => <div className="settings-row" key={tool.name}>
        <div><strong>{{ git: 'Git', gh: 'GitHub CLI', node: 'Node.js', npm: 'npm', WebView2: 'WebView2' }[tool.name] ?? tool.name}{tool.version && <code>{tool.version}</code>}</strong>
          <small title={tool.path ?? undefined}>{tool.path ?? tool.error ?? 'Windows 运行时'}</small></div>
        {!tool.version && ['git', 'gh', 'node'].includes(tool.name) && <Button disabled={!!job} onClick={() => void install(tool.name)}><Download size={16} />下载安装</Button>}
      </div>)}
      {job && <div className="settings-row download-progress"><div><strong>{progress ? progress.detail : '正在准备…'}</strong>
        {progress && progress.total ? <progress value={progress.received} max={progress.total} /> : <progress />}</div>
        <Button onClick={() => request('cancel', { job }).catch(() => {})}>取消</Button></div>}
    </div>
  </section>
}

function AccountSettings() {
  const { repo, settings, events } = useApp()
  const local = useAction()
  const auth = useLoad(`auth:${JSON.stringify(settings.proxy)}`, () => request<Auth>('auth'))
  const identity = useLoad(repo?.root ?? null, () => repository<Identity>(repo!.root, 'identity'))
  const [logout, confirmLogout] = useState(false)
  const deviceCode = local.pending === 'GitHub 设备授权' ? events.progress.auth?.detail : undefined

  async function login() {
    events.reset('auth')
    await local.run('GitHub 设备授权', () => request('login'))
    auth.reload()
  }

  return <section className="settings-group">
    <div className="section-top"><div><h2><UserRound size={18} />GitHub 与提交者</h2><p>使用 GitHub CLI 的 Windows 凭据存储完成 HTTPS 推送。</p></div>
      <IconButton label="刷新 GitHub 登录状态" onClick={auth.reload}><RefreshCw size={16} /></IconButton></div>
    <div className="settings-rows">
      <div className="settings-row"><div><strong><Github size={16} />{auth.data?.account ?? 'GitHub'}</strong>
        <small>{auth.loading ? '正在检查登录状态…' : auth.data?.account ? '已认证' : '未能验证登录状态'}</small></div>
        {local.pending === 'GitHub 设备授权' ? <Button onClick={() => request('cancel', { job: 'auth' }).catch(() => {})}>取消授权</Button> :
          auth.data?.account ? <Button disabled={!!local.pending} onClick={() => confirmLogout(true)}>退出并清理凭据</Button> :
            <div className="actions"><Button disabled={!!local.pending} onClick={() => confirmLogout(true)}>清理本机凭据</Button>
              <Button disabled={!!local.pending || auth.loading} onClick={() => void login()}>浏览器授权</Button></div>}
      </div>
      {deviceCode && <div className="device-code"><span>在 GitHub 设备授权页输入</span><strong>{deviceCode}</strong><Button onClick={() => request('openUrl', { url: 'https://github.com/login/device' }).catch(() => {})}>打开授权页<ArrowUpRight size={14} /></Button></div>}
      {local.pending && <Pending label={local.pending} />}
      {(auth.error || auth.data?.error) && !auth.loading && <details className="diagnostic-detail"><summary>查看登录诊断</summary><pre>{auth.error || auth.data?.error}</pre></details>}
      <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
      {identity.error && <Message>{identity.error}</Message>}
      {repo && identity.data && <CommitIdentity key={repo.root} root={repo.root} data={identity.data} />}
    </div>
    {logout && <Modal title="清理 GitHub CLI 凭据" description="退出当前 GitHub CLI 账号会影响使用同一账号的本机终端和 Git 客户端。" onClose={() => confirmLogout(false)}>
      <footer className="modal-actions"><Button onClick={() => confirmLogout(false)}>取消</Button><Button variant="danger" onClick={async () => {
        confirmLogout(false)
        await local.run('正在清理凭据', () => request('logout'), '已退出 GitHub CLI')
        auth.reload()
      }}>退出当前账号</Button></footer>
    </Modal>}
  </section>
}

function CommitIdentity({ root, data }: { root: string; data: Identity }) {
  const [value, setValue] = useState(data)
  const [saved, setSaved] = useState(data)
  const local = useAction()
  const dirty = value.name !== saved.name || value.email !== saved.email
  return <form className="form-stack settings-form" onSubmit={event => {
    event.preventDefault()
    void local.run('保存提交者', async () => {
      await repository(root, 'setIdentity', value)
      setSaved(value)
    }, '已保存到当前仓库')
  }}>
    <div className="form-grid"><Field label="提交者姓名"><input required value={value.name} onChange={event => setValue({ ...value, name: event.target.value })} /></Field>
      <Field label="提交者邮箱"><input required type="email" value={value.email} onChange={event => setValue({ ...value, email: event.target.value })} /></Field></div>
    <div><Button type="submit" disabled={!dirty || !!local.pending}><Save size={15} />保存提交者</Button></div>
    <Message>{local.error}</Message><Message tone="notice">{local.notice}</Message>
  </form>
}
