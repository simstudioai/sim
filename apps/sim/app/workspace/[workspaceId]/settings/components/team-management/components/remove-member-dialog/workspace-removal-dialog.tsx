'use client'

import { ChipConfirmModal } from '@sim/emcn'
import { useRemoveWorkspaceMember } from '@/hooks/queries/invitations'

/** Who loses access to which organization workspace. */
export interface WorkspaceRemovalTarget {
  userId: string
  name: string
  workspaceId: string
  workspaceName: string
}

interface WorkspaceRemovalDialogProps {
  organizationId: string
  /** Open while set. */
  target: WorkspaceRemovalTarget | null
  onClose: () => void
}

/** Confirms removing one person from one organization workspace. */
export function WorkspaceRemovalDialog({
  organizationId,
  target,
  onClose,
}: WorkspaceRemovalDialogProps) {
  const removeMember = useRemoveWorkspaceMember()

  return (
    <ChipConfirmModal
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={`Remove ${target?.name ?? 'member'}`}
      text={`They lose access to ${target?.workspaceName ?? 'this workspace'}`}
      confirm={{
        label: 'Remove',
        pendingLabel: 'Removing…',
        onClick: () =>
          target &&
          removeMember.mutateAsync({
            userId: target.userId,
            workspaceId: target.workspaceId,
            organizationId,
          }),
      }}
    />
  )
}
