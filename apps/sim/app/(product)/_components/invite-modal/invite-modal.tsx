'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { SelectField } from '@sim/emcn/field'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { type InviteRole, useInvite } from '@/app/(product)/_lib/data/members'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import {
  isAssignableOrganizationRole,
  isWorkspacePermission,
  ORGANIZATION_ROLE_OPTIONS,
  WORKSPACE_ROLE_OPTIONS,
} from '@/app/(product)/_lib/shared/members'

interface InviteModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The organization the invite joins; null for a personal workspace. */
  organizationId: string | null
  /** The workspace the invite grants access to; absent invites to the organization alone. */
  workspace?: { id: string; name: string }
  /** Whether the viewer administers the organization: they may read seats and invite admins. */
  isOrganizationAdmin: boolean
  /** Why invites are closed here; the fields stay disabled and say so. */
  disabledReason: string | null
}

interface Recipient {
  address: string
  invalid?: boolean
}

/** The role picked by default: an organization's members, a workspace's writers. */
function defaultRole(inWorkspace: boolean) {
  return inWorkspace ? 'write' : 'member'
}

/**
 * Invites people to the organization, or to one workspace with the access they get there
 * (docs/platform-brief.md L629). Failed addresses stay in the field with their reasons so a retry
 * resends only those; the seat hint never blocks, because the server decides per address.
 */
export function InviteModal({
  open,
  onOpenChange,
  organizationId,
  workspace,
  isOrganizationAdmin,
  disabledReason,
}: InviteModalProps) {
  const invite = useInvite({
    organizationId,
    workspaceId: workspace?.id ?? null,
    isOrganizationAdmin,
    open,
  })
  const inWorkspace = workspace !== undefined
  const [recipients, setRecipients] = useState<Recipient[]>([])
  const [role, setRole] = useState<string>(defaultRole(inWorkspace))
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setRecipients([])
      setRole(defaultRole(inWorkspace))
    }
  }

  const roleOptions = inWorkspace ? WORKSPACE_ROLE_OPTIONS : ORGANIZATION_ROLE_OPTIONS
  let grant: InviteRole | null = null
  if (inWorkspace && isWorkspacePermission(role)) grant = { kind: 'workspace', permission: role }
  if (!inWorkspace && isAssignableOrganizationRole(role)) grant = { kind: 'organization', role }
  const blocked = disabledReason !== null
  const problem = recipients
    .filter((recipient) => recipient.invalid)
    .map((recipient) => invite.addressProblem(recipient.address))
    .find(Boolean)

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title='Invite people'
      accessibleName={workspace ? `Invite people to ${workspace.name}` : undefined}
      description={
        workspace ? 'Give people access to this workspace' : 'Add people to this organization'
      }
      confirmLabel='Send invites'
      confirmDisabled={blocked || !grant || recipients.length === 0 || Boolean(problem)}
      onConfirm={async () => {
        if (!grant) return
        const { failed, message } = await invite.submit(
          recipients.map(({ address }) => address),
          grant
        )
        if (message) {
          setRecipients(failed.map((address) => ({ address })))
          throw new Error(message)
        }
      }}
    >
      <RecipientField
        label='Email addresses'
        placeholder='name@company.com'
        recipients={recipients}
        onRecipientsChange={setRecipients}
        validate={(address) => invite.addressProblem(address) === null}
        error={problem ?? undefined}
        hint={disabledReason ?? invite.seatHint(recipients.length)}
        disabled={blocked}
      />
      <SelectField
        label={inWorkspace ? 'Access' : 'Role'}
        options={roleOptions}
        value={role}
        onValueChange={setRole}
        disabled={blocked}
      />
    </Dialog>
  )
}

interface OrganizationInviteModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The entry's own invite rule, so the modal never disagrees with the button that opened it. */
  canInvite: boolean
}

/** The organization-wide invite, for the entries inside the organization's own surface. */
export function OrganizationInviteModal({
  open,
  onOpenChange,
  canInvite,
}: OrganizationInviteModalProps) {
  const { organization, viewer } = useOrganization()
  return (
    <InviteModal
      open={open}
      onOpenChange={onOpenChange}
      organizationId={organization.id}
      isOrganizationAdmin={viewer.isAdmin}
      disabledReason={canInvite ? null : 'Invitations are turned off for this organization'}
    />
  )
}
