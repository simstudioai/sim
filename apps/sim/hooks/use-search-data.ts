import { useEffect } from 'react'
import { createLogger } from '@sim/logger'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useProvidersStore } from '@/stores/providers'

const logger = createLogger('SearchData')

/**
 * The index builder reads the whole block registry, so it loads on demand: the search
 * modal opens at once and its blocks, tools and triggers appear when this resolves. In
 * the editor the registry is already loaded and it resolves immediately.
 */
const loadSearchDataBuilder = () => import('@/stores/modals/search/data')

/** Starts loading the index builder before the search modal opens, e.g. on hover. */
export function prefetchSearchData(): void {
  loadSearchDataBuilder().catch(() => {})
}

/**
 * Keeps the search store's index current for the viewer once something has requested it
 * (`isIndexRequested`): built then, and rebuilt when their permission group, the provider
 * model lists or the custom blocks change. Hosted by the workspace sidebar, which stays
 * mounted across palette opens, so reopening the palette reuses the index.
 */
export function useSearchData(): void {
  const isIndexRequested = useSearchModalStore((state) => state.isIndexRequested)
  const { filterBlocks, isToolAllowed } = usePermissionConfig()
  const customBlockOverlayVersion = useCustomBlockOverlayVersion()
  const providers = useProvidersStore((state) => state.providers)
  const providerModelSignature = Object.values(providers)
    .map((provider) => provider.models.join('\x00'))
    .join('\x01')

  useEffect(() => {
    if (!isIndexRequested) return
    let cancelled = false
    loadSearchDataBuilder()
      .then(({ buildSearchData }) => {
        if (cancelled) return
        useSearchModalStore.getState().setData(buildSearchData(filterBlocks, isToolAllowed))
      })
      .catch((error) => {
        logger.error('Failed to build the search index', { error })
      })
    return () => {
      cancelled = true
    }
  }, [
    isIndexRequested,
    filterBlocks,
    isToolAllowed,
    providerModelSignature,
    customBlockOverlayVersion,
  ])
}
