import * as Alert from '@radix-ui/react-alert-dialog'
import type { ReactNode } from 'react'
import { Button, Message } from './index'

export function ConfirmDialog({ title, description, confirm, onClose, onConfirm, pending, error }: {
  title: string; description: ReactNode; confirm: string; onClose: () => void; onConfirm: () => void; pending?: boolean; error?: string | null
}) {
  return <Alert.Root open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <Alert.Portal>
      <Alert.Overlay className="modal-overlay" />
      <Alert.Content className="modal confirm-dialog">
        <div className="modal-heading">
          <div><Alert.Title>{title}</Alert.Title><Alert.Description>{description}</Alert.Description></div>
        </div>
        <Message>{error}</Message>
        <footer className="modal-actions">
          <Alert.Cancel asChild><Button disabled={pending}>取消</Button></Alert.Cancel>
          <Alert.Action asChild><Button variant="danger" disabled={pending} onClick={event => { event.preventDefault(); onConfirm() }}>{confirm}</Button></Alert.Action>
        </footer>
      </Alert.Content>
    </Alert.Portal>
  </Alert.Root>
}
