'use client'

import { ChipTabs, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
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
  const data = isBlockingQueryError(accounts) ? undefined : accounts.data
  const error = accounts.error ?? ensure.error
  const errorState = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load credential groups"
      isRetrying={accounts.isFetching || ensure.isPending}
      onRetry={() => {
        ensure.reset()
        void accounts.refetch()
      }}
    />
  )
  if (!data || ensure.error) return <SettingsPanel>{errorState}</SettingsPanel>
  if (!data.canManage)
    return (
      <SettingsPanel>
        {errorState}
        <EmptyLine>An organization admin manages credential groups</EmptyLine>
      </SettingsPanel>
    )
  const group = data.credentialGroup
  if (!group)
    return (
      <SettingsPanel
        actions={[
          {
            label: 'Set up',
            icon: Plus,
            disabled: ensure.isPending,
            onSelect: () => ensure.mutate({ organizationId }),
          },
        ]}
      >
        {errorState}
        <EmptyLine>No credential group yet</EmptyLine>
      </SettingsPanel>
    )
  return (
    <div className='flex flex-col gap-6'>
      {errorState}
      <ChipTabs
        aria-label='Credential groups views'
        value={tab}
        onChange={(value) => void setView({ tab: value })}
        options={[
          { value: 'providers', label: 'Integrations' },
          { value: 'people', label: 'People' },
          { value: 'workspace-access', label: 'Access' },
        ]}
      />
      {tab === 'providers' && (
        <OrganizationAccountProviders
          organizationId={organizationId}
          group={group}
          availableProviders={data.availableProviders}
          availableMcpConnectors={data.availableMcpConnectors}
          needsReconnectCounts={data.needsReconnectCounts}
        />
      )}
      {tab === 'people' && <OrganizationAccountPeople organizationId={organizationId} />}
      {tab === 'workspace-access' && (
        <OrganizationAccountWorkspaceAccess organizationId={organizationId} />
      )}
    </div>
  )
}
