import {
  type AccessRequestCatalog,
  describeAccessGrantTarget,
  getAccessGrantTargetParents,
  getAccessItemState,
  type PermissionGroupAccessState,
} from '@/lib/access-requests/targets'
import {
  type AccessItem,
  accessItemKey,
  parseAccessItemKey,
} from '@/lib/permission-groups/access-items'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import type { PermissionGroup } from '@/ee/access-control/hooks/permission-groups'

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
}

interface GrantItemDescription {
  label: string
  kind: string
  /** Takes effect only outside workspaces, so a grant limited to workspaces cannot give it. */
  organizationOnly: boolean
  /** Meant for automated runs, so only a grant for workspaces can give it. */
  automatedRunsOnly: boolean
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
    automatedRunsOnly: description?.automatedRunsOnly ?? false,
  }
}

/** What a people grant that still holds an item meant for automated runs says about it. */
export const NO_AUTOMATED_RUNS_NOTE = 'Has no effect on automated runs'

/** The config governing each workspace, as resolution picks it; null where no group does. */
export function governingConfigs(
  groups: readonly PermissionGroup[],
  workspaceIds: readonly string[]
): (PermissionGroupConfig | null)[] {
  const fallback = groups.find((group) => group.isDefault)
  const governing = workspaceIds.map(
    (id) =>
      groups.find(
        (group) => !group.isDefault && group.workspaces.some((workspace) => workspace.id === id)
      ) ?? fallback
  )
  return [...new Set(governing)].map((group) => group?.config ?? null)
}

/**
 * What a grant for workspaces governed by `configs` would do with an item: `requestable` when it
 * gives it in at least one, `allowed` when every one already allows it, and `unavailable` when
 * each one that does not allow it withholds it from requests.
 */
export function itemStateAcross(
  key: string,
  configs: readonly (PermissionGroupConfig | null)[],
  catalog: AccessRequestCatalog
): PermissionGroupAccessState {
  const item = parseAccessItemKey(key)
  if (!item) return 'unavailable'
  const states = configs.map((config) =>
    config ? getAccessItemState(item, config, catalog) : 'allowed'
  )
  if (states.includes('requestable')) return 'requestable'
  return states.includes('unavailable') ? 'unavailable' : 'allowed'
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
