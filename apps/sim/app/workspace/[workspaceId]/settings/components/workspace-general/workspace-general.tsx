'use client'

import { useRef, useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
  OverflowText,
  Spinner,
  Tooltip,
} from '@sim/emcn'
import { Camera, LogOut, Pencil, Trash } from '@sim/emcn/icons'
import { IdentityTile } from '@/components/identity-tile/identity-tile'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { toastError } from '@/lib/api/client/error-toast'
import { readableData } from '@/lib/api/client/errors'
import { useSession } from '@/lib/auth/client'
import { LOGO_ACCEPT_ATTRIBUTE } from '@/lib/uploads/client/logo-file'
import { getWorkspaceInitial } from '@/lib/workspaces/initials'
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
  const { editPausedReason } = permissions
  const workspacesQuery = useOrderedWorkspacesQuery()
  const workspaces = readableData(workspacesQuery)
  const workspace = workspaces?.find((w) => w.id === workspaceId)

  const uploadLogo = useUploadWorkspaceLogo(workspaceId)
  const logoInputRef = useRef<HTMLInputElement>(null)
  const { deleteWorkspace, leaveWorkspace } = useWorkspaceExit(workspaceId)

  const [isRenameOpen, setIsRenameOpen] = useState(false)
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
        title='Leave workspace'
        text={[
          'You lose access to every workflow and all data in ',
          { text: exitName, bold: true },
          '. This cannot be undone',
        ]}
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
          placeholder={exitName}
        />
      </ChipConfirmModal>
    </>
  )

  if (!workspace) {
    return (
      <>
        <SettingsPanel>
          {workspacesQuery.error && (
            <QueryLoadError query={workspacesQuery} fallback="Couldn't load this workspace" />
          )}
        </SettingsPanel>
        {exitDialogs}
      </>
    )
  }

  const canManage = permissions.hasAdminRole
  const canDelete = canManage && (!workspace.managedByOrganization || workspace.isOrgAdmin)
  const isOnlyWorkspace = (workspaces?.length ?? 0) <= 1
  const canLeave = Boolean(
    session?.user?.id && session.user.id !== workspace.ownerId && !workspace.isOrgAdmin
  )
  const logo = (
    <IdentityTile
      size='lg'
      initial={getWorkspaceInitial(workspace.name)}
      logoUrl={workspace.logoUrl}
      alt={workspace.name}
    />
  )

  return (
    <>
      <SettingsPanel>
        <SettingsSection label='Workspace'>
          <SettingsRow label='Logo'>
            {canManage ? (
              <>
                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <button
                      type='button'
                      aria-label='Change workspace logo'
                      aria-busy={uploadLogo.isPending}
                      aria-disabled={editPausedReason ? true : undefined}
                      disabled={uploadLogo.isPending}
                      className='group relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg aria-disabled:cursor-not-allowed'
                      onClick={() => {
                        if (!editPausedReason) logoInputRef.current?.click()
                      }}
                    >
                      {logo}
                      <div
                        className={cn(
                          'absolute inset-0 flex items-center justify-center bg-black/50 transition-opacity',
                          uploadLogo.isPending
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-aria-disabled:opacity-0'
                        )}
                      >
                        {uploadLogo.isPending ? (
                          <Spinner className='text-white' />
                        ) : (
                          <Camera className='size-3.5 text-white' />
                        )}
                      </div>
                    </button>
                  </Tooltip.Trigger>
                  <Tooltip.Content>
                    {editPausedReason ?? (uploadLogo.isPending ? 'Uploading' : 'Change logo')}
                  </Tooltip.Content>
                </Tooltip.Root>
                <input
                  ref={logoInputRef}
                  type='file'
                  accept={LOGO_ACCEPT_ATTRIBUTE}
                  className='hidden'
                  disabled={uploadLogo.isPending}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    if (!file) return
                    uploadLogo.mutate(file, {
                      onError: (error) => toastError("Couldn't upload logo", error),
                    })
                  }}
                />
              </>
            ) : (
              logo
            )}
          </SettingsRow>

          <SettingsRow label='Name'>
            {canManage ? (
              <Chip
                variant='border-shadow'
                rightIcon={Pencil}
                aria-label={`Rename workspace: ${workspace.name}`}
                disabled={Boolean(editPausedReason)}
                disabledReason={editPausedReason}
                onClick={() => setIsRenameOpen(true)}
              >
                <span className='block max-w-60 truncate'>{workspace.name}</span>
              </Chip>
            ) : (
              <OverflowText
                label={workspace.name}
                className='block max-w-[min(28rem,100cqw)] text-sm text-[var(--text-primary)]'
              />
            )}
          </SettingsRow>

          {canLeave && (
            <SettingsRow label='Leave workspace'>
              <Chip
                variant='border-shadow'
                destructiveHover
                leftIcon={LogOut}
                onClick={() => {
                  setExitName(workspace.name)
                  setIsLeaveOpen(true)
                }}
              >
                Leave
              </Chip>
            </SettingsRow>
          )}

          {canDelete && (
            <SettingsRow label='Delete workspace'>
              <Chip
                variant='border-shadow'
                destructiveHover
                leftIcon={Trash}
                disabled={isOnlyWorkspace || Boolean(editPausedReason)}
                disabledReason={
                  editPausedReason ??
                  (isOnlyWorkspace ? "Your only workspace can't be deleted" : undefined)
                }
                onClick={() => {
                  setExitName(workspace.name)
                  setDeleteConfirmation('')
                  setIsDeleteOpen(true)
                }}
              >
                Delete
              </Chip>
            </SettingsRow>
          )}
        </SettingsSection>
      </SettingsPanel>

      {exitDialogs}
      <RenameWorkspaceModal
        open={isRenameOpen}
        onOpenChange={setIsRenameOpen}
        workspaceId={workspaceId}
        currentName={workspace.name}
      />
    </>
  )
}

interface RenameWorkspaceModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  currentName: string
}

/** Renames the workspace; a failed save keeps the dialog open with the error. */
function RenameWorkspaceModal({
  open,
  onOpenChange,
  workspaceId,
  currentName,
}: RenameWorkspaceModalProps) {
  const updateWorkspace = useUpdateWorkspace()
  const [name, setName] = useState(currentName)
  // Seed on each open: the modal stays mounted between opens.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setName(currentName)
  }

  const trimmed = name.trim()

  return (
    <ChipModal open={open} onOpenChange={onOpenChange} srTitle='Rename workspace'>
      <ChipModalHeader onClose={() => onOpenChange(false)}>Rename workspace</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          onChange={setName}
          maxLength={100}
          autoComplete='off'
          required
        />
      </ChipModalBody>
      <ChipModalFooter
        onCancel={() => onOpenChange(false)}
        primaryAction={{
          label: 'Save',
          pendingLabel: 'Saving…',
          errorFallback: "Couldn't rename workspace",
          disabled: !trimmed,
          onClick: () =>
            trimmed === currentName
              ? onOpenChange(false)
              : updateWorkspace.mutateAsync({ workspaceId, name: trimmed }),
        }}
      />
    </ChipModal>
  )
}
