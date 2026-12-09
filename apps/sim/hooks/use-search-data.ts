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

/**
 * The inputs the store's index was last built from. The modal mounts on every open and
 * the connection selector on every drag, so an unchanged viewer reuses the index rather
 * than rebuilding it over every block, tool and operation.
 */
let builtFrom: readonly unknown[] | null = null

/** Starts loading the index builder before the search modal opens, e.g. on hover. */
export function prefetchSearchData(): void {
  loadSearchDataBuilder().catch(() => {})
}

/**
 * Keeps the search store's index current for the viewer while the caller is mounted:
 * built on mount, and rebuilt when their permission group, the provider model lists or
 * the custom blocks change. Called by the surfaces that show the index — the open search
 * modal and the canvas connection selector.
 */
export function useSearchData(): void {
  const { filterBlocks, isToolAllowed } = usePermissionConfig()
  const customBlockOverlayVersion = useCustomBlockOverlayVersion()
  const providers = useProvidersStore((state) => state.providers)
  const providerModelSignature = Object.values(providers)
    .map((provider) => provider.models.join('\x00'))
    .join('\x01')

  useEffect(() => {
    const inputs = [filterBlocks, isToolAllowed, providerModelSignature, customBlockOverlayVersion]
    if (builtFrom?.every((input, index) => input === inputs[index])) return
    if (builtFrom) {
      builtFrom = null
      useSearchModalStore.getState().resetData()
    }
    let cancelled = false
    loadSearchDataBuilder()
      .then(({ buildSearchData }) => {
        if (cancelled) return
        useSearchModalStore.getState().setData(buildSearchData(filterBlocks, isToolAllowed))
        builtFrom = inputs
      })
      .catch((error) => {
        logger.error('Failed to build the search index', { error })
      })
    return () => {
      cancelled = true
    }
  }, [filterBlocks, isToolAllowed, providerModelSignature, customBlockOverlayVersion])
}
