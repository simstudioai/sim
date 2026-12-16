import type { BlockVisibilityState } from '@/lib/core/config/block-visibility'
import { getServiceAccountGatingBlockType } from '@/lib/credentials/service-account-provider-ids'
import {
  getIntegrationTypesForOAuthServiceId,
  isOAuthServiceAllowedByIntegrationTypes,
  resolveIntegrationAvailabilityStateForVisibility,
} from '@/lib/integrations/availability'
import {
  getIntegrationAvailability,
  isOAuthServiceDeploymentAvailable,
} from '@/lib/integrations/availability.server'
import { getGitHubInstallationConfiguration } from '@/lib/oauth/github-installation'
import { GITHUB_INSTALLATION_PROVIDER_ID } from '@/lib/oauth/github-installation-types'
import type { OAuthServiceMetadata } from '@/lib/oauth/types'
import { getAllOAuthServices } from '@/lib/oauth/utils'
import { resolveAccessControlBlockType } from '@/lib/permission-groups/integration-allowlist'
import { getBlock, getBlockRegistry } from '@/blocks/registry'
import { isHiddenUnder } from '@/blocks/visibility/context'

/**
 * Preview blocks by the OAuth service their credential input names, for services that only
 * preview blocks name. The generated integration catalog leaves preview blocks out, so such a
 * service has no catalog entry to derive its visibility from; this is that entry's stand-in until
 * the blocks ship. A service any non-preview block names (GA, hidden, or shared provider inputs)
 * is left out, so a new preview block never hides credentials that block already relies on.
 */
function previewOnlyBlockTypesByServiceId(): ReadonlyMap<string, readonly string[]> {
  const byServiceId = new Map<string, string[]>()
  const namedByNonPreviewBlock = new Set<string>()
  for (const block of Object.values(getBlockRegistry())) {
    const serviceIds = new Set(
      block.subBlocks.flatMap((subBlock) =>
        subBlock.type === 'oauth-input' && subBlock.serviceId ? [subBlock.serviceId] : []
      )
    )
    for (const serviceId of serviceIds) {
      if (!block.preview) {
        namedByNonPreviewBlock.add(serviceId)
        continue
      }
      const types = byServiceId.get(serviceId)
      if (types) types.push(block.type)
      else byServiceId.set(serviceId, [block.type])
    }
  }
  for (const serviceId of namedByNonPreviewBlock) byServiceId.delete(serviceId)
  return byServiceId
}

interface IntegrationCredentialIdentity {
  providerId: string
  type?: 'oauth' | 'service_account' | 'managed_oauth' | 'personal_token'
}

interface IntegrationCredentialVisibilityOptions {
  allowedIntegrationTypes: ReadonlySet<string> | null
  blockVisibility: BlockVisibilityState | null
  oauthServices?: readonly OAuthServiceMetadata[]
}

export interface IntegrationCredentialVisibility {
  isCredentialVisible: (credential: IntegrationCredentialIdentity) => boolean
  isOAuthServiceVisible: (service: OAuthServiceMetadata) => boolean
}

/**
 * Builds the server-side projection shared by Copilot credential discovery and
 * the workspace VFS. Unknown provider ids are not integration credentials and
 * remain visible; mapped credentials require an allowed, visible integration.
 * Ordinary OAuth also requires the deployment's OAuth client. Managed grants
 * use their enrollment's authorization app, validated by the grant resolver.
 */
export function createIntegrationCredentialVisibility({
  allowedIntegrationTypes,
  blockVisibility,
  oauthServices = getAllOAuthServices(),
}: IntegrationCredentialVisibilityOptions): IntegrationCredentialVisibility {
  const oauthOwnersByProviderId = new Map<string, OAuthServiceMetadata[]>()
  const serviceAccountOwnersByProviderId = new Map<string, OAuthServiceMetadata[]>()
  const availabilityByType = new Map(
    getIntegrationAvailability().map((availability) => [
      availability.type.toLowerCase(),
      availability,
    ])
  )

  const addOwner = (
    ownersByProviderId: Map<string, OAuthServiceMetadata[]>,
    providerId: string,
    service: OAuthServiceMetadata
  ) => {
    const owners = ownersByProviderId.get(providerId)
    if (owners) owners.push(service)
    else ownersByProviderId.set(providerId, [service])
  }

  for (const service of oauthServices) {
    if (service.authType === 'oauth') {
      addOwner(oauthOwnersByProviderId, service.providerId, service)
      // A second authorization server for the same service (`salesforce-sandbox`)
      // issues ordinary OAuth credentials, so they own visibility exactly like
      // the primary provider's do.
      for (const extraProviderId of service.additionalProviderIds ?? []) {
        addOwner(oauthOwnersByProviderId, extraProviderId, service)
      }
    }
    const serviceAccountProviderId =
      service.serviceAccountProviderId ??
      (service.authType === 'service_account' ? service.providerId : undefined)
    if (serviceAccountProviderId) {
      addOwner(serviceAccountOwnersByProviderId, serviceAccountProviderId, service)
    }
  }

  const isServiceAllowed = (service: OAuthServiceMetadata) =>
    isOAuthServiceAllowedByIntegrationTypes(service.serviceId, allowedIntegrationTypes)

  const visibleAvailability = (service: OAuthServiceMetadata) => {
    return getIntegrationTypesForOAuthServiceId(service.serviceId).flatMap((blockType) => {
      const block = getBlock(blockType)
      if (!block || block.hideFromToolbar || isHiddenUnder(blockVisibility, block)) return []
      const availability = availabilityByType.get(blockType.toLowerCase())
      return availability ? [availability] : []
    })
  }

  let previewBlockTypes: ReadonlyMap<string, readonly string[]> | undefined
  const previewBlockTypesFor = (service: OAuthServiceMetadata): readonly string[] => {
    previewBlockTypes ??= previewOnlyBlockTypesByServiceId()
    return previewBlockTypes.get(service.serviceId) ?? []
  }

  /**
   * A service known only to preview blocks: its credentials are visible wherever one of those
   * blocks is revealed and allowed. Service accounts need no deployment OAuth client, so block
   * visibility and the allowlist are the whole decision for them.
   */
  const isPreviewServiceRevealed = (service: OAuthServiceMetadata): boolean => {
    if (getIntegrationTypesForOAuthServiceId(service.serviceId).length > 0) return false
    return previewBlockTypesFor(service).some((blockType) => {
      if (allowedIntegrationTypes && !allowedIntegrationTypes.has(blockType)) return false
      const block = getBlock(blockType)
      return Boolean(block && !block.hideFromToolbar && !isHiddenUnder(blockVisibility, block))
    })
  }

  /**
   * A service with no catalog entry. One that only preview blocks use follows their reveal and
   * the allowlist, like its service accounts; any other stays visible.
   */
  const isUncataloguedServiceVisible = (service: OAuthServiceMetadata): boolean =>
    previewBlockTypesFor(service).length === 0 || isPreviewServiceRevealed(service)

  const isOAuthServiceVisible = (service: OAuthServiceMetadata): boolean => {
    if (service.authType !== 'oauth' || !isServiceAllowed(service)) return false
    const integrationTypes = getIntegrationTypesForOAuthServiceId(service.serviceId)
    if (integrationTypes.length === 0) {
      return (
        isUncataloguedServiceVisible(service) &&
        isOAuthServiceDeploymentAvailable(service.providerId)
      )
    }
    return visibleAvailability(service).some(
      (availability) => availability.state === 'ready' && availability.oauthAvailable
    )
  }

  const isManagedOAuthServiceVisible = (service: OAuthServiceMetadata): boolean => {
    if (service.authType !== 'oauth' || !isServiceAllowed(service)) return false
    return getIntegrationTypesForOAuthServiceId(service.serviceId).length === 0
      ? isUncataloguedServiceVisible(service)
      : visibleAvailability(service).length > 0
  }

  const isServiceAccountVisible = (
    providerId: string,
    owners: readonly OAuthServiceMetadata[]
  ): boolean => {
    if (providerId === GITHUB_INSTALLATION_PROVIDER_ID) {
      return (
        getGitHubInstallationConfiguration().configured &&
        owners.some(
          (service) => isServiceAllowed(service) && visibleAvailability(service).length > 0
        )
      )
    }
    const gatingBlockType = getServiceAccountGatingBlockType(providerId)
    if (gatingBlockType) {
      const gatingBlock = getBlock(gatingBlockType)
      if (!gatingBlock || isHiddenUnder(blockVisibility, gatingBlock)) return false
      return owners.some(
        (service) =>
          isServiceAllowed(service) &&
          visibleAvailability(service).some((availability) => {
            const state = resolveIntegrationAvailabilityStateForVisibility(
              availability,
              blockVisibility
            )
            return state === 'ready' || state === 'limited'
          })
      )
    }

    return owners.some(
      (service) =>
        isPreviewServiceRevealed(service) ||
        (isServiceAllowed(service) &&
          visibleAvailability(service).some(
            (availability) =>
              availability.serviceAccountAvailable &&
              (availability.state === 'ready' || availability.state === 'limited')
          ))
    )
  }

  const isCredentialVisible = ({ providerId, type }: IntegrationCredentialIdentity): boolean => {
    if (type === 'managed_oauth') {
      return oauthOwnersByProviderId.get(providerId)?.some(isManagedOAuthServiceVisible) ?? false
    }
    if (type === 'personal_token') {
      // Personal tokens belong to the GitLab integration, whichever block version is current.
      const gitlabType = resolveAccessControlBlockType('gitlab')
      if (
        providerId !== 'gitlab' ||
        (allowedIntegrationTypes && !allowedIntegrationTypes.has(gitlabType))
      )
        return false
      const block = getBlock(gitlabType)
      const availability = availabilityByType.get(gitlabType)
      if (!block || block.hideFromToolbar || isHiddenUnder(blockVisibility, block) || !availability)
        return false
      const state = resolveIntegrationAvailabilityStateForVisibility(availability, blockVisibility)
      return state === 'ready' || state === 'limited'
    }
    if (type !== 'service_account') {
      const owners = oauthOwnersByProviderId.get(providerId)
      if (owners) return owners.some(isOAuthServiceVisible)
    }

    if (type !== 'oauth') {
      const owners = serviceAccountOwnersByProviderId.get(providerId)
      if (owners) return isServiceAccountVisible(providerId, owners)
    }

    return true
  }

  return { isCredentialVisible, isOAuthServiceVisible }
}
