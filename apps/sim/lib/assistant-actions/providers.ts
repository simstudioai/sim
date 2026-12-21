import { SEARCH_CONNECTORS } from '@/ee/sim-search/lib/connectors'
import { liveSearchProviderForCredential } from '@/ee/sim-search/live/provider-catalog'

/** Related app credentials inherit the content boundary of their underlying Search source. */
export function assistantSearchSourceForProvider(providerId: string): string | undefined {
  return (
    liveSearchProviderForCredential(providerId) ??
    SEARCH_CONNECTORS.find((entry) => entry.providerIds.includes(providerId))?.type
  )
}
