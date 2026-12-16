'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { SelectField } from '@sim/emcn/field'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import type { CredentialMember } from '@/app/(product)/_lib/integrations/credential-model'

interface CredentialInviteProps {
  /** Who can be given access: people who may use the credential and do not have it yet. */
  people: readonly IntegrationPerson[]
  onAdd: (people: readonly IntegrationPerson[], role: CredentialMember['role']) => void
  onClose: () => void
}

const ROLES = [
  { value: 'member', label: 'Member' },
  { value: 'admin', label: 'Admin' },
] as const

/**
 * Invite (docs/platform-brief.md L455): email addresses and a role. An address must belong to someone
 * who can be given access; the dialog names any that cannot and keeps the draft.
 */
export function CredentialInvite({ people, onAdd, onClose }: CredentialInviteProps) {
  const byEmail = new Map(
    people.flatMap((person) => (person.email ? [[person.email.toLowerCase(), person]] : []))
  )
  const [recipients, setRecipients] = useState<{ address: string; invalid?: boolean }[]>([])
  const [role, setRole] = useState<CredentialMember['role']>('member')
  // The field's error also blocks the form's submit, so it shows only beside a rejected address.
  const rejected = recipients.some((recipient) => recipient.invalid)
  return (
    <Dialog
      open
      title='Invite people'
      description='Give people in this workspace access to this credential.'
      confirmLabel='Invite'
      confirmDisabled={!recipients.length || rejected}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={() => {
        const invited = recipients.flatMap(
          (recipient) => byEmail.get(recipient.address.toLowerCase()) ?? []
        )
        if (invited.length !== recipients.length) {
          setRecipients(
            recipients.map((recipient) => ({
              ...recipient,
              invalid: !byEmail.has(recipient.address.toLowerCase()),
            }))
          )
          return false
        }
        onAdd(invited, role)
      }}
    >
      <RecipientField
        label='Email addresses'
        placeholder='name@company.com'
        recipients={recipients}
        onRecipientsChange={setRecipients}
        error={rejected ? 'Only people in this workspace can be given access.' : undefined}
      />
      <SelectField
        label='Role'
        options={ROLES}
        value={role}
        onValueChange={(value) => setRole(value === 'admin' ? 'admin' : 'member')}
      />
    </Dialog>
  )
}
