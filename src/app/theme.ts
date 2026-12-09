import type { Theme } from '../services/api'

export type ResolvedTheme = Exclude<Theme, 'system'>

export function resolveTheme(preference: Theme, systemIsDark: boolean): ResolvedTheme {
  if (preference === 'system') return systemIsDark ? 'dark' : 'light'
  return preference
}

export function windowTheme(preference: Theme): ResolvedTheme | null {
  return preference === 'system' ? null : preference
}
