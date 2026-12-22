'use client'

import type { ReactNode } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField, TextField } from '@sim/emcn/field'
import { CredentialMark } from '@/app/(product)/_components/credential-mark/credential-mark'

interface ServiceAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Whose logo the title leads with, such as `atlassian-service-account`. */
  serviceAccountProviderId: string
  /** Such as "Add Atlassian service account" or "Reconnect PostgreSQL connection". */
  title: string
  /** Such as "Add service account". */
  confirmLabel: string
  /** The confirm while the account saves: "Adding…", or "Verifying…" where the server checks it. */
  pendingLabel: string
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
  serviceAccountProviderId,
  title,
  confirmLabel,
  pendingLabel,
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
      title={title}
      leading={<CredentialMark providerId={serviceAccountProviderId} />}
      description={setupNote}
      confirmLabel={pending ? pendingLabel : confirmLabel}
      confirmDisabled={confirmDisabled}
      pending={pending}
      onConfirm={onConfirm}
      footerStartAction={docsUrl ? { label: 'Setup guide', href: docsUrl } : undefined}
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
