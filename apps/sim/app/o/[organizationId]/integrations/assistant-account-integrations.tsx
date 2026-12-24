'use client'

import { ActivityRow, ChipDropdown } from '@sim/emcn'
import { toastError } from '@/lib/api/client/error-toast'
import type { SearchIntegrationStatus } from '@/lib/api/contracts/knowledge/search-integrations'
import type { OrganizationAccountsSettings } from '@/lib/api/contracts/organization-accounts'
import { assistantSearchSourceForProvider } from '@/lib/assistant-actions/providers'
import { assistantAccountOptions } from '@/lib/credential-groups/member-integrations'
import {
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'
import { organizationRoutes } from '@/lib/navigation/paths'
import { serializeIntegrationView } from '@/app/o/[organizationId]/integrations/search-params'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { BrandIcon } from '@/blocks/brand-icon'
import { useEnsureOrganizationAccounts } from '@/hooks/queries/organization-accounts'

interface AssistantAccountIntegrationsProps {
  organizationId: string
  search: string
  data: OrganizationAccountsSettings
  policies: SearchIntegrationStatus[] | undefined
  admin?: boolean
}

/**
 * Assistant apps (no Search connector) for the Search sources page: an admin adds one, and each row
 * opens the app on Connect, where the viewer connects, reconnects or disconnects their own account.
 */
export function AssistantAccountIntegrations({
  organizationId,
  search,
  data,
  policies,
  admin = false,
}: AssistantAccountIntegrationsProps) {
  const ensure = useEnsureOrganizationAccounts()
  const onError = (error: Error) => toastError("Couldn't connect account", error)
  const group = data.credentialGroup
  const { providers, visible } = assistantAccountOptions(data, search)
  const query = search.trim().toLowerCase()
  const available = providers.filter(
    (provider) =>
      getCredentialGroupProviderService(provider).name.toLowerCase().includes(query) &&
      data.availableProviders.includes(provider) &&
      !group?.options.some((option) => option.provider === provider)
  )
  if (!visible.length && (!admin || !available.length)) return null
  return (
    <SettingsList
      title='Assistant apps'
      actions={
        admin && available.length ? (
          <ChipDropdown
            aria-label='Add Assistant app'
            placeholder='Add app'
            value=''
            disabled={ensure.isPending}
            options={available.map((provider) => ({
              value: provider,
              label: getCredentialGroupProviderService(provider).name,
            }))}
            onChange={(value) => {
              const provider = available.find((candidate) => candidate === value)
              if (provider && provider !== 'slack')
                ensure.mutate(
                  {
                    organizationId,
                    option: {
                      provider,
                      label: getCredentialGroupProviderService(provider).name,
                      required: false,
                    },
                  },
                  { onError }
                )
            }}
            matchTriggerWidth={false}
          />
        ) : undefined
      }
    >
      {visible.map((option) => {
        const service = getCredentialGroupProviderService(option.provider)
        const accounts = (data.viewerAccounts ?? []).filter(
          (account) => account.optionId === option.id
        )
        const source = assistantSearchSourceForProvider(
          getCredentialGroupProviderId(option.provider)
        )
        const policy = policies?.find((entry) => entry.connectorType === source)
        const ready =
          group?.status === 'active' &&
          option.status === 'active' &&
          option.configurationStatus === 'ready' &&
          providers.includes(option.provider) &&
          data.availableProviders.includes(option.provider) &&
          (!source || (policy?.approved === true && policy.available !== false))
        return (
          <ActivityRow
            key={option.id}
            leading={<BrandIcon icon={service.icon} />}
            title={service.name}
            detail={
              accounts.length
                ? accounts.map((account) => account.displayName).join(', ')
                : source && !policies
                  ? undefined
                  : ready
                    ? 'No account connected'
                    : 'Connections unavailable'
            }
            href={serializeIntegrationView(organizationRoutes(organizationId).integrations, {
              integration: `app:${option.provider}`,
            })}
          />
        )
      })}
    </SettingsList>
  )
}
