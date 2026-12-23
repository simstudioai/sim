'use client'

import { ChipDropdown, EmptyLine } from '@sim/emcn'
import { useParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { readableData } from '@/lib/api/client/errors'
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
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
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

  const inboxConfig = useInboxConfig(workspaceId)
  const { isLoading, error, isFetching, refetch } = inboxConfig
  const config = readableData(inboxConfig)
  const [{ status: statusFilter, search: searchTerm }, setInboxFilters] = useQueryStates(
    inboxTaskParsers,
    inboxTaskUrlKeys
  )
  /** The input reads the instant nuqs value; only the URL write is debounced. */
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setInboxFilters({ search: value }, options)
  )
  const workspacePermissions = useUserPermissionsContext()
  const canAdmin = canMutateWorkspaceSettingsSection(
    'inbox',
    workspaceRoleCapabilities(workspacePermissions)
  )
  /** While the connection pauses editing the admin controls stay, disabled. */
  const editPaused = Boolean(workspacePermissions.editPausedReason)

  if (isLoading) {
    return null
  }

  const loadError = error && (
    <QueryLoadError
      query={{ error, isFetching, refetch }}
      fallback="Couldn't load Sim Mailer settings"
    />
  )

  if (error && config === undefined) {
    return <SettingsPanel>{loadError}</SettingsPanel>
  }

  if (!config?.entitled) {
    if (config?.enabled && canAdmin) {
      return (
        <SettingsPanel>
          {loadError}
          <fieldset disabled={editPaused} className='contents'>
            <InboxEnableToggle />
          </fieldset>
        </SettingsPanel>
      )
    }
    if (config?.configured === false) {
      return (
        <SettingsPanel>
          {loadError}
          <EmptyLine>Sim Mailer isn't available on this deployment</EmptyLine>
        </SettingsPanel>
      )
    }
    return (
      <SettingsPanel>
        {loadError}
        <SettingsSection label='Plan'>
          <SettingsUpgradeNotice
            title='Sim Mailer requires an active Max plan'
            canUpgrade={canAdmin}
          />
        </SettingsSection>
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
              placeholder: 'Search tasks…',
              trailing: (
                <ChipDropdown
                  variant='ghost'
                  aria-label={`Task status: ${STATUS_OPTIONS.find((option) => option.value === statusFilter)?.label ?? 'All statuses'}`}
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
      {loadError}
      {canAdmin ? (
        <fieldset disabled={editPaused} className='contents'>
          <InboxEnableToggle />
        </fieldset>
      ) : (
        !config?.enabled && <EmptyLine>Sim Mailer is off in this workspace</EmptyLine>
      )}

      {config?.enabled && (
        <>
          {canAdmin && (
            <fieldset disabled={editPaused} className='contents'>
              <InboxSettingsTab />
            </fieldset>
          )}
          <InboxTaskList />
        </>
      )}
    </SettingsPanel>
  )
}
