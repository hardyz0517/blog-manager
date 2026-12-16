import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export type Kind = 'blog' | 'docs' | 'moments'
export const kinds: Kind[] = ['blog', 'docs', 'moments']
export const kindLabel: Record<Kind, string> = { blog: '博客文章', docs: '知识笔记', moments: '短动态' }

export type Theme = 'light' | 'dark' | 'system'
export type Proxy = { mode: 'system' | 'direct' | 'http' | 'socks5'; host: string; port: number }
export type FetchRecord = { timestamp: string; remote: string; tips: Record<string, string> }
export type Repository = { root: string; name: string; fetched: FetchRecord | null; published: string | null; publishedAt: string | null; categories: Record<string, string> }
export type Settings = { theme: Theme; proxy: Proxy; editor: string; autoFetch: boolean; repositories: Repository[]; active: string | null }
export type PreferenceChanges = Partial<Pick<Settings, 'theme' | 'editor' | 'proxy' | 'autoFetch'>>
export type Profile = { blog: Section; docs: Section; moments: Section; branch: string; remote: string; website: string; workflow: string; previewScript: string }
export type Section = { directory: string; template: string | null; extension: 'md' | 'mdx'; assets: string }
export type Identity = { name: string; email: string }

type Stats = { added: number | null; deleted: number | null }
export type FileState = '.' | 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | '?' | '!' | 'unknown'
export type ConflictKind = 'DD' | 'AU' | 'UD' | 'UA' | 'DU' | 'AA' | 'UU' | 'unknown'
export type Operation = 'normal' | 'merge' | 'rebase' | 'cherryPick' | 'revert' | 'am' | 'sequencer' | 'bisect'
export type RemoteRelation = 'unknown' | 'synced' | 'ahead' | 'behind' | 'diverged' | 'noUpstream' | 'unavailable'
export type Change = {
  path: string; oldPath: string | null; index: FileState; worktree: FileState; conflict: ConflictKind | null
  staged: Stats | null; unstaged: Stats | null; indexRevision: string | null
  submodule: { commitChanged: boolean; modified: boolean; untracked: boolean } | null; symlink: boolean
}
export type Status = {
  branch: string; head: string | null; upstream: string | null; remoteUrl: string | null; publishBranch: string;
  ahead: number | null; behind: number | null; remoteTip: string | null; lastFetch: string | null; operation: Operation; changes: Change[];
  merge: { version: string; message: string } | null; relation: RemoteRelation; fetchUnavailable: boolean;
  defaultCommitMessage: string | null;
}
export type Layer = 'index' | 'worktree' | 'untracked'
export type ConflictBlock = { before: string; raw: string; current: string; incoming: string; base: string | null }
export type ConflictDocument = { blocks: ConflictBlock[]; tail: string }
export type ConflictSide = { present: boolean; text: string | null; image: string | null }
export type ConflictData = {
  kind: ConflictKind; version: string; base: ConflictSide; current: ConflictSide; incoming: ConflictSide
  document: ConflictDocument | null; canChooseFile: boolean; canStage: boolean; notice: string | null
}
export type Resolution = { kind: 'text'; content: string } | { kind: 'current' | 'incoming' | 'stage' }
export type Patch = { text: string; notice: string | null; before: string | null; after: string | null }
export type Review = { branch: string; head: string | null; tree: string }
export type Commit = { hash: string; author: string; date: string; subject: string }
export type History = { local: Commit[]; outgoing: Commit[]; incoming: Commit[] }

export type Entry = { path: string; directory: string; title: string; labels: string[]; updated: number; draft: boolean; malformed: boolean }
export type Catalog = {
  entries: Entry[]; directory: string; directories: string[]; categories: string[]; authors: Record<string, string>; tags: Record<string, string>;
  defaultTags: Record<string, string[]>; date: string; recentCategory: string | null; extension: string;
}
export type NewContent = { kind: Kind; category: string; title: string; description: string; stem: string; date: string; authors: string[]; tags: string[]; draft: boolean; body: string }
export type DocumentPathPreview = { stem: string; path: string }
export type Metadata = { yaml: string; revision: string }
export type MomentPhoto = { source: string; revision: string }
const imageMimeTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon' }
export const imagePickerFilter = { name: '图片', extensions: Object.keys(imageMimeTypes) }

export type Tool = { name: string; path: string | null; version: string | null; error: string | null }
export type Progress = { job: string; stage: string; received: number; total: number | null; detail: string }
export type Auth = { account: string | null; identity: { name: string; email: string | null } | null; error: string | null }
export type Diagnostics = Record<'git' | 'gh' | 'download' | 'google' | 'github', { ok: boolean; detail?: string }>
export type Deployment = {
  sha: string; state: 'waiting' | 'running' | 'success' | 'failed' | 'unknown'
  url: string; message: string | null; detail: string | null; conclusion: string | null
  createdAt: string | null; startedAt: string | null; completedAt: string | null; pushedAt: string | null
}
export type PreviewInfo = { script: string; requirement: string; nodeVersion: string | null; missing: string | null; dependenciesInstalled: boolean; dependenciesCurrent: boolean; installCommand: string; previewCommand: string }
export type PreviewSnapshot = {
  root: string | null; runId: number; operation: 'serve' | 'install' | null
  phase: 'idle' | 'starting' | 'running' | 'installing' | 'stopped' | 'installed' | 'failed'
  url: string | null; port: number | null; detail: string | null; logCount: number; logs: string[]
}

export function request<T>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>('api', { request: { action, ...params } })
}

export function repository<T>(root: string, action: string, params: Record<string, unknown> = {}): Promise<T> {
  return request<T>('repository', { root, operation: { action, ...params } })
}

export async function readMomentPhoto(source: string) {
  const payload = await invoke<ArrayBuffer | number[]>('moment_photo_preview', { source })
  const data = Array.isArray(payload) ? Uint8Array.from(payload) : new Uint8Array(payload)
  // The binary response starts with a 64-byte ASCII SHA-256 digest, followed by the original image.
  const revision = new TextDecoder().decode(data.subarray(0, 64))
  const extension = source.split('.').at(-1)?.toLowerCase() as keyof typeof imageMimeTypes
  return { revision, image: new Blob([data.subarray(64)], { type: imageMimeTypes[extension] }) }
}

export function onProgress(callback: (progress: Progress) => void) {
  return listen<Progress>('operation-progress', ({ payload }) => callback(payload))
}

export type GitChange = { root: string; paths: string[]; all: boolean }

export function onGitChange(callback: (change: GitChange) => void) {
  return listen<GitChange>('git-change', ({ payload }) => callback(payload))
}

export function errorText(error: unknown) {
  if (typeof error === 'object' && error && 'message' in error) return String(error.message)
  return String(error)
}

export function displayPath(path: string) {
  if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8)
  return path.replace(/^\\\\\?\\/, '')
}

export function baseName(path: string) { return path.split(/[/\\]/).at(-1) || path }

export function when(date: string | number) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(date))
}

export function githubUrl(remote?: string | null) {
  const match = remote?.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+)\/?$/)
  return match ? 'https://github.com/' + match[1].replace(/\.git$/, '') : undefined
}
