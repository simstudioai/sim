'use client'

import { ChipDropdown } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  InboxEnableToggle,
  InboxSettingsTab,
  InboxTaskList,
} from '@/app/workspace/[workspaceId]/settings/components/inbox/components'
import {
  type InboxStatusFilter,
  inboxTaskParsers,
  inboxTaskUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/inbox/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsUpgradeNotice } from '@/app/workspace/[workspaceId]/settings/components/settings-upgrade-notice'
import { useInboxConfig } from '@/hooks/queries/inbox'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

const STATUS_OPTIONS: { value: InboxStatusFilter; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'processing', label: 'Processing' },
  { value: 'received', label: 'Received' },
  { value: 'failed', label: 'Failed' },
  { value: 'rejected', label: 'Rejected' },
]

export function Inbox() {
  const params = useParams()
  const workspaceId = params.workspaceId as string

  const { data: config, isLoading, error, isFetching, refetch } = useInboxConfig(workspaceId)
  const [{ status: statusFilter, search: searchTerm }, setInboxFilters] = useQueryStates(
    inboxTaskParsers,
    inboxTaskUrlKeys
  )
  /** The input reads the instant nuqs value; only the URL write is debounced. */
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setInboxFilters({ search: value }, options)
  )
  const workspacePermissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection('inbox', workspacePermissions)

  if (isLoading) {
    return null
  }

  if (error && config === undefined) {
    return (
      <SettingsPanel>
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load Sim Mailer settings'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      </SettingsPanel>
    )
  }

  if (!config?.entitled) {
    if (config?.enabled && canAdmin) {
      return (
        <SettingsPanel>
          <InboxEnableToggle />
        </SettingsPanel>
      )
    }
    if (config?.configured === false) {
      return (
        <SettingsPanel>
          <SettingsEmptyState>Sim Mailer isn’t available on this deployment.</SettingsEmptyState>
        </SettingsPanel>
      )
    }
    return (
      <SettingsPanel>
        <SettingsUpgradeNotice
          title='Sim Mailer requires an active Max plan'
          description='Send Sim tasks by email.'
          canUpgrade={canAdmin}
        />
      </SettingsPanel>
    )
  }

  return (
    <SettingsPanel
      search={
        config?.enabled
          ? {
              value: searchTerm,
              onChange: setSearchTerm,
              placeholder: 'Search tasks...',
              trailing: (
                <ChipDropdown
                  align='start'
                  matchTriggerWidth={false}
                  value={statusFilter}
                  onChange={(value) => {
                    const option = STATUS_OPTIONS.find((candidate) => candidate.value === value)
                    if (option) setInboxFilters({ status: option.value })
                  }}
                  options={STATUS_OPTIONS}
                />
              ),
            }
          : undefined
      }
    >
      {canAdmin && <InboxEnableToggle />}

      {config?.enabled && (
        <>
          {canAdmin && <InboxSettingsTab />}
          <InboxTaskList />
        </>
      )}
    </SettingsPanel>
  )
}
