'use client'

import type { ReactNode } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField, TextField } from '@sim/emcn/field'

interface ServiceAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Add for a new account, Reconnect for one replaced in place. */
  verb: 'Add' | 'Reconnect'
  /** What the dialog adds, such as "Atlassian service account"; the confirm names its last word. */
  subject: string
  /** The confirm's own noun, such as "service account" or "connection". */
  noun: string
  pending: boolean
  confirmDisabled: boolean
  onConfirm: () => unknown
  /** The provider's setup guide, offered at the footer's start. */
  docsUrl?: string
  /** What the provider needs before the account works that no field can say. */
  setupNote?: string
  displayName: string
  onDisplayNameChange: (value: string) => void
  /** What the account is named when the field is left empty. */
  displayNamePlaceholder: string
  description: string
  onDescriptionChange: (value: string) => void
  /** The provider's own fields, above the account's name and description. */
  children: ReactNode
}

/**
 * The frame every service-account dialog shares: its title and confirm, the provider's setup guide,
 * the provider's fields, then the account's display name and description.
 */
export function ServiceAccountDialog({
  open,
  onOpenChange,
  verb,
  subject,
  noun,
  pending,
  confirmDisabled,
  onConfirm,
  docsUrl,
  setupNote,
  displayName,
  onDisplayNameChange,
  displayNamePlaceholder,
  description,
  onDescriptionChange,
  children,
}: ServiceAccountDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${verb} ${subject}`}
      description={setupNote}
      confirmLabel={
        pending ? (verb === 'Add' ? 'Adding…' : 'Reconnecting…') : `${verb} ${noun}`
      }
      confirmDisabled={confirmDisabled}
      pending={pending}
      onConfirm={onConfirm}
      footerStartAction={
        docsUrl
          ? {
              label: 'Setup guide',
              variant: 'default',
              onClick: () => window.open(docsUrl, '_blank', 'noopener,noreferrer'),
            }
          : undefined
      }
    >
      {children}
      <TextField
        label='Display name'
        value={displayName}
        onChange={onDisplayNameChange}
        placeholder={displayNamePlaceholder}
        autoComplete='off'
        optional
      />
      <TextAreaField
        label='Description'
        value={description}
        onChange={onDescriptionChange}
        placeholder='What will you use this connection for?'
        maxLength={500}
        optional
      />
    </Dialog>
  )
}
