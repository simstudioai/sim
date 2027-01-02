'use client'

import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import type { PermissionType } from '@/lib/workspaces/permissions/utils'
import { WORKSPACE_ROLE_OPTIONS } from '@/app/workspace/[workspaceId]/settings/components/team-management/components'
import { useSendWorkspaceInvitations } from '@/hooks/queries/invitations'

interface AddToWorkspaceModalProps {
  onClose: () => void
  organizationId: string
  member: { name: string; email: string }
  /** Team workspaces the person is not in yet; the modal opens only when there is one. */
  workspaces: { id: string; name: string }[]
}

/** Gives an organization member a role in one more team workspace, at once. */
export function AddToWorkspaceModal({
  onClose,
  organizationId,
  member,
  workspaces,
}: AddToWorkspaceModalProps) {
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? '')
  const [permission, setPermission] = useState<PermissionType>('write')
  const addToWorkspace = useSendWorkspaceInvitations()

  const handleAdd = async () => {
    const result = await addToWorkspace.mutateAsync({
      workspaceIds: [workspaceId],
      emails: [member.email],
      permission,
      organizationId,
    })
    const [failure] = result.failed
    if (failure) throw new Error(failure.error)
    if (result.requested.length > 0) toast.success('Request sent for approval')
  }

  return (
    <ChipModal
      open
      onOpenChange={(open) => {
        if (!open && !addToWorkspace.isPending) onClose()
      }}
      srTitle='Add to workspace'
    >
      <ChipModalHeader onClose={onClose} closeDisabled={addToWorkspace.isPending}>
        {`Add ${member.name || member.email} to a workspace`}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='dropdown'
          title='Workspace'
          value={workspaceId}
          onChange={setWorkspaceId}
          options={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
          align='start'
          disabled={addToWorkspace.isPending}
          required
        />
        <ChipModalField
          type='dropdown'
          title='Role'
          value={permission}
          onChange={setPermission}
          options={WORKSPACE_ROLE_OPTIONS}
          align='start'
          disabled={addToWorkspace.isPending}
          required
        />
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelDisabled={addToWorkspace.isPending}
        primaryAction={{
          label: 'Add',
          pendingLabel: 'Adding…',
          errorFallback: "Couldn't add to workspace",
          onClick: handleAdd,
          disabled: !workspaceId,
        }}
      />
    </ChipModal>
  )
}
