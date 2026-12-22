'use client'

import { Button } from '@sim/emcn/button'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { SettingsPageHeader } from '@/app/(product)/_components/settings-parts/settings-page'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { SettingsRead } from '@/app/(product)/_components/settings-parts/settings-read'
import type { WorkspaceSettingsSectionProps } from '@/app/(product)/_components/workspace/settings/section-registry'
import {
  type ByokKeyActions,
  type ByokManagerKey,
  ByokProviderKeys,
  ByokProviderList,
} from '@/app/(product)/_components/workspace/settings/sections/byok/byok-key-manager'
import {
  MODEL_PROVIDER_IDS,
  PROVIDERS,
} from '@/app/(product)/_components/workspace/settings/sections/byok/providers'
import {
  type BYOKProviderId,
  getAccessCatalogHref,
  useBYOKKeys,
  useCanRequestMore,
  useDeleteBYOKKey,
  useDeploymentShape,
  useInheritedBYOKStatus,
  useSettingsSearch,
  useUpsertBYOKKey,
} from '@/app/(product)/_lib/data/byok'
import { useSettingsSubview } from '@/app/(product)/_lib/data/settings-subview'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspaceSettingsSection } from '@/app/(product)/_lib/data/workspace-settings'

/**
 * The workspace's own provider keys. A provider whose key the workspace inherits from its hosted
 * organization says so, until the workspace adds its own (decision of 2026-12-17: BYOK is always
 * the workspace's).
 */
export default function ByokSection({ workspaceId }: WorkspaceSettingsSectionProps) {
  const { hostContext, canMutate } = useWorkspaceSettingsSection(workspaceId, 'byok')
  const { hosted } = useDeploymentShape()
  const permissions = useWorkspaceCapabilities(workspaceId)
  const hostOrganizationId = hostContext?.hostOrganizationId ?? null
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const subview = useSettingsSubview({ idParam: 'provider' })

  const keys = useBYOKKeys(workspaceId)
  const inheritedStatus = useInheritedBYOKStatus(
    hosted && hostOrganizationId ? workspaceId : undefined
  )
  const requestScope = { kind: 'workspace', workspaceId } as const
  const canRequestProvider = useCanRequestMore(requestScope, 'provider', true)
  const upsertKey = useUpsertBYOKKey()
  const deleteKey = useDeleteBYOKKey()

  const keysByProvider = new Map<string, ByokManagerKey[]>()
  for (const key of keys.data?.keys ?? []) {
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
    inheritedStatus.isError ? [] : (inheritedStatus.data?.inheritedProviderIds ?? [])
  )

  const keyActions: ByokKeyActions = {
    keysByProvider,
    canManage: canMutate,
    lastKeyDeleteMessage: hostOrganizationId
      ? 'This workspace will inherit an organization key when available, or use its next available configured key source.'
      : 'This workspace will use its next available configured key source.',
    isDeleting: deleteKey.isPending,
    onSaveKey: async ({ providerId, apiKey, baseUrl, keyId, name }) => {
      await upsertKey.mutateAsync({ workspaceId, providerId, apiKey, baseUrl, keyId, name })
    },
    onDeleteKey: async (providerId, keyId) => {
      await deleteKey.mutateAsync({ workspaceId, providerId, keyId })
    },
  }

  const openProviderId = PROVIDERS.find((provider) => provider.id === subview.id)?.id
  if (openProviderId && keys.isPending) return null
  if (openProviderId && keys.data !== undefined) {
    return (
      <ByokProviderKeys providerId={openProviderId} onBack={subview.close} actions={keyActions} />
    )
  }

  return (
    <SectionStack>
      <SettingsPageHeader
        actions={
          canRequestProvider && (
            <Button iconLeft='lock' href={getAccessCatalogHref(requestScope, 'provider')}>
              Request provider
            </Button>
          )
        }
      />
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
      />
      {inheritedStatus.isError && (
        <FailureNotice
          intent='warning'
          message='Inherited key status unavailable'
          retrying={inheritedStatus.isFetching}
          onRetry={() => void inheritedStatus.refetch()}
        />
      )}
      <SettingsRead<unknown> query={keys} failureMessage='Couldn’t load provider keys'>
        {() =>
          // A withheld provider never shows, so the list waits for the workspace group's policy.
          permissions.policy.isPending ? null : (
            <ByokProviderList
              key={workspaceId}
              isProviderAllowed={(providerId) =>
                !MODEL_PROVIDER_IDS.has(providerId) ||
                permissions.isModelProviderAllowed(providerId)
              }
              inheritedProviderIds={inheritedProviderIds}
              searchTerm={searchTerm}
              onOpenProvider={subview.open}
              actions={keyActions}
            />
          )
        }
      </SettingsRead>
    </SectionStack>
  )
}
