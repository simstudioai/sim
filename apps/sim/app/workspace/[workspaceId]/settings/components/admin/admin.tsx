'use client'

import { useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  ChipInput,
  ChipModalField,
  Plus,
  Switch,
  toast,
} from '@sim/emcn'
import { ArrowDown, ArrowUp, Ban, Circle, Key, LogIn, ShieldCheck, Upload } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useSettingsUnsavedGuard } from '@/components/settings/use-settings-unsaved-guard'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { MothershipEnvironment } from '@/lib/api/contracts'
import { useSession } from '@/lib/auth/client'
import { countLabel } from '@/lib/core/utils/count-label'
import { APP_ENTRY_PATH } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { AddUserModal } from '@/app/workspace/[workspaceId]/settings/components/admin/add-user-modal'
import {
  adminParsers,
  adminUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/admin/search-params'
import { useRecentImpersonations } from '@/app/workspace/[workspaceId]/settings/components/admin/use-recent-impersonations'
import { MemberRow } from '@/app/workspace/[workspaceId]/settings/components/member-row'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
  const [isAddUserOpen, setIsAddUserOpen] = useState(false)

  const usersQuery = useAdminUsers(PAGE_SIZE, searchQuery)
  const usersBlocked = isBlockingQueryError(usersQuery)
  const searchedUsers = usersBlocked
    ? undefined
    : usersQuery.data?.pages.flatMap((page) => page.users)

  const handleSuperUserModeToggle = async (checked: boolean) => {
    if (checked !== settings?.superUserModeEnabled && !updateSetting.isPending) {
      if (!checked) discardImport()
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
    if (session?.user?.role !== 'admin') {
      setImpersonatingUserId(null)
      toast.error("Couldn't impersonate user", { description: 'Only admins can impersonate users' })
      return
    }

    importGuard.guardBack(() => {
      setImpersonatingUserId(userId)
      impersonateUser.reset()
      impersonateUser.mutate(
        { userId },
        {
          onError: (error) => {
            setImpersonatingUserId(null)
            toast.error("Couldn't impersonate user", {
              description: getUserFacingErrorMessage(error, ''),
            })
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
        onError: (error) =>
          toast.error("Couldn't import workflow", {
            description: getUserFacingErrorMessage(error, ''),
          }),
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

  const handleConfirmBan = async () => {
    if (pendingAction?.type !== 'ban') return
    const trimmedReason = banReason.trim()
    await banUser.mutateAsync({
      userId: pendingAction.userId,
      ...(trimmedReason ? { banReason: trimmedReason } : {}),
    })
  }

  const handleConfirmRoleChange = async () => {
    if (pendingAction?.type !== 'role') return
    await setUserRole.mutateAsync({ userId: pendingAction.userId, role: pendingAction.nextRole })
  }

  const handleConfirmResetTwoFactor = async () => {
    if (pendingAction?.type !== 'reset-two-factor') return
    const email = pendingUser?.email ?? 'this user'
    await resetTwoFactor.mutateAsync({ userId: pendingAction.userId, email })
    toast.success(`Two-factor reset for ${email}`, { description: 'They were signed out' })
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
        label: impersonatingUserId === u.id ? 'Switching…' : 'Impersonate',
        icon: LogIn,
        onSelect: () => handleImpersonate(u.id, u.email),
        disabled: importWorkflow.isPending || isImpersonating || disabled,
      },
      {
        label: 'Reset password',
        icon: Key,
        onSelect: () => {
          sendPasswordReset.mutate(
            { userId: u.id, email: u.email },
            {
              onSuccess: () => toast.success(`Password reset email sent to ${u.email}`),
              onError: (error) =>
                toast.error("Couldn't send password reset email", {
                  description: getUserFacingErrorMessage(error, ''),
                }),
            }
          )
        },
        disabled,
      },
      {
        label: 'Reset two-factor',
        icon: ShieldCheck,
        onSelect: () => {
          setPendingAction({ type: 'reset-two-factor', userId: u.id })
        },
        disabled,
      },
      {
        label: u.role === 'admin' ? 'Demote' : 'Promote',
        icon: u.role === 'admin' ? ArrowDown : ArrowUp,
        onSelect: () => {
          setPendingAction({
            type: 'role',
            userId: u.id,
            nextRole: u.role === 'admin' ? 'user' : 'admin',
          })
        },
        disabled,
      },
      u.banned
        ? {
            label: 'Unban',
            icon: Circle,
            onSelect: () =>
              unbanUser.mutate(
                { userId: u.id },
                {
                  onError: (error) =>
                    toast.error("Couldn't unban user", {
                      description: getUserFacingErrorMessage(error, ''),
                    }),
                }
              ),
            disabled,
          }
        : {
            label: 'Ban',
            icon: Ban,
            onSelect: () => {
              setBanReason('')
              setPendingAction({ type: 'ban', userId: u.id })
            },
            destructive: true,
            disabled,
          },
    ]
  }

  const renderUserRow = (u: AdminUser) => (
    <MemberRow
      key={u.id}
      name={u.name}
      email={u.email}
      status={[u.role === 'admin' ? 'Admin' : 'User', u.banned ? 'Banned' : null]
        .filter(Boolean)
        .join(' · ')}
      actions={u.id === session?.user?.id ? [] : userActions(u)}
    />
  )

  const isSearching = searchQuery.length > 0
  const listedUsers = isSearching ? (searchedUsers ?? []) : (recentUsers ?? [])

  const usersError = (
    <SettingsQueryErrorState
      error={usersQuery.error}
      fallback="Couldn't load users"
      isRetrying={usersQuery.isFetching}
      onRetry={() => void usersQuery.refetch()}
    />
  )

  return (
    <SettingsPanel
      search={{
        value: searchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search users by email or ID…',
      }}
    >
      <SettingsList
        title={isSearching ? 'Users' : 'Recently impersonated'}
        empty={
          isSearching
            ? usersQuery.isPending
              ? undefined
              : 'No matching users'
            : 'No recent impersonations'
        }
        actions={
          <Chip leftIcon={Plus} onClick={() => setIsAddUserOpen(true)}>
            Add user
          </Chip>
        }
        status={isSearching && usersBlocked ? usersError : undefined}
      >
        {listedUsers.map(renderUserRow)}
      </SettingsList>
      {isSearching &&
        !usersBlocked &&
        usersQuery.isError &&
        !usersQuery.isFetchNextPageError &&
        usersError}
      {isSearching && (
        <SettingsListPagination
          hasNextPage={!usersBlocked && usersQuery.hasNextPage}
          isFetchingNextPage={usersQuery.isFetchingNextPage}
          isFetchNextPageError={usersQuery.isFetchNextPageError}
          error={usersQuery.error}
          fetchNextPage={usersQuery.fetchNextPage}
          fallback="Couldn't load more users"
        />
      )}

      <SettingsSection label='Instance'>
        <SettingsRow
          label='Super admin mode'
          htmlFor='super-user-mode'
          description='Turns on Plan mode, memory spaces, the agent environment and workflow import'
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
            description='Pick the agent backend; Default uses the configured URL'
          >
            <div className='w-45'>
              <ChipDropdown
                aria-label='Agent environment'
                align='start'
                fullWidth
                value={settings?.mothershipEnvironment ?? 'default'}
                onChange={handleMothershipEnvironmentChange}
                placeholder='Select environment'
                disabled={updateSetting.isPending}
                options={MOTHERSHIP_ENV_OPTIONS}
              />
            </div>
          </SettingsRow>
        )}
      </SettingsSection>

      {/* The import API needs Super admin mode on, so the form shows only then. */}
      {settings?.superUserModeEnabled && (
        <SettingsSection
          label='Import workflow'
          action={
            <Chip
              leftIcon={Upload}
              onClick={handleImport}
              disabled={
                importWorkflow.isPending ||
                isImpersonating ||
                !workflowId.trim() ||
                !targetWorkspaceId.trim()
              }
            >
              {importWorkflow.isPending ? 'Importing…' : 'Import'}
            </Chip>
          }
        >
          <SettingsRow
            label='Source workflow'
            htmlFor='import-source-workflow'
            description='Copy this workflow and its chats'
          >
            <ChipInput
              id='import-source-workflow'
              className='w-60'
              value={workflowId}
              onChange={(event) => {
                setWorkflowId(event.target.value)
                importWorkflow.reset()
              }}
              placeholder='Source workflow ID'
              disabled={importWorkflow.isPending || isImpersonating}
            />
          </SettingsRow>
          <SettingsRow label='Target workspace' htmlFor='import-target-workspace'>
            <ChipInput
              id='import-target-workspace'
              className='w-60'
              value={targetWorkspaceId}
              onChange={(event) => {
                setTargetWorkspaceId(event.target.value)
                importWorkflow.reset()
              }}
              placeholder='Target workspace ID'
              disabled={importWorkflow.isPending || isImpersonating}
            />
          </SettingsRow>
          {importWorkflow.isSuccess && (
            <p className='text-caption text-[var(--text-muted)]'>
              Workflow imported (new ID: {importWorkflow.data.newWorkflowId},{' '}
              {countLabel(importWorkflow.data.copilotChatsImported ?? 0, 'chat')} imported)
            </p>
          )}
        </SettingsSection>
      )}

      <ChipConfirmModal
        open={pendingAction?.type === 'ban'}
        onOpenChange={(open) => {
          if (!open) closePendingAction()
        }}
        title='Ban user'
        defaultAction='none'
        text={[
          'Banning ',
          { text: pendingUser?.email ?? 'this user', bold: true },
          ' ',
          {
            text: 'signs them out everywhere and blocks them from signing back in.',
          },
          ' You can unban them later',
        ]}
        confirm={{
          label: 'Ban',
          onClick: handleConfirmBan,
          pendingLabel: 'Banning…',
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
      </ChipConfirmModal>

      <ChipConfirmModal
        open={pendingAction?.type === 'role'}
        onOpenChange={(open) => {
          if (!open) closePendingAction()
        }}
        title={isDemotion ? 'Demote user' : 'Promote user'}
        text={[
          isDemotion ? 'Demoting ' : 'Promoting ',
          { text: pendingUser?.email ?? 'this user', bold: true },
          ' ',
          isDemotion
            ? 'revokes their platform admin access'
            : 'grants full platform admin access, including impersonating any user',
        ]}
        confirm={{
          label: isDemotion ? 'Demote' : 'Promote',
          onClick: handleConfirmRoleChange,
          variant: isDemotion ? 'destructive' : 'primary',
          pendingLabel: isDemotion ? 'Demoting…' : 'Promoting…',
        }}
      />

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
          },
          ' If their organization requires it, they set it up again on their next sign-in',
        ]}
        confirm={{
          label: 'Reset',
          onClick: handleConfirmResetTwoFactor,
          pendingLabel: 'Resetting…',
        }}
      />

      <AddUserModal
        open={isAddUserOpen}
        onOpenChange={setIsAddUserOpen}
        onCreated={(user, resetEmailError) => {
          // Search for the new user either way: when the reset email failed,
          // the recovery action named below lives on that user's row.
          void setAdminParams({ q: user.email })
          if (resetEmailError) {
            toast.error(`Couldn't send ${user.email} a password reset email`, {
              description:
                "The account was created. Use Reset password in its row's menu to send it again.",
            })
          }
        }}
      />
    </SettingsPanel>
  )
}
