'use client'

import { type ReactNode, useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { normalizeEmail } from '@sim/utils/string'
import { quickValidateEmail } from '@/lib/messaging/email/validation'

/** The format check every invite applies to each email before it becomes a tag. */
export function validateInviteEmail(email: string): string | null {
  const result = quickValidateEmail(email)
  return result.isValid ? null : (result.reason ?? 'Invalid email')
}

interface InviteDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  srTitle?: string
  emails: string[]
  onEmailsChange: (emails: string[]) => void
  /** Checks one email; defaults to the format check. */
  validate?: (email: string) => string | null
  emailsHint?: string | null
  emailsPlaceholder?: string
  /** Disables the emails field, such as for a viewer who may not invite. */
  emailsDisabled?: boolean
  /** What the invite grants: workspaces, roles. */
  children?: ReactNode
  error?: string | null
  pending: boolean
  /** Whether the rest of the form allows sending; the dialog itself requires an email. */
  canSubmit: boolean
  submitLabel?: string
  /** Sends to these emails: the tags, plus an address still being typed. */
  onSubmit: (emails: string[]) => void
}

/**
 * The one invite dialog: emails as tags, the target's own fields (workspaces, role), the delivery
 * error, then Send. Every flow that invites people by email renders through it.
 */
export function InviteDialog({ open, onOpenChange, srTitle, ...props }: InviteDialogProps) {
  return (
    <ChipModal
      open={open}
      onOpenChange={(nextOpen) => {
        if (!props.pending) onOpenChange(nextOpen)
      }}
      dismissDisabled={props.pending}
      srTitle={srTitle ?? props.title}
    >
      <InviteDialogContent {...props} onClose={() => onOpenChange(false)} />
    </ChipModal>
  )
}

/**
 * The dialog's contents, mounted only while it is open, so a typed address never outlives it. A
 * valid address typed but not yet a tag counts: Send is enabled for it and sends to it.
 */
function InviteDialogContent({
  onClose,
  title,
  emails,
  onEmailsChange,
  validate = validateInviteEmail,
  emailsHint,
  emailsPlaceholder,
  emailsDisabled = false,
  children,
  error,
  pending,
  canSubmit,
  submitLabel = 'Send invites',
  onSubmit,
}: Omit<InviteDialogProps, 'open' | 'onOpenChange' | 'srTitle'> & { onClose: () => void }) {
  const [draft, setDraft] = useState('')
  const typed = normalizeEmail(draft)
  const typedIsNew = typed !== '' && !emails.includes(typed) && validate(typed) === null
  const submit = () => {
    if (!typedIsNew) return onSubmit(emails)
    const next = [...emails, typed]
    onEmailsChange(next)
    onSubmit(next)
  }
  const close = () => {
    if (!pending) onClose()
  }
  return (
    <>
      <ChipModalHeader onClose={close}>{title}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='emails'
          title='Emails'
          required
          value={emails}
          onChange={onEmailsChange}
          validate={validate}
          hint={emailsHint}
          placeholder={emailsPlaceholder}
          disabled={pending || emailsDisabled}
          onDraftChange={setDraft}
        />
        {children}
        <ChipModalError>{error}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        cancelDisabled={pending}
        primaryAction={{
          label: pending ? 'Sending…' : submitLabel,
          onClick: submit,
          disabled: !canSubmit || (emails.length === 0 && !typedIsNew) || pending,
        }}
      />
    </>
  )
}
