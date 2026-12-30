'use client'

import type { ReactNode } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'

interface SourceSetupModalProps {
  title: ReactNode
  srTitle: string
  onClose: () => void
  /** Blocks dismissal while a save is in flight. */
  pending?: boolean
  error?: ReactNode
  /** The step's save; without one the footer only dismisses. */
  primaryAction?: { label: string; onClick: () => void; disabled?: boolean }
  /** Off for a step that acts from its own rows, such as a source catalog. */
  footer?: boolean
  children: ReactNode
}

/**
 * The one "add or configure a search source" dialog: title, the source's stacked fields, its
 * error, then Cancel and the step's save. Adding a source, Generic secrets, a provider's search
 * settings and Slack setup all render through it.
 */
export function SourceSetupModal({
  title,
  srTitle,
  onClose,
  pending = false,
  error,
  primaryAction,
  footer = true,
  children,
}: SourceSetupModalProps) {
  const close = () => {
    if (!pending) onClose()
  }
  return (
    <ChipModal
      open
      dismissDisabled={pending}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      srTitle={srTitle}
    >
      <ChipModalHeader onClose={close}>{title}</ChipModalHeader>
      <ChipModalBody>
        {children}
        {error !== undefined && <ChipModalError>{error}</ChipModalError>}
      </ChipModalBody>
      {footer &&
        (primaryAction ? (
          <ChipModalFooter
            onCancel={close}
            primaryAction={{ ...primaryAction, disabled: primaryAction.disabled || pending }}
          />
        ) : (
          <ChipModalFooter onCancel={close} defaultAction='dismiss' />
        ))}
    </ChipModal>
  )
}
