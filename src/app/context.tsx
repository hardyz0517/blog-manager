import { createContext, useContext } from 'react'
import type { useAction, useProgress } from '../hooks/useAsync'
import type { useStaging } from '../features/git/useStaging'
import type { useToolDownloads } from '../features/tools/useToolDownloads'
import type { SettingsSection } from './settingsSections'
import type { Kind, PreferenceChanges, Profile, Repository, Settings, Status } from '../services/api'

export type Page = 'workspace' | 'content' | 'changes' | 'history' | 'settings'
export type Location = { page: Page; kind?: Kind; path?: string; section?: SettingsSection }

export type AppState = {
  settings: Settings
  repo?: Repository
  status?: Status
  statusError?: string
  statusLoading: boolean
  diffRevision: number
  worktreeVersions?: ReadonlyMap<string, number>
  staging: ReturnType<typeof useStaging>
  profile?: Profile
  action: ReturnType<typeof useAction>
  events: ReturnType<typeof useProgress>
  toolDownloads: ReturnType<typeof useToolDownloads>
  location: Location
  go: (location: Location) => void
  saveSettings: (value: Settings) => void
  updatePreferences: (changes: PreferenceChanges) => Promise<void>
  reload: () => void
  revision: number
  create: (kind: Kind) => void
  showPreview: () => void
}

export const AppContext = createContext<AppState | null>(null)

export function useApp() {
  const value = useContext(AppContext)
  if (!value) throw new Error('AppContext is missing')
  return value
}
