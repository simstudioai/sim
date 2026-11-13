'use client'

import { useState } from 'react'
import { Dialog } from '@sim/emcn/dialog'
import { SelectField } from '@sim/emcn/field'
import { RecipientField } from '@sim/emcn-platform/workspace-fields'
import { toast } from '@/lib/toast/sink'
import {
  buildInviteFailureMessage,
  isEnterprise,
  quickValidateEmail,
  useDeploymentShape,
  useOrganizationPlanSeats,
  useSendWorkspaceInvitations,
  useSession,
  type WorkspacePermission,
} from '@/app/(product)/_lib/data/teammates'
import { plural } from '@/app/(product)/_lib/shared/plural'

const ROLES = [
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
  { value: 'admin', label: 'Admin' },
] as const

interface Recipient {
  address: string
  invalid?: boolean
}

interface InviteTeammatesModalProps {
  workspaceId: string
  workspaceName: string
  /** The organization the invite is scoped to; null for a personal workspace. */
  organizationId: string | null
  /** Set when the plan or policy blocks invites for this workspace. */
  inviteDisabledReason: string | null
  /** Whether the viewer administers the organization that hosts this workspace. */
  isOrganizationAdmin: boolean
  onClose: () => void
}

/**
 * Invite (docs/platform-brief.md L629): email addresses and the role they get in this workspace.
 * Failed addresses stay with their reasons so a retry resends only those; the seat warning never
 * blocks, because the server decides per address.
 */
export function InviteTeammatesModal({
  workspaceId,
  workspaceName,
  organizationId,
  inviteDisabledReason,
  isOrganizationAdmin,
  onClose,
}: InviteTeammatesModalProps) {
  const [recipients, setRecipients] = useState<Recipient[]>([])
  const [role, setRole] = useState<WorkspacePermission>('write')
  const { data: session } = useSession()
  const { billingEnabled } = useDeploymentShape()
  const send = useSendWorkspaceInvitations()
  const isOrganizationInvite = organizationId !== null
  const canSeeSeats = isOrganizationInvite && isOrganizationAdmin
  const seats = useOrganizationPlanSeats(organizationId ?? '', {
    enabled: billingEnabled && canSeeSeats,
  })
  const seatData = seats.data?.data
  const availableSeats = seatData ? Math.max(0, seatData.totalSeats - seatData.usedSeats) : 0
  /** Only Enterprise has a fixed seat cap; Team seats are provisioned as invitees accept. */
  const seatCapped = Boolean(
    canSeeSeats && seatData && isEnterprise(seatData.subscriptionPlan) && seatData.totalSeats > 0
  )
  const seatWarning =
    seatCapped && recipients.length > availableSeats
      ? `Only ${plural(availableSeats, 'seat')} available — invites beyond that may fail.`
      : undefined

  const viewerEmail = session?.user?.email?.toLowerCase()
  const addressProblem = (address: string): string | null => {
    const format = quickValidateEmail(address)
    if (!format.isValid) return format.reason ?? 'Invalid email'
    return address.toLowerCase() === viewerEmail ? 'You cannot invite yourself' : null
  }
  const problem = recipients
    .filter((recipient) => recipient.invalid)
    .map((recipient) => addressProblem(recipient.address))
    .find(Boolean)
  const blocked = Boolean(inviteDisabledReason)

  return (
    <Dialog
      open
      title='Invite people'
      accessibleName={`Invite people to ${workspaceName}`}
      description='Give people access to this workspace.'
      confirmLabel='Invite'
      confirmDisabled={blocked || recipients.length === 0 || Boolean(problem)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      onConfirm={async () => {
        const emails = recipients.map(({ address }) => address)
        const result = await send.mutateAsync({
          workspaceIds: [workspaceId],
          emails,
          permission: role,
          membership: isOrganizationInvite ? 'member' : undefined,
          organizationId,
        })
        const sent = [
          result.added.length > 0 && `${plural(result.added.length, 'member')} added`,
          result.successful.length > 0 && `${plural(result.successful.length, 'invite')} sent`,
        ].filter(Boolean)
        if (sent.length > 0) toast.success(sent.join(' · '))
        if (result.failed.length > 0) {
          setRecipients(result.failed.map((failure) => ({ address: failure.email })))
          throw new Error(buildInviteFailureMessage(result.failed, emails.length))
        }
      }}
    >
      <RecipientField
        label='Email addresses'
        placeholder='name@company.com'
        recipients={recipients}
        onRecipientsChange={setRecipients}
        validate={(address) => addressProblem(address) === null}
        error={problem ?? undefined}
        hint={inviteDisabledReason ?? seatWarning}
        disabled={blocked}
      />
      <SelectField
        label='Role'
        options={ROLES}
        value={role}
        onValueChange={setRole}
        disabled={blocked}
      />
    </Dialog>
  )
}
