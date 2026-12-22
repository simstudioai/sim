'use client'

import { ChipSwitch } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { OrganizationAccountPeople } from '@/ee/credential-groups/components/organization-account-people'
import { OrganizationAccountProviders } from '@/ee/credential-groups/components/organization-account-providers'
import { OrganizationAccountWorkspaceAccess } from '@/ee/credential-groups/components/organization-account-workspace-access'
import { credentialGroupsParsers } from '@/ee/credential-groups/search-params'
import {
  useEnsureOrganizationAccounts,
  useOrganizationAccounts,
} from '@/hooks/queries/organization-accounts'

interface OrganizationConnectedAccountsProps {
  organizationId: string
}

export function OrganizationConnectedAccounts({
  organizationId,
}: OrganizationConnectedAccountsProps) {
  const accounts = useOrganizationAccounts(organizationId)
  const ensure = useEnsureOrganizationAccounts()
  const [{ tab }, setView] = useQueryStates(credentialGroupsParsers)
  const error = accounts.error ?? ensure.error
  if (error)
    return (
      <SettingsQueryErrorState
        error={error}
        fallback='Failed to load credential groups'
        isRetrying={accounts.isFetching || ensure.isPending}
        onRetry={() => {
          ensure.reset()
          void accounts.refetch()
        }}
      />
    )
  if (!accounts.data) return null
  if (!accounts.data.canManage)
    return <SettingsEmptyState>An organization admin manages credential groups.</SettingsEmptyState>
  const group = accounts.data.credentialGroup
  if (!group)
    return (
      <SettingsPanel
        actions={[
          {
            text: 'Set up credential groups',
            disabled: ensure.isPending,
            onSelect: () => ensure.mutate({ organizationId }),
          },
        ]}
      >
        <SettingsEmptyState>
          Share connected accounts across your organization. Workspaces have no access until you
          allow them.
        </SettingsEmptyState>
      </SettingsPanel>
    )
  return (
    <div className='flex flex-col gap-8'>
      <div>
        <ChipSwitch
          aria-label='Credential groups views'
          value={tab}
          onChange={(value) => void setView({ tab: value })}
          options={[
            { value: 'providers', label: 'Integrations' },
            { value: 'people', label: 'People' },
            { value: 'workspace-access', label: 'Access' },
          ]}
        />
      </div>
      {tab === 'providers' && (
        <OrganizationAccountProviders
          organizationId={organizationId}
          group={group}
          availableProviders={accounts.data.availableProviders}
          availableMcpConnectors={accounts.data.availableMcpConnectors}
          needsReconnectCounts={accounts.data.needsReconnectCounts}
        />
      )}
      {tab === 'people' && <OrganizationAccountPeople organizationId={organizationId} />}
      {tab === 'workspace-access' && (
        <OrganizationAccountWorkspaceAccess organizationId={organizationId} />
      )}
    </div>
  )
}
