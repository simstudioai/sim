'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Button,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModalError,
  ChipModalField,
  Switch,
  toast,
} from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import type { MothershipEnvironment } from '@/lib/api/contracts'
import { useSession } from '@/lib/auth/client'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { AddUserModal } from '@/app/workspace/[workspaceId]/settings/components/admin/add-user-modal'
import {
  adminParsers,
  adminUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/admin/search-params'
import { useRecentImpersonations } from '@/app/workspace/[workspaceId]/settings/components/admin/use-recent-impersonations'
import { Mothership } from '@/app/workspace/[workspaceId]/settings/components/mothership/mothership'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import {
  type AdminUser,
  useAdminUsers,
  useAdminUsersByEmails,
  useBanUser,
  useImpersonateUser,
  useResetUserTwoFactor,
  useSendPasswordReset,
  useSetUserRole,
  useUnbanUser,
} from '@/hooks/queries/admin-users'
import { useGeneralSettings, useUpdateGeneralSetting } from '@/hooks/queries/general-settings'
import { useImportWorkflow } from '@/hooks/queries/workflows'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { clearUserData } from '@/stores'

const PAGE_SIZE = 20 as const

/**
 * The row action awaiting confirmation. Holds ids, never the user row, so a
 * refetch while the modal is open refreshes the name it shows without
 * redirecting the action the admin committed to.
 */
type PendingUserAction =
  | { type: 'ban'; userId: string }
  | { type: 'role'; userId: string; nextRole: 'admin' | 'user' }
  | { type: 'reset-two-factor'; userId: string }

const MOTHERSHIP_ENV_OPTIONS: { value: MothershipEnvironment; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'dev', label: 'Dev' },
  { value: 'staging', label: 'Staging' },
  { value: 'prod', label: 'Prod' },
]

export function Admin() {
  const { data: session } = useSession()

  const { data: settings } = useGeneralSettings()
  const updateSetting = useUpdateGeneralSetting()
  const importWorkflow = useImportWorkflow()

  const setUserRole = useSetUserRole()
  const banUser = useBanUser()
  const unbanUser = useUnbanUser()
  const impersonateUser = useImpersonateUser()
  const sendPasswordReset = useSendPasswordReset()
  const resetTwoFactor = useResetUserTwoFactor()
  const { recentEmails, recordImpersonation } = useRecentImpersonations()
  const { data: recentUsers } = useAdminUsersByEmails(recentEmails)

  const [workflowId, setWorkflowId] = useState('')
  const [targetWorkspaceId, setTargetWorkspaceId] = useState('')
  const [impersonatingUserId, setImpersonatingUserId] = useState<string | null>(null)
  const isImpersonating = impersonatingUserId !== null || impersonateUser.isPending
  const discardImport = () => {
    setWorkflowId('')
    setTargetWorkspaceId('')
  }
  const importGuard = useSettingsUnsavedGuard({
    isDirty: Boolean(workflowId.trim() || targetWorkspaceId.trim()),
    navigationBlocked: importWorkflow.isPending || isImpersonating,
    onDiscard: discardImport,
  })

  /**
   * The input is controlled by the instant URL value; only the URL write is debounced. Users are
   * searched on the server, so the query reads a debounced copy.
   */
  const [{ q: searchTerm }, setAdminParams] = useQueryStates(adminParsers, adminUrlKeys)
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setAdminParams({ q: value }, options)
  )
  const searchQuery = useSearchFilterValue(searchTerm, SEARCH_DEBOUNCE_MS).trim()

  const [pendingAction, setPendingAction] = useState<PendingUserAction | null>(null)
  const [banReason, setBanReason] = useState('')
  const [impersonationGuardError, setImpersonationGuardError] = useState<string | null>(null)
  const [isAddUserOpen, setIsAddUserOpen] = useState(false)
  const [provisionWarning, setProvisionWarning] = useState<string | null>(null)

  const usersQuery = useAdminUsers(PAGE_SIZE, searchQuery)
  const searchedUsers = usersQuery.data?.pages.flatMap((page) => page.users)

  const handleSuperUserModeToggle = async (checked: boolean) => {
    if (checked !== settings?.superUserModeEnabled && !updateSetting.isPending) {
      await updateSetting.mutateAsync({ key: 'superUserModeEnabled', value: checked })
    }
  }

  const handleMothershipEnvironmentChange = async (nextEnvironment: MothershipEnvironment) => {
    if (nextEnvironment !== settings?.mothershipEnvironment && !updateSetting.isPending) {
      await updateSetting.mutateAsync({
        key: 'mothershipEnvironment',
        value: nextEnvironment,
      })
    }
  }

  const handleImpersonate = (userId: string, email: string) => {
    if (isImpersonating || importWorkflow.isPending) return
    setImpersonationGuardError(null)
    if (session?.user?.role !== 'admin') {
      setImpersonatingUserId(null)
      setImpersonationGuardError('Only admins can impersonate users.')
      return
    }

    importGuard.guardBack(() => {
      setImpersonatingUserId(userId)
      impersonateUser.reset()
      impersonateUser.mutate(
        { userId },
        {
          onError: () => {
            setImpersonatingUserId(null)
          },
          onSuccess: async () => {
            recordImpersonation(email)
            await clearUserData({ preserveRecentImpersonations: true })
            window.location.assign(APP_ENTRY_PATH)
          },
        }
      )
    })
  }

  const handleImport = () => {
    const sourceId = workflowId.trim()
    const targetId = targetWorkspaceId.trim()
    if (!sourceId || !targetId || importWorkflow.isPending || isImpersonating) return
    importWorkflow.mutate(
      { workflowId: sourceId, targetWorkspaceId: targetId },
      {
        onSuccess: discardImport,
      }
    )
  }

  const pendingUser = pendingAction
    ? (searchedUsers?.find((u) => u.id === pendingAction.userId) ??
      recentUsers?.find((u) => u.id === pendingAction.userId) ??
      null)
    : null
  const isDemotion = pendingAction?.type === 'role' && pendingAction.nextRole === 'user'

  const closePendingAction = () => {
    setPendingAction(null)
    setBanReason('')
  }

  const handleConfirmBan = () => {
    if (pendingAction?.type !== 'ban') return
    const trimmedReason = banReason.trim()
    banUser.mutate(
      {
        userId: pendingAction.userId,
        ...(trimmedReason ? { banReason: trimmedReason } : {}),
      },
      { onSuccess: closePendingAction }
    )
  }

  const handleConfirmRoleChange = () => {
    if (pendingAction?.type !== 'role') return
    setUserRole.mutate(
      { userId: pendingAction.userId, role: pendingAction.nextRole },
      { onSuccess: closePendingAction }
    )
  }

  const handleConfirmResetTwoFactor = () => {
    if (pendingAction?.type !== 'reset-two-factor') return
    const email = pendingUser?.email ?? 'this user'
    resetTwoFactor.mutate(
      { userId: pendingAction.userId, email },
      {
        onSuccess: () => {
          closePendingAction()
          toast.success(`Two-factor reset for ${email}. They were signed out.`)
        },
      }
    )
  }

  const pendingUserIds = new Set<string>()
  for (const mutation of [
    setUserRole,
    banUser,
    unbanUser,
    impersonateUser,
    sendPasswordReset,
    resetTwoFactor,
  ]) {
    if (mutation.isPending && mutation.variables?.userId)
      pendingUserIds.add(mutation.variables.userId)
  }
  if (impersonatingUserId) pendingUserIds.add(impersonatingUserId)

  const userActions = (u: AdminUser) => {
    const disabled = pendingUserIds.has(u.id)
    return [
      {
        label: impersonatingUserId === u.id ? 'Switching...' : 'Impersonate',
        onSelect: () => handleImpersonate(u.id, u.email),
        disabled: importWorkflow.isPending || isImpersonating || disabled,
      },
      {
        label: 'Reset password',
        onSelect: () => {
          setProvisionWarning(null)
          sendPasswordReset.mutate(
            { userId: u.id, email: u.email },
            {
              onSuccess: () => toast.success(`Password reset email sent to ${u.email}`),
              onError: (error) =>
                toast.error(
                  getErrorMessage(error, `Could not send a password reset email to ${u.email}`)
                ),
            }
          )
        },
        disabled,
      },
      {
        label: 'Reset two-factor',
        onSelect: () => {
          resetTwoFactor.reset()
          setPendingAction({ type: 'reset-two-factor', userId: u.id })
        },
        disabled,
      },
      {
        label: u.role === 'admin' ? 'Demote' : 'Promote',
        onSelect: () => {
          setUserRole.reset()
          setPendingAction({
            type: 'role',
            userId: u.id,
            nextRole: u.role === 'admin' ? 'user' : 'admin',
          })
        },
        disabled,
      },
      u.banned
        ? { label: 'Unban', onSelect: () => unbanUser.mutate({ userId: u.id }), disabled }
        : {
            label: 'Ban',
            onSelect: () => {
              banUser.reset()
              setBanReason('')
              setPendingAction({ type: 'ban', userId: u.id })
            },
            destructive: true,
            disabled,
          },
    ]
  }

  const renderUserRow = (u: AdminUser) => (
    <ActivityRow
      key={u.id}
      readOnly
      density='comfortable'
      title={u.name || u.email}
      detail={u.email}
      textMetadata={[u.role === 'admin' ? 'Admin' : 'User', u.banned ? 'Banned' : null]
        .filter(Boolean)
        .join(' · ')}
      actions={
        u.id === session?.user?.id ? undefined : (
          <RowActionsMenu label={`${u.email} actions`} actions={userActions(u)} />
        )
      }
    />
  )

  const isSearching = searchQuery.length > 0
  const listedUsers = isSearching ? (searchedUsers ?? []) : (recentUsers ?? [])
  const actionError =
    impersonationGuardError ||
    (unbanUser.error || impersonateUser.error)?.message ||
    (unbanUser.isError || impersonateUser.isError ? 'Action failed. Please try again.' : null)

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search users by email or ID...',
      }}
    >
      <SettingsList
        title={isSearching ? 'Users' : 'Recently impersonated'}
        empty={
          isSearching
            ? usersQuery.isPending
              ? undefined
              : 'No users found'
            : 'No recent impersonations'
        }
        actions={<Chip onClick={() => setIsAddUserOpen(true)}>Add user</Chip>}
        status={
          isSearching && usersQuery.error && !usersQuery.data ? (
            <SettingsQueryErrorState
              error={usersQuery.error}
              fallback='Failed to fetch users'
              isRetrying={usersQuery.isFetching}
              onRetry={() => void usersQuery.refetch()}
            />
          ) : undefined
        }
      >
        {listedUsers.map(renderUserRow)}
      </SettingsList>
      {isSearching && (
        <SettingsListPagination
          hasNextPage={usersQuery.hasNextPage}
          isFetchingNextPage={usersQuery.isFetchingNextPage}
          isFetchNextPageError={usersQuery.isFetchNextPageError}
          error={usersQuery.error}
          fetchNextPage={usersQuery.fetchNextPage}
          fallback='Failed to load more users'
        />
      )}
      {actionError && <p className='text-caption text-[var(--text-error)]'>{actionError}</p>}
      {provisionWarning && (
        <p className='text-caption text-[var(--text-error)]'>{provisionWarning}</p>
      )}
      {sendPasswordReset.isPending && sendPasswordReset.variables && (
        <p className='text-caption text-[var(--text-muted)]'>
          Sending a password reset email to {sendPasswordReset.variables.email}...
        </p>
      )}

      <SettingsSection label='Settings'>
        <div className='flex flex-col gap-3'>
          <SettingsRow
            label='Super admin mode'
            htmlFor='super-user-mode'
            description='Shows Mothership operations and the agent environment.'
          >
            <Switch
              id='super-user-mode'
              checked={settings?.superUserModeEnabled ?? false}
              disabled={updateSetting.isPending}
              onCheckedChange={handleSuperUserModeToggle}
            />
          </SettingsRow>
          {settings?.superUserModeEnabled && (
            <SettingsRow
              label='Agent environment'
              description='Default uses the configured Sim agent URL.'
            >
              <ChipDropdown
                align='start'
                matchTriggerWidth={false}
                value={settings?.mothershipEnvironment ?? 'default'}
                onChange={(value) =>
                  handleMothershipEnvironmentChange(value as MothershipEnvironment)
                }
                placeholder='Select environment'
                disabled={updateSetting.isPending}
                options={MOTHERSHIP_ENV_OPTIONS}
              />
            </SettingsRow>
          )}
        </div>
      </SettingsSection>

      <SettingsSection label='Import workflow'>
        <div className='flex flex-col gap-2'>
          <p className='text-caption text-[var(--text-muted)]'>
            Import a workflow and its copilot chats into a target workspace.
          </p>
          <div className='flex gap-2'>
            <ChipInput
              value={workflowId}
              onChange={(event) => {
                setWorkflowId(event.target.value)
                importWorkflow.reset()
              }}
              placeholder='Source workflow ID'
              disabled={importWorkflow.isPending || isImpersonating}
            />
            <ChipInput
              value={targetWorkspaceId}
              onChange={(event) => {
                setTargetWorkspaceId(event.target.value)
                importWorkflow.reset()
              }}
              placeholder='Target workspace ID'
              disabled={importWorkflow.isPending || isImpersonating}
            />
            <Button
              variant='primary'
              onClick={handleImport}
              disabled={
                importWorkflow.isPending ||
                isImpersonating ||
                !workflowId.trim() ||
                !targetWorkspaceId.trim()
              }
            >
              {importWorkflow.isPending ? 'Importing...' : 'Import'}
            </Button>
          </div>
          {importWorkflow.error && (
            <p className='text-caption text-[var(--text-error)]'>{importWorkflow.error.message}</p>
          )}
          {importWorkflow.isSuccess && (
            <p className='text-caption text-[var(--text-muted)]'>
              Workflow imported (new ID: {importWorkflow.data.newWorkflowId},{' '}
              {importWorkflow.data.copilotChatsImported ?? 0} copilot chats imported)
            </p>
          )}
        </div>
      </SettingsSection>

      {settings?.superUserModeEnabled && <Mothership />}

      <ChipConfirmModal
        open={pendingAction?.type === 'ban'}
        onOpenChange={(open) => {
          if (!open) closePendingAction()
        }}
        srTitle='Ban user'
        title='Ban user'
        defaultAction='none'
        text={[
          'Banning ',
          { text: pendingUser?.email ?? 'this user', bold: true },
          ' ',
          {
            text: 'signs them out everywhere and blocks them from signing back in.',
            error: true,
          },
          ' You can unban them later.',
        ]}
        confirm={{
          label: 'Ban',
          onClick: handleConfirmBan,
          pending: banUser.isPending,
          pendingLabel: 'Banning...',
        }}
      >
        <ChipModalField
          type='input'
          title='Reason'
          value={banReason}
          onChange={setBanReason}
          placeholder='Optional'
          disabled={banUser.isPending}
        />
        <ChipModalError>{banUser.error?.message}</ChipModalError>
      </ChipConfirmModal>

      <ChipConfirmModal
        open={pendingAction?.type === 'role'}
        onOpenChange={(open) => {
          if (!open) closePendingAction()
        }}
        srTitle={isDemotion ? 'Demote user' : 'Promote user'}
        title={isDemotion ? 'Demote user' : 'Promote user'}
        text={[
          isDemotion ? 'Demoting ' : 'Promoting ',
          { text: pendingUser?.email ?? 'this user', bold: true },
          ' ',
          isDemotion
            ? { text: 'revokes their platform admin access.', error: true }
            : 'grants full platform admin access, including impersonating any user.',
        ]}
        confirm={{
          label: isDemotion ? 'Demote' : 'Promote',
          onClick: handleConfirmRoleChange,
          variant: isDemotion ? 'destructive' : 'primary',
          pending: setUserRole.isPending,
          pendingLabel: isDemotion ? 'Demoting...' : 'Promoting...',
        }}
      >
        <ChipModalError>{setUserRole.error?.message}</ChipModalError>
      </ChipConfirmModal>

      <ChipConfirmModal
        open={pendingAction?.type === 'reset-two-factor'}
        onOpenChange={(open) => {
          if (!open) closePendingAction()
        }}
        srTitle='Reset two-factor'
        title='Reset two-factor'
        text={[
          'Resetting ',
          { text: pendingUser?.email ?? 'this user', bold: true },
          ' ',
          {
            text: 'removes their two-factor authentication and signs them out everywhere.',
            error: true,
          },
          ' If their organization requires it, they set it up again on their next sign-in.',
        ]}
        confirm={{
          label: 'Reset',
          onClick: handleConfirmResetTwoFactor,
          pending: resetTwoFactor.isPending,
          pendingLabel: 'Resetting...',
        }}
      >
        <ChipModalError>
          {resetTwoFactor.error
            ? getErrorMessage(resetTwoFactor.error, 'Could not reset two-factor')
            : null}
        </ChipModalError>
      </ChipConfirmModal>

      <AddUserModal
        open={isAddUserOpen}
        onOpenChange={setIsAddUserOpen}
        onCreated={(user, resetEmailError) => {
          // Search for the new user either way: when the reset email failed,
          // the recovery action named below lives on that user's row.
          void setAdminParams({ q: user.email })
          setProvisionWarning(
            resetEmailError
              ? `Created ${user.email}, but the password reset email failed to send (${resetEmailError}). Use Reset password in that row's actions menu to try again.`
              : null
          )
        }}
      />
    </SettingsPanel>
  )
}
