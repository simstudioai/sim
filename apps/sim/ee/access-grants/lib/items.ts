import {
  type AccessRequestCatalog,
  describeAccessGrantTarget,
  getAccessGrantTargetParents,
} from '@/lib/access-requests/targets'
import {
  type AccessItem,
  accessItemKey,
  parseAccessItemKey,
} from '@/lib/permission-groups/access-items'

const ITEM_KIND_LABELS: Record<AccessItem['kind'], string> = {
  feature: 'Platform',
  integration: 'Block',
  provider: 'Model provider',
  model: 'Model',
  tool: 'Tool',
  knowledge_connector: 'Connector',
  file_share_auth: 'File sharing',
  chat_deploy_auth: 'Chat deployment',
  api: 'API',
  oauth_app: 'OAuth app',
  search_source: 'Search source',
}

interface GrantItemDescription {
  label: string
  kind: string
  /** Takes effect only outside workspaces, so a grant limited to workspaces cannot give it. */
  organizationOnly: boolean
}

/** What a grant item is called and what kind it is; an unknown key is shown as itself. */
export function describeGrantItem(
  key: string,
  catalog: AccessRequestCatalog
): GrantItemDescription {
  const item = parseAccessItemKey(key)
  const description = item && describeAccessGrantTarget(item, catalog)
  return {
    label: description?.label ?? key,
    kind: item ? ITEM_KIND_LABELS[item.kind] : 'Item',
    organizationOnly: description?.scope === 'organization',
  }
}

interface PlannedGrantItem {
  key: string
  /** The chosen item this one is a prerequisite of; null when it was chosen itself. */
  includedForKey: string | null
}

/**
 * The items a grant holds for the chosen keys, as the server stores them: each chosen item, then
 * every prerequisite it needs that was not chosen, marked with the first item that needed it.
 */
export function planGrantItems(
  keys: readonly string[],
  catalog: AccessRequestCatalog
): PlannedGrantItem[] {
  const planned = new Map<string, PlannedGrantItem>(
    keys.map((key) => [key, { key, includedForKey: null }])
  )
  for (const key of keys) {
    const item = parseAccessItemKey(key)
    if (!item) continue
    for (const parent of getAccessGrantTargetParents(item, catalog)) {
      const parentKey = accessItemKey(parent)
      if (!planned.has(parentKey)) planned.set(parentKey, { key: parentKey, includedForKey: key })
    }
  }
  return [...planned.values()]
}
