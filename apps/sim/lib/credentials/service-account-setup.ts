import { getServiceAccountGatingBlockType } from '@/lib/credentials/service-account-provider-ids'
import { resolveServiceAccountIntegration } from '@/lib/integrations/oauth-service'
import { getBlockDisplay } from '@/blocks/display'
import { isHiddenUnder, overlayVisibility } from '@/blocks/visibility/context'

/**
 * Whether a service-account provider's setup surface is hidden under the current block
 * visibility. Reads the custom block overlay without subscribing to it, so a component that calls
 * it during render also calls `useCustomBlockOverlayVersion()`.
 */
export function isServiceAccountSetupHidden(providerId: string | undefined): boolean {
  const gatingBlockType = providerId ? getServiceAccountGatingBlockType(providerId) : null
  if (!gatingBlockType) return false
  const gatingBlock = getBlockDisplay(gatingBlockType)
  return !gatingBlock || isHiddenUnder(overlayVisibility(), gatingBlock)
}

/**
 * Whether a service-account setup is offered for a provider: one with no setup, or whose setup is
 * hidden (a kill switch or a custom block overlay), is not. Reads the overlay as
 * {@link isServiceAccountSetupHidden} does.
 */
export function isServiceAccountSetupOffered(provider: string): boolean {
  const match = resolveServiceAccountIntegration(provider)
  return match !== null && !isServiceAccountSetupHidden(match.serviceAccountProviderId)
}
