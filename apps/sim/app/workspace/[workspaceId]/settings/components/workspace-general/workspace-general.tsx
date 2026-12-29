'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipModalField } from '@sim/emcn'
import { LogOut, Trash } from '@sim/emcn/icons'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { SettingsIdentitySection } from '@/components/settings/settings-identity-section'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { useWorkspaceExit } from '@/app/workspace/[workspaceId]/settings/hooks/use-workspace-exit'
import { useOrderedWorkspacesQuery, useUpdateWorkspace } from '@/hooks/queries/workspace'
import { useUploadWorkspaceLogo } from '@/hooks/queries/workspace-logo'

/**
 * The open workspace's own settings: its logo and name for its admins, and leaving or deleting
 * it. Readers see the logo and name and, unless they own it, Leave.
 */
export function WorkspaceGeneral() {
  const workspaceId = useWorkspaceHostContext().workspace.id
  const { data: session } = useSession()
  const permissions = useUserPermissionsContext()
  const workspacesQuery = useOrderedWorkspacesQuery()
  const workspaces = readableData(workspacesQuery)
  const workspace = workspaces?.find((w) => w.id === workspaceId)

  const uploadLogo = useUploadWorkspaceLogo(workspaceId)
  const updateWorkspace = useUpdateWorkspace()
  const { deleteWorkspace, leaveWorkspace } = useWorkspaceExit(workspaceId)

  const [isLeaveOpen, setIsLeaveOpen] = useState(false)
  const [isDeleteOpen, setIsDeleteOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  /**
   * The name the open Leave or Delete confirm shows. Held apart from the list: a pending leave
   * takes the workspace out of it, and the confirm (at the same place in both renders below) must
   * stay up to show a refusal.
   */
  const [exitName, setExitName] = useState('')

  const exitDialogs = (
    <>
      <ChipConfirmModal
        open={isLeaveOpen}
        onOpenChange={setIsLeaveOpen}
        title={`Leave ${exitName}`}
        text='You lose access to its workflows and data'
        confirm={{ label: 'Leave workspace', onClick: leaveWorkspace, pendingLabel: 'Leaving…' }}
      />

      <ChipConfirmModal
        open={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        title={`Delete ${exitName}`}
        defaultAction='none'
        text='All its workflows, tables, files, logs, and knowledge bases are permanently deleted. This cannot be undone'
        confirm={{
          label: 'Delete',
          onClick: deleteWorkspace,
          pendingLabel: 'Deleting…',
          disabled: deleteConfirmation !== exitName,
        }}
      >
        <ChipModalField
          type='input'
          title={
            <span>
              Type&nbsp;
              <span className='text-[var(--text-primary)]'>{exitName}</span>
              &nbsp;to confirm
            </span>
          }
          value={deleteConfirmation}
          onChange={setDeleteConfirmation}
        />
      </ChipConfirmModal>
    </>
  )

  if (!workspace) {
    return (
      <>
        <SettingsPanel>
          {workspacesQuery.error && (
            <QueryLoadError query={workspacesQuery} fallback="Couldn't load workspace" />
          )}
        </SettingsPanel>
        {exitDialogs}
      </>
    )
  }

  const canManage = canMutateWorkspaceSettingsSection(
    'workspace',
    workspaceRoleCapabilities(permissions)
  )
  const canDelete = canManage && (!workspace.managedByOrganization || workspace.isOrgAdmin)
  const isOnlyWorkspace = (workspaces?.length ?? 0) <= 1
  const canLeave = Boolean(
    session?.user?.id && session.user.id !== workspace.ownerId && !workspace.isOrgAdmin
  )

  return (
    <>
      <SettingsPanel
        actions={[
          ...(canLeave
            ? [
                {
                  id: 'leave',
                  label: 'Leave workspace',
                  icon: LogOut,
                  destructive: true,
                  onSelect: () => {
                    setExitName(workspace.name)
                    setIsLeaveOpen(true)
                  },
                },
              ]
            : []),
          ...(canDelete
            ? [
                {
                  id: 'delete',
                  label: 'Delete workspace',
                  icon: Trash,
                  destructive: true,
                  disabled: isOnlyWorkspace,
                  disabledReason: isOnlyWorkspace
                    ? "Your only workspace can't be deleted"
                    : undefined,
                  onSelect: () => {
                    setExitName(workspace.name)
                    setDeleteConfirmation('')
                    setIsDeleteOpen(true)
                  },
                },
              ]
            : []),
        ]}
      >
        <SettingsIdentitySection
          noun='workspace'
          name={workspace.name}
          logoUrl={workspace.logoUrl}
          canManage={canManage}
          isUploadingLogo={uploadLogo.isPending}
          onLogoSelect={(file) =>
            uploadLogo.mutate(file, {
              onError: (error) => toastError("Couldn't upload logo", error),
            })
          }
          onRename={(name) => updateWorkspace.mutateAsync({ workspaceId, name })}
        />
      </SettingsPanel>

      {exitDialogs}
    </>
  )
}
