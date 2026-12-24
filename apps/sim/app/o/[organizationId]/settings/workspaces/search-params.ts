import { parseAsString, parseAsStringLiteral } from 'nuqs/server'
import { ORGANIZATION_WORKSPACE_GROUPS } from '@/lib/api/contracts/organization-workspaces'
import { RETIRED_WORKSPACE_REPORT_KINDS } from '@/lib/api/contracts/v2/retired-workspaces'

/**
 * URL state for the organization Workspaces settings page.
 *
 * - `group` is the workspace group shown (feeds the directory query key).
 * - `search` matches a workspace name or its member's name or email. The input is controlled by
 *   the nuqs value; only its URL write is debounced via `useDebouncedSearchSetter`.
 * - `kind` is the kind of item an open retired workspace report lists. The open report itself is
 *   the `report` sub-view key (`useSettingsSubview`).
 */
export const organizationWorkspacesParsers = {
  group: parseAsStringLiteral(ORGANIZATION_WORKSPACE_GROUPS).withDefault('team'),
  search: parseAsString.withDefault(''),
  kind: parseAsStringLiteral(RETIRED_WORKSPACE_REPORT_KINDS).withDefault('workflow'),
} as const

/** The sub-view key of the open retired workspace report (`useSettingsSubview`). */
export const retiredReportParam = { key: 'report' } as const

/** Group/search view-state: clean URLs, no back-stack churn. */
export const organizationWorkspacesUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
