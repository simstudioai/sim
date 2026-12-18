import { useMemo } from 'react'
import type { OrganizationMention } from '@/lib/api/contracts/organization-mentions'
import { isIntegrationUsable } from '@/lib/integrations/access'
import type {
  AvailableItemsByType,
  AvailableResources,
  StructureFolders,
} from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown/available-resources'
import type { AvailableItem } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/add-resource-dropdown/resource-folder-tree'
import { byResourceMenuOrder } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-registry'
import type { MothershipResourceType } from '@/app/workspace/[workspaceId]/home/types'
import { listIntegrationsByPopularity } from '@/blocks/integration-matcher'
import { useOrganizationMentions } from '@/hooks/queries/organization-mentions'
import { useIntegrationAccess } from '@/hooks/use-integration-access'

const NO_RESOURCES: Pick<AvailableResources, 'groups' | 'structureFolders'> = {
  groups: [],
  structureFolders: { table: [], knowledgebase: [] },
}

interface UseOrganizationResourcesOptions {
  enabled: boolean
  /** Must be referentially stable (a module constant): it keys the group memo. */
  excludeTypes?: readonly MothershipResourceType[]
}

/**
 * The organization picker's matches for `query` across every workspace the caller can open, in
 * the shape the workspace pickers render: one search request once the typing settles, not each
 * workspace's lists. Items carry their workspace, and the query they answer as `matchedQuery`, so
 * a filter keeps the server's matches while it narrows the last search's by substring.
 */
export function useOrganizationResources(
  organizationId: string,
  query: string,
  { enabled, excludeTypes }: UseOrganizationResourcesOptions
): AvailableResources {
  const mentions = useOrganizationMentions(organizationId, query, { enabled })
  const { data, matchedQuery } = mentions
  const integrationsIncluded = !excludeTypes?.includes('integration')
  const allowedIntegrations = data?.allowedIntegrations
  const integrationScope = useMemo(
    () => (allowedIntegrations === undefined ? undefined : { allowedIntegrations }),
    [allowedIntegrations]
  )
  const integrationAccess = useIntegrationAccess(integrationScope, {
    enabled: enabled && integrationsIncluded,
  })
  const { getAccess: getIntegrationAccess } = integrationAccess

  const resources = useMemo(() => {
    if (!enabled || !data) return NO_RESOURCES
    const byType = new Map<MothershipResourceType, AvailableItem[]>()
    const structureFolders: StructureFolders = { table: [], knowledgebase: [] }
    for (const mention of data.items) {
      const item = toItem(mention, matchedQuery)
      if (mention.type === 'folder' && mention.folderType === 'table') {
        structureFolders.table.push(item)
      } else if (mention.type === 'folder' && mention.folderType === 'knowledge_base') {
        structureFolders.knowledgebase.push(item)
      } else {
        const items = byType.get(mention.type)
        if (items) items.push(item)
        else byType.set(mention.type, [item])
      }
    }
    if (integrationsIncluded) {
      byType.set(
        'integration',
        listIntegrationsByPopularity()
          .filter((integration) => isIntegrationUsable(getIntegrationAccess(integration.blockType)))
          .map((integration) => ({
            id: integration.blockType,
            name: integration.name,
            iconComponent: integration.icon,
            bgColor: integration.bgColor,
          }))
      )
    }
    const groups: AvailableItemsByType[] = [...byType]
      .filter(([type]) => !excludeTypes?.includes(type))
      .map(([type, items]) => ({ type, items }))
      .sort(byResourceMenuOrder)
    return { groups, structureFolders }
  }, [enabled, data, matchedQuery, integrationsIncluded, getIntegrationAccess, excludeTypes])

  const isHydrating =
    mentions.isPending || (enabled && integrationsIncluded && integrationAccess.isPending)
  return useMemo(() => ({ ...resources, isHydrating }), [resources, isHydrating])
}

function toItem(mention: OrganizationMention, matchedQuery: string | undefined): AvailableItem {
  return {
    id: mention.id,
    name: mention.name,
    workspaceId: mention.workspaceId,
    workspaceName: mention.workspaceName,
    ...(matchedQuery ? { matchedQuery } : {}),
  }
}
