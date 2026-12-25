'use client'

import { useMemo } from 'react'
import { createAccessRequestCatalog } from '@/lib/access-requests/targets'
import type { ShareAuthType } from '@/lib/api/contracts/public-shares'
import { LIVE_SEARCH_SOURCE_TYPES } from '@/lib/knowledge/live/source-catalog'
import { isAccessControlAllowlistRow } from '@/lib/permission-groups/block-access'
import { MODEL_VENDORS } from '@/lib/permission-groups/model-vendors'
import { getAllBlocks } from '@/blocks'
import { useCustomBlockOverlayVersion } from '@/blocks/custom/client-overlay'
import { getBlockDisplay } from '@/blocks/display'
import { CONNECTOR_META_REGISTRY } from '@/connectors/registry'
import { useBlacklistedProviders } from '@/hooks/queries/allowed-providers'
import { getStaticProviderModels, PROVIDER_DEFINITIONS } from '@/providers/models'
import { getAllProviderIds } from '@/providers/utils'

/** Hoisted: rebuilding this per comparison allocated once per sort step. */
const BLOCK_CATEGORY_ORDER: Record<string, number> = { triggers: 0, blocks: 1, tools: 2 }

/** Public-file-share auth modes an admin can allow/disallow. `null` config = all allowed. */
export const FILE_SHARE_AUTH_TYPE_OPTIONS: { value: ShareAuthType; label: string }[] = [
  { value: 'public', label: 'Anyone with link' },
  { value: 'password', label: 'Password' },
  { value: 'email', label: 'Email' },
  { value: 'sso', label: 'SSO' },
]

/** Chat-deployment auth modes an admin can allow/disallow. `null` config = all allowed. */
export const CHAT_DEPLOY_AUTH_TYPE_OPTIONS: { value: ShareAuthType; label: string }[] = [
  { value: 'public', label: 'Public' },
  { value: 'password', label: 'Password' },
  { value: 'email', label: 'Email' },
  { value: 'sso', label: 'SSO' },
]

/**
 * Knowledge base connectors an admin can allow or disallow. `null` config = all
 * allowed. Sorted by display name because the picker is read alphabetically,
 * while the registry is keyed by the snake_case id the server stores. Reads
 * {@link CONNECTOR_META_REGISTRY}, the client-safe metadata half of the
 * connector split.
 */
export const KNOWLEDGE_CONNECTOR_OPTIONS: { value: string; label: string }[] = Object.values(
  CONNECTOR_META_REGISTRY
)
  .map((meta) => ({ value: meta.id, label: meta.name }))
  .sort((a, b) => a.label.localeCompare(b.label))

/**
 * Everything a permission group or a grant can name, as the group editor and the grant editor
 * both list it: the blocks, the providers and model vendors this deployment offers, their models
 * and tools, and the catalog that labels, validates and finds the prerequisites of each item.
 */
export function useAccessItemCatalog() {
  const blacklistedProviders = useBlacklistedProviders()

  // Recompute when custom (deploy-as-block) blocks or the viewer's block
  // visibility hydrate into the overlay.
  const customBlockOverlayVersion = useCustomBlockOverlayVersion()

  /**
   * The allowlist UNIVERSE: every access-controllable block, INCLUDING blocks
   * gated for this viewer (they arrive as clones with `hideFromToolbar: true`,
   * clone-not-remove). Materialization and the collapse-to-null comparison must use this viewer-independent set —
   * otherwise a null→partial transition by a non-revealed admin would silently
   * drop a preview block from the stored allowlist and deny it to revealed
   * users already running it.
   *
   * EXCLUDES superseded blocks. They are hidden and so are never rendered, but
   * they used to be materialized into the allowlist all the same — so an admin
   * narrowing a previously-unrestricted allowlist by unchecking `slack_v2` wrote
   * `slack` into it, which the runtime resolves back to `slack_v2` and allows.
   * A decision about a retired version is made on its successor's row.
   */
  const allBlocks = useMemo(() => {
    const blocks = getAllBlocks().filter((b) => isAccessControlAllowlistRow(b.type))
    return blocks.sort((a, b) => {
      const catA = BLOCK_CATEGORY_ORDER[a.category] ?? 3
      const catB = BLOCK_CATEGORY_ORDER[b.category] ?? 3
      if (catA !== catB) return catA - catB
      return a.name.localeCompare(b.name)
    })
  }, [customBlockOverlayVersion])

  /**
   * The RENDERED list: hides blocks gated for this viewer by reading the
   * registry projection's effective flag off the clone (the single source of
   * truth — never re-derive visibility here). Revealed viewers see preview
   * blocks (with their " (Preview)" suffix) and can toggle them explicitly.
   *
   * A block its own config hides from the toolbar (a live integration such as
   * Instagram) is not gated for the viewer, so the admin still sees its row.
   */
  const visibleBlocks = useMemo(
    () =>
      allBlocks.filter(
        (b) => !b.hideFromToolbar || getBlockDisplay(b.type)?.hideFromToolbar === true
      ),
    [allBlocks]
  )

  const allProviderIds = useMemo(() => {
    if (!blacklistedProviders.isSuccess) return []
    const blacklist = blacklistedProviders.data.blacklistedProviders
    return getAllProviderIds().filter((id) => !blacklist.includes(id.toLowerCase()))
  }, [blacklistedProviders.data, blacklistedProviders.isSuccess])
  const modelVendors = useMemo(() => {
    if (!blacklistedProviders.isSuccess) return []
    const hidden = blacklistedProviders.data.blacklistedProviders
    return MODEL_VENDORS.filter(({ id }) => !hidden.includes(id))
  }, [blacklistedProviders.data, blacklistedProviders.isSuccess])

  const publicTools = useMemo(() => {
    const parentByTool = new Map<string, string | null>()
    for (const block of allBlocks) {
      if (block.type.startsWith('custom_block_')) continue
      for (const id of block.tools?.access ?? []) {
        if (!parentByTool.has(id)) parentByTool.set(id, block.type)
        else if (parentByTool.get(id) !== block.type) parentByTool.set(id, null)
      }
    }
    return [...parentByTool].flatMap(([id, parent]) =>
      parent ? [{ id, label: id, integrationId: parent }] : []
    )
  }, [allBlocks])

  const catalog = useMemo(
    () =>
      createAccessRequestCatalog({
        integrations: allBlocks.map((block) => ({ id: block.type, label: block.name })),
        providers: [
          ...allProviderIds.map((id) => ({ id, label: PROVIDER_DEFINITIONS[id]?.name ?? id })),
          ...modelVendors.map(({ id, name }) => ({ id, label: name })),
        ],
        models: allProviderIds.flatMap((providerId) =>
          getStaticProviderModels(providerId)
            .filter((model) => model.sunset?.status !== 'deprecated')
            .map((model) => ({ id: model.id, label: model.id, providerId }))
        ),
        tools: publicTools,
        knowledgeConnectors: KNOWLEDGE_CONNECTOR_OPTIONS.map(({ value, label }) => ({
          id: value,
          label,
        })),
        searchSources: LIVE_SEARCH_SOURCE_TYPES.map(([id, { name }]) => ({ id, label: name })),
      }),
    [allBlocks, allProviderIds, modelVendors, publicTools]
  )

  return { blacklistedProviders, allBlocks, visibleBlocks, allProviderIds, modelVendors, catalog }
}
