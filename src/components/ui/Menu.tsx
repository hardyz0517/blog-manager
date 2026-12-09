import * as Menu from '@radix-ui/react-dropdown-menu'
import { Ellipsis } from 'lucide-react'
import type { ReactNode } from 'react'
import { IconButton } from './index'

export type MenuItem = { label: string; icon?: ReactNode; onSelect: () => void; disabled?: boolean; destructive?: boolean }

export function ActionMenu({ label, items, trigger }: { label: string; items: MenuItem[]; trigger?: ReactNode }) {
  return <Menu.Root>
    <Menu.Trigger asChild>{trigger ?? <IconButton label={label}><Ellipsis size={16} /></IconButton>}</Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className="select-popup action-menu" sideOffset={5} align="end" collisionPadding={10}>
        {items.map(item => <Menu.Item key={item.label} disabled={item.disabled} onSelect={item.onSelect}
          className={`menu-item ${item.destructive ? 'text-error' : ''}`}>{item.icon}{item.label}</Menu.Item>)}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}
