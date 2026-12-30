'use client'

import { ChipConfirmModal } from '@sim/emcn'
import { formatQuotedNameList } from '@sim/utils/string'
import { useMemberRemovalImpact, useRemoveMember } from '@/hooks/queries/organization'

const MAX_LISTED_CREDENTIALS = 3

/** Who is being removed from the organization; the viewer themselves when they leave. */
export interface MemberRemovalTarget {
  userId: string
  /** Shown in the confirmation: the organization's name when the viewer leaves. */
  name: string
  isSelf: boolean
  isExternal: boolean
}

interface MemberRemovalDialogProps {
  organizationId: string
  open: boolean
  /** Kept while the dialog closes, so its text does not change mid-animation. */
  target: MemberRemovalTarget | null
  onClose: () => void
  onRemoved: (target: MemberRemovalTarget) => void
}

/**
 * Confirms removing someone from the organization, disclosing the identity-bound credentials
 * (OAuth accounts, personal env keys) that stop working with them until a remaining member
 * reconnects them. The disclosure never blocks; it is re-read on every open and holds the confirm
 * while it loads, so an admin never confirms against a stale list.
 */
export function MemberRemovalDialog({
  organizationId,
  open,
  target,
  onClose,
  onRemoved,
}: MemberRemovalDialogProps) {
  const removeMember = useRemoveMember()
  const impact = useMemberRemovalImpact(organizationId, target?.userId, { enabled: open })
  const isSelf = target?.isSelf ?? false
  const name = target?.name ?? ''
  const title = isSelf ? `Leave ${name}` : `Remove ${name}`
  const impactPending = impact.isFetching
  const breakingCredentials = [
    ...new Set(impact.data?.map((credential) => credential.displayName) ?? []),
  ]

  const credentialWarning = impact.isError
    ? `Couldn't check which credentials this affects. Credentials tied to ${isSelf ? 'you' : 'them'} may stop working`
    : breakingCredentials.length > 0
      ? `${breakingCredentials.length === 1 ? 'A credential' : `${breakingCredentials.length} credentials`} ${
          isSelf ? 'you own' : 'they own'
        } (${formatQuotedNameList(breakingCredentials, MAX_LISTED_CREDENTIALS)}) ${breakingCredentials.length === 1 ? 'stops' : 'stop'} working in organization workspaces until another member reconnects ${
          breakingCredentials.length === 1 ? 'it' : 'them'
        }`
      : null

  return (
    <ChipConfirmModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      srTitle={title}
      title={title}
      text={
        isSelf
          ? 'You lose access to its resources'
          : target?.isExternal
            ? 'They lose access to every organization workspace and the credentials shared in them. This cannot be undone'
            : 'They lose access to the organization. This cannot be undone'
      }
      confirm={{
        label: isSelf ? 'Leave' : 'Remove',
        pendingLabel: isSelf ? 'Leaving…' : 'Removing…',
        onClick: async () => {
          if (!target) return
          await removeMember.mutateAsync({ memberId: target.userId, orgId: organizationId })
          onRemoved(target)
        },
        /**
         * `disabled`, not `pending`: the impact check is a precondition, and `pending` also locks
         * Cancel, which must stay available while only the disclosure loads.
         */
        disabled: impactPending,
        disabledReason: impactPending
          ? 'Checking which connected credentials this affects'
          : undefined,
      }}
    >
      {!impactPending && credentialWarning ? (
        <p className='mt-1 px-2 text-caption text-[var(--text-muted)]'>{credentialWarning}</p>
      ) : null}
    </ChipConfirmModal>
  )
}
