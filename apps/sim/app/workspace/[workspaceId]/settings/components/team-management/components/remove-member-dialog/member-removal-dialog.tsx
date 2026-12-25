'use client'

import { createLogger } from '@sim/logger'
import { RemoveMemberDialog } from '@/app/workspace/[workspaceId]/settings/components/team-management/components/remove-member-dialog/remove-member-dialog'
import { useMemberRemovalImpact, useRemoveMember } from '@/hooks/queries/organization'

const logger = createLogger('MemberRemovalDialog')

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
 * Confirms removing someone from the organization, disclosing the credentials that stop working
 * with them. The disclosure is re-read on every open and holds the confirm while it loads, so an
 * admin never confirms against a stale list.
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

  return (
    <RemoveMemberDialog
      open={open}
      memberName={target?.name ?? ''}
      isSelfRemoval={target?.isSelf}
      isExternalRemoval={target?.isExternal}
      breakingCredentials={[
        ...new Set(impact.data?.map((credential) => credential.displayName) ?? []),
      ]}
      credentialImpactPending={impact.isFetching}
      credentialImpactFailed={impact.isError}
      isSubmitting={removeMember.isPending}
      error={removeMember.error}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      onConfirmRemove={async () => {
        if (!target) return
        try {
          await removeMember.mutateAsync({ memberId: target.userId, orgId: organizationId })
          onRemoved(target)
        } catch (error) {
          logger.error('Failed to remove member', { error })
        }
      }}
      onCancel={onClose}
    />
  )
}
