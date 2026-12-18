import { parseAsString, parseAsStringLiteral } from 'nuqs/server'
import {
  RECENTLY_DELETED_SORT_COLUMNS,
  type RecentlyDeletedFilter,
} from '@/lib/api/contracts/recently-deleted'
import { createSortParams } from '@/lib/url-state'

/**
 * The section's tabs in order: the organization's deleted chats, then legacy's workspace tabs, which
 * list one workspace's deleted resources.
 */
export const RECENTLY_DELETED_TABS = [
  'chat',
  'all',
  'table',
  'file',
  'knowledge',
  'workflow',
  'folder',
] as const satisfies readonly RecentlyDeletedFilter[]

/** Most recently deleted first, legacy's default. */
export const recentlyDeletedSortParams = createSortParams(RECENTLY_DELETED_SORT_COLUMNS, {
  column: 'deleted',
  direction: 'desc',
})

/**
 * The active tab and the workspace the workspace tabs list; the name filter is the settings-wide
 * `?search=` key. The workspace has no fixed default: without one the viewer's last opened
 * workspace stands in.
 */
export const recentlyDeletedParsers = {
  tab: parseAsStringLiteral(RECENTLY_DELETED_TABS).withDefault('chat'),
  workspace: parseAsString,
} as const

/** Tab, workspace and sort view state: clean URLs, no back-stack churn. */
export const recentlyDeletedUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
