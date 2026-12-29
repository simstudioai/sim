import type { AccessGrantAudience } from '@sim/db/schema'
import {
  type AccessItem,
  isAccessItemRestricted,
  isWithheldFromRequests,
  liftAccessItem,
  parseAccessItemKey,
} from '@/lib/permission-groups/access-items'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'

/** One item of an access grant that applies at a place, with the grant it came from. */
export interface ApplicableAccessGrantItem {
  grantId: string
  grantName: string
  reason: string
  /** When the access through the grant ends; null when it never does. */
  endsAt: Date | null
  targetKey: string
  parentKeys: readonly string[]
  /** Whether it comes from the person's personal grant, which approving their requests made. */
  personal: boolean
  /** Whether it was given to people, or to the workspace and every run there. */
  audience: AccessGrantAudience
}

/** What one grant item did to a config: lifted it, or why it left it alone. */
export type AccessGrantItemOutcome =
  'lifted' | 'already_allowed' | 'unavailable' | 'parent_unavailable' | 'unknown_item'

export interface AppliedAccessGrants {
  config: PermissionGroupConfig | null
  outcomes: { item: ApplicableAccessGrantItem; outcome: AccessGrantItemOutcome }[]
}

/** Restricted, and withheld from requests: a grant does not lift it. */
function isUnavailable(key: string, config: PermissionGroupConfig): boolean {
  const item = parseAccessItemKey(key)
  return Boolean(
    item && isAccessItemRestricted(item, config) && isWithheldFromRequests(item, config)
  )
}

function outcomeOf(
  grantItem: ApplicableAccessGrantItem,
  item: AccessItem | null,
  config: PermissionGroupConfig
): AccessGrantItemOutcome {
  if (!item) return 'unknown_item'
  const restricted = isAccessItemRestricted(item, config)
  if (restricted && isWithheldFromRequests(item, config)) return 'unavailable'
  if (grantItem.parentKeys.some((key) => isUnavailable(key, config))) return 'parent_unavailable'
  return restricted ? 'lifted' : 'already_allowed'
}

/**
 * The config in force at a place: the governing group's `config`, with each applying grant
 * item lifted where the group marks it requestable. An item the group already allows is left as
 * it is, and so is one the group withholds from requests (`deniedAccessRequests`), directly or
 * through a prerequisite. Every item is judged against the group's own config, so the order of
 * `items` never matters, and only the stored items are lifted: prerequisites are items of their own.
 *
 * `null`, no governing group, allows everything already, so it is returned as it is, with every
 * item reported as already allowed.
 */
export function applyAccessGrants(
  config: PermissionGroupConfig | null,
  items: readonly ApplicableAccessGrantItem[]
): AppliedAccessGrants {
  if (items.length === 0) return { config, outcomes: [] }
  if (!config)
    return {
      config,
      outcomes: items.map((item) => ({
        item,
        outcome: parseAccessItemKey(item.targetKey) ? 'already_allowed' : 'unknown_item',
      })),
    }
  const next = structuredClone(config)
  const outcomes = items.map((grantItem) => {
    const item = parseAccessItemKey(grantItem.targetKey)
    const outcome = outcomeOf(grantItem, item, config)
    if (item && outcome === 'lifted') liftAccessItem(next, item)
    return { item: grantItem, outcome }
  })
  return { config: next, outcomes }
}
