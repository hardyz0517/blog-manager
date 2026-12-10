import { FolderGit2, Github, Info, Network, SlidersHorizontal, Wrench } from 'lucide-react'

export const settingsSections = {
  general: { label: '常规', title: '常规', icon: SlidersHorizontal },
  repositories: { label: '仓库', title: '博客仓库', icon: FolderGit2 },
  network: { label: '网络', title: '网络', icon: Network },
  tools: { label: '开发工具', title: '开发工具', icon: Wrench },
  github: { label: 'GitHub', title: 'GitHub 与提交者', icon: Github },
  about: { label: '关于', title: '关于 BlogManager', icon: Info },
}

export type SettingsSection = keyof typeof settingsSections

export function isSettingsSection(value: string): value is SettingsSection {
  return Object.hasOwn(settingsSections, value)
}
