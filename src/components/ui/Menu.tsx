import * as ContextMenu from '@radix-ui/react-context-menu'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Ellipsis } from 'lucide-react'
import { Fragment } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { IconButton } from './index'

export type MenuItem = { label: string; icon?: ReactNode; onSelect: () => void; disabled?: boolean; destructive?: boolean; separatorBefore?: boolean }

export function ActionMenu({ label, items, trigger }: { label: string; items: MenuItem[]; trigger?: ReactNode }) {
  return <Menu.Root>
    <Menu.Trigger asChild>{trigger ?? <IconButton label={label}><Ellipsis size={16} /></IconButton>}</Menu.Trigger>
    <Menu.Portal>
      <Menu.Content className="select-popup action-menu" sideOffset={5} align="end" collisionPadding={10}>
        {items.map(item => <Fragment key={item.label}>
          {item.separatorBefore && <Menu.Separator className="menu-separator" />}
          <Menu.Item disabled={item.disabled} onSelect={item.onSelect}
            className={`menu-item ${item.destructive ? 'text-error' : ''}`}>{item.icon}{item.label}</Menu.Item>
        </Fragment>)}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

export function ContextActionMenu({ items, children }: { items: MenuItem[]; children: ReactElement }) {
  return <ContextMenu.Root modal={false}>
    <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content className="select-popup action-menu context-menu" collisionPadding={10}>
        {items.map(item => <Fragment key={item.label}>
          {item.separatorBefore && <ContextMenu.Separator className="menu-separator" />}
          <ContextMenu.Item disabled={item.disabled} onSelect={item.onSelect}
            className={`menu-item ${item.destructive ? 'text-error' : ''}`}>{item.icon}{item.label}</ContextMenu.Item>
        </Fragment>)}
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>
}
