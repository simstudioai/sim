'use client'

import { useState } from 'react'
import { ChipConfirmModal, ChipModalTabs, toast } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import {
  ssoSettingsParsers,
  ssoSettingsUrlKeys,
} from '@/app/o/[organizationId]/settings/components/sso/search-params'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { ScimSection } from '@/ee/scim/components/scim-section'
import { RequireSsoSection } from '@/ee/sso/components/require-sso-section'
import { SsoProviderList } from '@/ee/sso/components/sso-provider-list'
import { SsoProviderSettings } from '@/ee/sso/components/sso-provider-settings'
import { VerifiedDomainsSection } from '@/ee/sso/components/verified-domains-section'
import { useDeleteSSOProvider, useSetPrimarySSOProvider, useSSOProviders } from '@/ee/sso/hooks/sso'
import { useOrganizationPlanSeats } from '@/hooks/queries/organization-plan-seats'

const SETTINGS_TABS = [
  { value: 'sign-in', label: 'Sign-in' },
  { value: 'domains', label: 'Domains' },
  { value: 'provisioning', label: 'Provisioning' },
] as const

const DOCS_LINKS = {
  'sign-in': 'https://docs.sim.ai/platform/enterprise/sso',
  domains: 'https://docs.sim.ai/platform/enterprise/verified-domains',
  provisioning: 'https://docs.sim.ai/platform/enterprise/scim',
} as const

interface SSOProps {
  organizationId: string
}

export function SSO({ organizationId }: SSOProps) {
  return <OrganizationSsoSettings key={organizationId} organizationId={organizationId} />
}

function OrganizationSsoSettings({ organizationId }: SSOProps) {
  const [{ tab: requestedTab, provider: requestedProvider, createProvider }, setParams] =
    useQueryStates(ssoSettingsParsers, ssoSettingsUrlKeys)
  const { billingEnabled, features } = useDeploymentShape()
  const billing = useOrganizationPlanSeats(organizationId, { enabled: billingEnabled })
  const providers = useSSOProviders({ organizationId })
  const provisioningAvailable = features.scim
  const tab = requestedTab === 'provisioning' && !provisioningAvailable ? 'sign-in' : requestedTab
  const providerList = providers.data?.providers ?? []
  const selectedProvider =
    requestedProvider && !createProvider
      ? providerList.find((entry) => entry.providerId === requestedProvider)
      : undefined
  const signInView: 'create' | 'detail' | 'list' =
    providerList.length === 0 || createProvider ? 'create' : selectedProvider ? 'detail' : 'list'
  /** Opening pushed a history entry; closing must not push another. */
  const showList = () =>
    void setParams({ provider: null, createProvider: null }, { history: 'replace' })
  const deleteProvider = useDeleteSSOProvider()
  const setPrimaryProvider = useSetPrimarySSOProvider()
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [pendingPrimaryId, setPendingPrimaryId] = useState<string | null>(null)
  const pendingDelete = providerList.find((entry) => entry.providerId === pendingDeleteId)
  const pendingPrimary = providerList.find((entry) => entry.providerId === pendingPrimaryId)
  /**
   * Who signs in the domain once the provider is deleted: the first other
   * verified provider by id when deleting the primary, otherwise the domain's
   * current primary. The list arrives ordered by provider id, so this is the
   * provider the server uses.
   */
  const deleteSignInProvider = pendingDelete
    ? pendingDelete.isPrimary
      ? providerList.find(
          (entry) =>
            entry.domainKey === pendingDelete.domainKey &&
            entry.providerId !== pendingDelete.providerId &&
            entry.domainVerified
        )
      : providerList.find((entry) => entry.domainKey === pendingDelete.domainKey && entry.isPrimary)
    : undefined
  const deleteDomain = pendingDelete?.domain ?? 'its domain'
  const canMakeSelectedPrimary =
    selectedProvider !== undefined &&
    selectedProvider.domainVerified === true &&
    !selectedProvider.isPrimary &&
    providerList.some((entry) => entry.domainKey === selectedProvider.domainKey && entry.isPrimary)

  const handleConfirmPrimary = async () => {
    if (!pendingPrimary?.providerId) return
    try {
      await setPrimaryProvider.mutateAsync(pendingPrimary.providerId)
      toast.success(`${pendingPrimary.providerId} is now the primary provider`)
      setPendingPrimaryId(null)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to change the primary provider'))
    }
  }

  const handleConfirmDelete = async () => {
    if (!pendingDelete?.providerId) return
    try {
      await deleteProvider.mutateAsync(pendingDelete.providerId)
      toast.success('Identity provider deleted')
      setPendingDeleteId(null)
      if (selectedProvider?.providerId === pendingDelete.providerId) showList()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to delete identity provider'))
    }
  }

  if (billingEnabled && billing.isLoading) {
    return <SettingsEmptyState variant='inline'>Loading sign-in settings...</SettingsEmptyState>
  }

  if (billingEnabled && billing.data === undefined && billing.error) {
    return (
      <SettingsQueryErrorState
        error={billing.error}
        fallback='Failed to load organization access'
        isRetrying={billing.isFetching}
        onRetry={() => void billing.refetch()}
      />
    )
  }

  if (billingEnabled && !billing.data?.data.hasEnterprisePlan) {
    return <SettingsEmptyState>Single sign-on requires an Enterprise plan.</SettingsEmptyState>
  }

  return (
    <div className='flex flex-col gap-8'>
      {billing.error != null && (
        <SettingsQueryErrorState
          error={billing.error}
          fallback='Failed to refresh organization access'
          isRetrying={billing.isFetching}
          onRetry={() => void billing.refetch()}
          variant='inline'
        />
      )}
      <ChipModalTabs
        tabs={SETTINGS_TABS.filter(
          (entry) => entry.value !== 'provisioning' || provisioningAvailable
        )}
        value={tab}
        onChange={(value) => {
          const next = SETTINGS_TABS.find((entry) => entry.value === value)
          if (next) void setParams({ tab: next.value })
        }}
        aria-label='Single sign-on settings'
      />

      <div hidden={tab !== 'sign-in'}>
        {providers.isLoading ? (
          <SettingsEmptyState variant='inline'>Loading identity providers...</SettingsEmptyState>
        ) : providers.data === undefined && providers.error ? (
          <SettingsQueryErrorState
            error={providers.error}
            fallback='Failed to load Single Sign-On settings'
            isRetrying={providers.isFetching}
            onRetry={() => void providers.refetch()}
          />
        ) : signInView === 'list' ? (
          <div className='flex flex-col gap-8'>
            <SsoProviderList
              providers={providerList}
              active={tab === 'sign-in'}
              docsLink={DOCS_LINKS['sign-in']}
              onAdd={() => void setParams({ provider: null, createProvider: true })}
              onOpen={(providerId) =>
                void setParams({ provider: providerId, createProvider: null })
              }
            />
            <RequireSsoSection organizationId={organizationId} />
          </div>
        ) : (
          <SsoProviderSettings
            key={selectedProvider ? `provider:${selectedProvider.providerId}` : 'create'}
            organizationId={organizationId}
            existingProvider={selectedProvider}
            active={tab === 'sign-in'}
            onOpenDomains={() => void setParams({ tab: 'domains' })}
            onSaved={(providerId) =>
              void setParams({ provider: providerId, createProvider: null }, { history: 'replace' })
            }
            onBack={providerList.length > 0 ? showList : undefined}
            onDelete={
              selectedProvider
                ? () => setPendingDeleteId(selectedProvider.providerId ?? null)
                : undefined
            }
            onMakePrimary={
              canMakeSelectedPrimary
                ? () => setPendingPrimaryId(selectedProvider.providerId ?? null)
                : undefined
            }
          />
        )}

        <ChipConfirmModal
          open={tab === 'sign-in' && pendingPrimary !== undefined}
          onOpenChange={(open) => !open && setPendingPrimaryId(null)}
          title='Make primary provider'
          text={[
            'Make ',
            { text: pendingPrimary?.providerId ?? 'this provider', bold: true },
            ` the primary provider for ${pendingPrimary?.domain ?? 'its domain'}? Everyone there signs in through it from their next sign-in. People already signed in stay signed in, and the current primary stays configured so you can switch back.`,
          ]}
          confirm={{
            label: 'Make primary',
            variant: 'primary',
            onClick: () => void handleConfirmPrimary(),
            pending: setPrimaryProvider.isPending,
            pendingLabel: 'Switching...',
          }}
        />

        <ChipConfirmModal
          open={tab === 'sign-in' && pendingDelete !== undefined}
          onOpenChange={(open) => !open && setPendingDeleteId(null)}
          title='Delete identity provider'
          text={[
            'Delete ',
            { text: pendingDelete?.providerId ?? 'this provider', bold: true },
            '? ',
            deleteSignInProvider
              ? `People at ${deleteDomain} ${pendingDelete?.isPrimary ? 'will sign in through' : 'keep signing in through'} ${deleteSignInProvider.providerId}.`
              : {
                  text: `People at ${deleteDomain} can no longer sign in through it.`,
                  error: true,
                },
            ' Their accounts and memberships stay.',
          ]}
          confirm={{
            label: 'Delete',
            onClick: () => void handleConfirmDelete(),
            pending: deleteProvider.isPending,
            pendingLabel: 'Deleting...',
          }}
        />
      </div>

      <div hidden={tab !== 'domains'}>
        {tab === 'domains' && <SettingsPanel docsLink={DOCS_LINKS.domains} />}
        <VerifiedDomainsSection organizationId={organizationId} active={tab === 'domains'} />
      </div>

      {provisioningAvailable && (
        <div hidden={tab !== 'provisioning'}>
          {tab === 'provisioning' && <SettingsPanel docsLink={DOCS_LINKS.provisioning} />}
          <ScimSection
            active={tab === 'provisioning'}
            organizationId={organizationId}
            onOpenDomains={() => void setParams({ tab: 'domains' })}
          />
        </div>
      )}
    </div>
  )
}
