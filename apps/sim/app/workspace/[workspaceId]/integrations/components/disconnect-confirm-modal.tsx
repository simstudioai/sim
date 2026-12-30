'use client'

import type { ComponentProps, ReactNode } from 'react'
import { ChipConfirmModal } from '@sim/emcn'

type ChipConfirmModalProps = ComponentProps<typeof ChipConfirmModal>

interface DisconnectConfirmModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The connected account's name, in the title. */
  name: string
  /** The consequence; every account that names none shares one. */
  text?: ChipConfirmModalProps['text']
  onConfirm: () => Promise<unknown>
  disabled?: boolean
  disabledReason?: string
  children?: ReactNode
}

/** The one confirm for disconnecting an account, on the workspace and organization pages alike. */
export function DisconnectConfirmModal({
  open,
  onOpenChange,
  name,
  text = 'Workflows and agents using it lose access. You can reconnect later',
  onConfirm,
  disabled,
  disabledReason,
  children,
}: DisconnectConfirmModalProps) {
  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={onOpenChange}
      title={`Disconnect ${name}`}
      text={text}
      confirm={{
        label: 'Disconnect',
        pendingLabel: 'Disconnecting…',
        onClick: onConfirm,
        disabled,
        disabledReason,
      }}
    >
      {children}
    </ChipConfirmModal>
  )
}
