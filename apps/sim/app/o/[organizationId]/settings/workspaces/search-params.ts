import { parseAsString, parseAsStringLiteral } from 'nuqs/server'
import { ORGANIZATION_WORKSPACE_GROUPS } from '@/lib/api/contracts/organization-workspaces'
import { RETIRED_WORKSPACE_REPORT_KINDS } from '@/lib/api/contracts/v2/retired-workspaces'

/**
 * URL state for the organization Workspaces settings page.
 *
 * - `group` is the workspace group shown (feeds the directory query key).
 * - `search` matches a workspace name or its member's name or email. The input is controlled by
 *   the nuqs value; only its URL write is debounced via `useDebouncedSearchSetter`.
 * - `report` is the retired workspace whose report is open, and `kind` the kind of item it lists.
 */
export const organizationWorkspacesParsers = {
  group: parseAsStringLiteral(ORGANIZATION_WORKSPACE_GROUPS).withDefault('team'),
  search: parseAsString.withDefault(''),
  report: parseAsString.withDefault(''),
  kind: parseAsStringLiteral(RETIRED_WORKSPACE_REPORT_KINDS).withDefault('workflow'),
} as const

/** Group/search view-state: clean URLs, no back-stack churn. */
export const organizationWorkspacesUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
