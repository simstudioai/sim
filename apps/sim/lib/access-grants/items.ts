import type { AccessGrantAudience } from '@sim/db/schema'
import { MAX_ACCESS_GRANT_ITEMS } from '@/lib/access-grants/constants'
import type { AccessGrantItemWrite } from '@/lib/access-grants/repository'
import { getAccessRequestDeploymentUnavailableReason } from '@/lib/access-requests/catalog'
import {
  type AccessGrantTargetDescription,
  type AccessRequestCatalog,
  describeAccessGrantTarget,
  getAccessGrantTargetParents,
  validateAccessGrantTarget,
} from '@/lib/access-requests/targets'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type AccessItem,
  accessItemKey,
  parseAccessItemKey,
} from '@/lib/permission-groups/access-items'

/** A grant item ready to store, with what it is called and where it takes effect. */
export interface ExpandedAccessGrantItem
  extends AccessGrantItemWrite, AccessGrantTargetDescription {}

function refuseItem(key: string, why: string): never {
  throw new OrchestrationError('validation', `${key}: ${why}`)
}

function canonicalItem(key: string, catalog: AccessRequestCatalog): AccessItem {
  const parsed = parseAccessItemKey(key)
  const canonical = parsed && validateAccessGrantTarget(parsed, catalog)
  if (!canonical) refuseItem(key, 'not an item a grant can give')
  if (canonical.kind !== 'api' && canonical.kind !== 'oauth_app') {
    const unavailable = getAccessRequestDeploymentUnavailableReason(canonical)
    if (unavailable) refuseItem(key, unavailable)
  }
  return canonical
}

/**
 * The items a grant stores for `keys`: each given item in its canonical form, then every
 * prerequisite approval would also lift for it, as an item of its own marked with the item that
 * needed it. Resolution applies exactly these, so a prerequisite is never lifted silently.
 *
 * A grant limited to workspaces cannot hold an item that only takes effect outside them, such as
 * Search API or an OAuth app: it would never apply.
 *
 * Nor can a grant for people hold an item only automated runs use, since they count no person's
 * grants. One stored before workspace grants existed, in `heldKeys`, may stay.
 */
export function expandAccessGrantItems(
  keys: readonly string[],
  catalog: AccessRequestCatalog,
  options: {
    audience: AccessGrantAudience
    limitedToWorkspaces: boolean
    heldKeys?: readonly string[]
  }
): ExpandedAccessGrantItem[] {
  const expanded = new Map<string, ExpandedAccessGrantItem>()
  const describe = (item: AccessItem, includedForKey: string | null): ExpandedAccessGrantItem => {
    const key = accessItemKey(item)
    const description = describeAccessGrantTarget(item, catalog)
    if (!description) refuseItem(key, 'not an item a grant can give')
    return {
      key,
      includedForKey,
      parentKeys: getAccessGrantTargetParents(item, catalog).map(accessItemKey),
      ...description,
    }
  }
  const given = keys.map((key) => canonicalItem(key, catalog))
  for (const item of given) {
    const entry = describe(item, null)
    if (options.limitedToWorkspaces && entry.scope === 'organization')
      refuseItem(
        entry.key,
        `${entry.label} applies across the organization, so a grant limited to workspaces cannot give it`
      )
    if (
      options.audience === 'people' &&
      entry.automatedRunsOnly &&
      !options.heldKeys?.includes(entry.key)
    )
      refuseItem(
        entry.key,
        `${entry.label} is only used by automated runs, which never use a person’s grant; give it with a workspace grant`
      )
    expanded.set(entry.key, entry)
  }
  for (const item of given) {
    const key = accessItemKey(item)
    for (const parent of getAccessGrantTargetParents(item, catalog)) {
      const parentKey = accessItemKey(parent)
      if (!expanded.has(parentKey)) expanded.set(parentKey, describe(parent, key))
    }
  }
  if (expanded.size > MAX_ACCESS_GRANT_ITEMS)
    throw new OrchestrationError(
      'validation',
      `A grant can hold at most ${MAX_ACCESS_GRANT_ITEMS} items, prerequisites included`
    )
  return [...expanded.values()]
}
