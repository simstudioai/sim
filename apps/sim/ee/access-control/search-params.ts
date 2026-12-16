import { parseAsString, parseAsStringLiteral } from 'nuqs/server'

/**
 * `group-tab` is the active tab inside the permission-group detail sub-view (`group-id`), so a
 * shared link lands on the same tab.
 */
export const groupTabParam = {
  key: 'group-tab',
  parser: parseAsStringLiteral(['general', 'providers', 'blocks', 'platform'] as const).withDefault(
    'general'
  ),
} as const

/** Tab view-state: clean URLs, no back-stack churn. */
export const groupTabUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const

/**
 * `group-search` is the search box inside the permission-group detail view. The
 * provider/block/platform tabs never render together, so they share one param
 * rather than carrying three mutually-exclusive keys; the tab handler clears it
 * so a query cannot bleed across tabs. Distinct from the list's shared
 * `?search=` (`useSettingsSearch`), which belongs to the group list behind it.
 */
export const groupSearchParam = {
  key: 'group-search',
  parser: parseAsString.withDefault(''),
} as const

/** Search view-state: clean URLs, no back-stack churn. */
export const groupSearchUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const

/**
 * `group-status` filters the permission-group detail's toggle lists by enabled
 * state. Shared across the tabs for the same reason as `group-search`.
 */
export const groupStatusParam = {
  key: 'group-status',
  parser: parseAsStringLiteral([
    'all',
    'enabled',
    'disabled',
    'requestable',
    'unavailable',
  ] as const).withDefault('all'),
} as const

/** Filter view-state: clean URLs, no back-stack churn. */
export const groupStatusUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
