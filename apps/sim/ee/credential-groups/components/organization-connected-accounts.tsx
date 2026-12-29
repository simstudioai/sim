'use client'

import { ChipTabs, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import { ResourceLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { getUserFacingErrorMessage, readableData } from '@/lib/api/client/errors'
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
  const data = readableData(accounts)
  const error = accounts.error ?? ensure.error
  const errorState = error && (
    <ResourceLoadError
      message={getUserFacingErrorMessage(error, "Couldn't load credential groups")}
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
            variant: 'primary',
            disabled: ensure.isPending,
            disabledReason: 'Setting up',
            onSelect: () => ensure.mutate({ organizationId }),
          },
        ]}
      >
        {errorState}
        <SettingsList empty='No credential groups yet' />
      </SettingsPanel>
    )
  const tabs = (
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
  )
  return (
    <>
      {errorState}
      {tab === 'providers' && (
        <OrganizationAccountProviders
          organizationId={organizationId}
          group={group}
          availableProviders={data.availableProviders}
          availableMcpConnectors={data.availableMcpConnectors}
          needsReconnectCounts={data.needsReconnectCounts}
          tabs={tabs}
        />
      )}
      {tab === 'people' && (
        <OrganizationAccountPeople organizationId={organizationId} tabs={tabs} />
      )}
      {tab === 'workspace-access' && (
        <OrganizationAccountWorkspaceAccess organizationId={organizationId} tabs={tabs} />
      )}
    </>
  )
}
