'use client'

import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { useQueryState } from 'nuqs'
import { ControlBar } from '@/app/(product)/_components/control-bar/control-bar'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { Muted, SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import type { WorkspaceSettingsSectionProps } from '@/app/(product)/_components/workspace/settings/section-registry'
import {
  type ByokKeyActions,
  type ByokManagerCapabilities,
  type ByokManagerKey,
  ByokProviderKeys,
  ByokProviderList,
} from '@/app/(product)/_components/workspace/settings/sections/byok/byok-key-manager'
import {
  MODELS_SECTION,
  PROVIDER_SECTIONS,
  PROVIDERS,
} from '@/app/(product)/_components/workspace/settings/sections/byok/providers'
import {
  type BYOKProviderId,
  byokScopeParam,
  byokScopeUrlKeys,
  getAccessCatalogHref,
  isPiSupportedProvider,
  useBYOKKeys,
  useCanRequestMore,
  useDeleteBYOKKey,
  useDeleteOrganizationBYOKKey,
  useDeploymentShape,
  useInheritedBYOKStatus,
  useOrganizationBYOKKeys,
  useSettingsSearch,
  useUpsertBYOKKey,
  useUpsertOrganizationBYOKKey,
} from '@/app/(product)/_lib/data/byok'
import { useSettingsSubview } from '@/app/(product)/_lib/data/settings-subview'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspaceSettingsSection } from '@/app/(product)/_lib/data/workspace-settings'

const MODEL_PROVIDER_IDS = new Set<BYOKProviderId>(
  PROVIDER_SECTIONS.find((section) => section.label === MODELS_SECTION)?.ids ?? []
)

const SCOPE_OPTIONS = [
  { value: 'workspace', label: 'Workspace' },
  { value: 'organization', label: 'Organization' },
] as const

/**
 * The workspace's own provider keys and, for a hosted organization's administrators, the
 * organization's keys every workspace inherits unless it adds its own.
 */
export default function ByokSection({ workspaceId }: WorkspaceSettingsSectionProps) {
  const { hostContext, canMutate } = useWorkspaceSettingsSection(workspaceId, 'byok')
  const { hosted } = useDeploymentShape()
  const permissions = useWorkspaceCapabilities(workspaceId)
  const hostOrganizationId = hostContext?.hostOrganizationId ?? null
  const canSelectOrganization = Boolean(
    hosted && hostOrganizationId && hostContext?.viewer.isHostOrganizationAdmin
  )
  const [requestedScope, setRequestedScope] = useQueryState(byokScopeParam.key, {
    ...byokScopeParam.parser,
    ...byokScopeUrlKeys,
  })
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({ idParam: 'provider' })
  const isOrganizationScope = requestedScope === 'organization' && canSelectOrganization
  const organizationQueryId = isOrganizationScope ? (hostOrganizationId ?? undefined) : undefined
  const inheritedStatusWorkspaceId =
    !isOrganizationScope && hosted && hostOrganizationId ? workspaceId : undefined

  const workspaceKeys = useBYOKKeys(workspaceId)
  const organizationKeys = useOrganizationBYOKKeys(organizationQueryId, {
    enabled: isOrganizationScope,
  })
  const inheritedStatus = useInheritedBYOKStatus(inheritedStatusWorkspaceId)
  // Organization keys serve every workspace, so no one workspace's group narrows them.
  const requestScope = { kind: 'workspace', workspaceId } as const
  const canRequestProvider = useCanRequestMore(requestScope, 'provider', !isOrganizationScope)
  const upsertWorkspaceKey = useUpsertBYOKKey()
  const deleteWorkspaceKey = useDeleteBYOKKey()
  const upsertOrganizationKey = useUpsertOrganizationBYOKKey()
  const deleteOrganizationKey = useDeleteOrganizationBYOKKey()

  const activeQuery = isOrganizationScope ? organizationKeys : workspaceKeys
  // A withheld provider never shows, so the workspace's list waits for its group's policy.
  const policyPending = !isOrganizationScope && permissions.policy.isPending
  const isMutating =
    upsertWorkspaceKey.isPending ||
    deleteWorkspaceKey.isPending ||
    upsertOrganizationKey.isPending ||
    deleteOrganizationKey.isPending
  const entitled = organizationKeys.data?.entitled === true

  const capabilities: ByokManagerCapabilities = isOrganizationScope
    ? { add: entitled, update: entitled, delete: true }
    : { add: canMutate, update: canMutate, delete: canMutate }

  const keysByProvider = new Map<string, ByokManagerKey[]>()
  for (const key of activeQuery.data?.keys ?? []) {
    const providerKeys = keysByProvider.get(key.providerId) ?? []
    providerKeys.push({
      id: key.id,
      name: key.name,
      maskedKey: key.maskedKey,
      baseUrl: key.baseUrl,
    })
    keysByProvider.set(key.providerId, providerKeys)
  }

  const inheritedProviderIds = new Set<BYOKProviderId>(
    isOrganizationScope || inheritedStatus.isError
      ? []
      : (inheritedStatus.data?.inheritedProviderIds ?? [])
  )

  const description = isOrganizationScope
    ? organizationKeys.data?.entitled === false
      ? 'Organization keys apply to every workspace without its own key. Adding or updating one needs an active organization plan'
      : 'Organization keys apply to every workspace without its own key'
    : undefined

  const keyActions: ByokKeyActions = {
    keysByProvider,
    capabilities,
    keyUsageDescription: isOrganizationScope
      ? (providerId) =>
          isPiSupportedProvider(providerId)
            ? 'Every workspace in this organization uses this key unless it adds its own. Pi coding agents can read this key in workspaces without their own'
            : 'Every workspace in this organization uses this key unless it adds its own'
      : undefined,
    lastKeyDeleteMessage: isOrganizationScope
      ? 'Workspaces without their own key will use their next available configured key source.'
      : hostOrganizationId
        ? 'This workspace will inherit an organization key when available, or use its next available configured key source.'
        : 'This workspace will use its next available configured key source.',
    isDeleting: isOrganizationScope
      ? deleteOrganizationKey.isPending
      : deleteWorkspaceKey.isPending,
    onSaveKey: async ({ providerId, apiKey, baseUrl, keyId, name }) => {
      if (organizationQueryId) {
        await upsertOrganizationKey.mutateAsync({
          organizationId: organizationQueryId,
          providerId,
          apiKey,
          baseUrl,
          keyId,
          name,
        })
        return
      }
      await upsertWorkspaceKey.mutateAsync({
        workspaceId,
        providerId,
        apiKey,
        baseUrl,
        keyId,
        name,
      })
    },
    onDeleteKey: async (providerId, keyId) => {
      if (organizationQueryId) {
        await deleteOrganizationKey.mutateAsync({
          organizationId: organizationQueryId,
          providerId,
          keyId,
        })
        return
      }
      await deleteWorkspaceKey.mutateAsync({ workspaceId, providerId, keyId })
    },
  }

  const openProviderId = PROVIDERS.find((provider) => provider.id === subview.id)?.id
  if (openProviderId && activeQuery.isPending) return null
  if (openProviderId && activeQuery.data !== undefined) {
    return (
      <ByokProviderKeys providerId={openProviderId} onBack={subview.close} actions={keyActions} />
    )
  }

  return (
    <SectionStack>
      <SettingsPageHeader />
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search providers'
            placeholder='Search providers…'
            value={searchTerm}
            onValueChange={setSearchTerm}
          />
        }
      >
        {canSelectOrganization && (
          <Menu
            label='Key scope'
            options={SCOPE_OPTIONS}
            value={isOrganizationScope ? 'organization' : 'workspace'}
            disabled={isMutating}
            onValueChange={(scope) =>
              void setRequestedScope(scope === 'organization' ? 'organization' : 'workspace')
            }
          />
        )}
      </ControlBar>
      {description && <Muted>{description}</Muted>}
      {!isOrganizationScope && inheritedStatus.isError && (
        <FailureNotice
          intent='warning'
          message='Inherited key status unavailable'
          retrying={inheritedStatus.isFetching}
          onRetry={() => void inheritedStatus.refetch()}
        />
      )}
      <SettingsRead<unknown> query={activeQuery} failureMessage='Couldn’t load provider keys'>
        {() =>
          policyPending ? null : (
            <ByokProviderList
              key={`${workspaceId}:${isOrganizationScope ? 'organization' : 'workspace'}`}
              isProviderAllowed={(providerId) =>
                isOrganizationScope ||
                !MODEL_PROVIDER_IDS.has(providerId) ||
                permissions.isModelProviderAllowed(providerId)
              }
              inheritedProviderIds={inheritedProviderIds}
              searchTerm={searchTerm}
              onOpenProvider={subview.open}
              actions={keyActions}
              requestAccessHref={
                canRequestProvider ? getAccessCatalogHref(requestScope, 'provider') : undefined
              }
            />
          )
        }
      </SettingsRead>
    </SectionStack>
  )
}
