import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import type {
  OrganizationMention,
  OrganizationMentionSearch,
} from '@/lib/api/contracts/organization-mentions'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  type OrganizationMentionRow,
  searchOrganizationMentionRows,
} from '@/lib/mothership/chat/organization-mentions'
import {
  capabilityDeniedBy,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { intersectIntegrationAllowlists } from '@/lib/permission-groups/integration-allowlist'
import { resolveUserPermissionConfigsForWorkspaces } from '@/lib/permission-groups/resolve.server'
import { listOrganizationWorkspaceNamesForUser } from '@/lib/workspaces/utils'

/**
 * Searches what the organization Assistant's `@` menu can attach. Session only: the app's chat box
 * is its one reader.
 */
const searchOrganizationMentionsOperation = defineOrganizationOperation({
  id: 'organization.mentions.search',
  pageRead: true,
  minimumRole: 'member',
  capability: 'copilot.use',
  principalKinds: ['session'],
})

interface SearchOrganizationMentionsInput {
  organizationId: string
  query: string
}

type MentionType = OrganizationMention['type']
type FolderType = Extract<OrganizationMention, { type: 'folder' }>['folderType']

/**
 * What the caller could attach from the organization's workspaces they can open, matching
 * `query` by name: the workspaces their own list shows, as the `/` menu reads them, and in each
 * only the families their permission group there allows, as that workspace's own lists would.
 * A fixed number of reads however many workspaces, so the menu never loads each one's lists.
 */
export const searchOrganizationMentionsUseCase = defineAuthorizedOrganizationUseCase({
  operation: searchOrganizationMentionsOperation,
  async execute({
    principal,
    input,
    context,
  }: OrganizationUseCaseContext<SearchOrganizationMentionsInput>): Promise<OrganizationMentionSearch> {
    const userId = requirePrincipalSubjectUserId(principal)
    const workspaces = await listOrganizationWorkspaceNamesForUser(
      userId,
      context.organizationId,
      isOrgAdminRole(context.role)
    )
    const workspaceNames = new Map(workspaces.map(({ id, name }) => [id, name]))
    const configs = await resolveUserPermissionConfigsForWorkspaces(
      userId,
      context.organizationId,
      [...workspaceNames.keys()],
      { grants: context.grants }
    )
    /** The caller's workspaces whose group allows `capability`, as each one's own list checks. */
    const allowing = (capability: StaticPermissionGroupCapability) =>
      [...configs].flatMap(([workspaceId, config]) =>
        capabilityDeniedBy(capability, config) ? [] : [workspaceId]
      )

    const rows = await searchOrganizationMentionRows(
      userId,
      {
        all: [...workspaceNames.keys()],
        tables: allowing('tables.use'),
        files: allowing('files.use'),
        knowledgeBases: allowing('knowledge.use'),
      },
      input.query
    )
    const owned = (row: OrganizationMentionRow) => ({
      id: row.id,
      // Only a chat goes unnamed, until its first turn titles it.
      name: row.name ?? 'New chat',
      workspaceId: row.workspaceId,
      workspaceName: workspaceNames.get(row.workspaceId) ?? '',
    })
    const present = (type: Exclude<MentionType, 'folder'>, found: OrganizationMentionRow[]) =>
      found.map((row) => ({ type, ...owned(row) }))
    const presentFolders = (folderType: FolderType, found: OrganizationMentionRow[]) =>
      found.map((row) => ({ type: 'folder' as const, folderType, ...owned(row) }))

    return {
      items: [
        ...present('workflow', rows.workflows),
        ...presentFolders('workflow', rows.workflowFolders),
        ...present('table', rows.tables),
        ...presentFolders('table', rows.tableFolders),
        ...present('file', rows.files),
        ...present('filefolder', rows.fileFolders),
        ...present('knowledgebase', rows.knowledgeBases),
        ...presentFolders('knowledge_base', rows.knowledgeBaseFolders),
        ...present('task', rows.tasks),
      ],
      allowedIntegrations: commonIntegrationAllowlist(configs.values()),
    }
  },
})

/** The integrations every config allows, `null` when none restricts them. */
function commonIntegrationAllowlist(
  configs: Iterable<PermissionGroupConfig | null>
): string[] | null {
  let allowed: string[] | null = null
  for (const config of configs) {
    allowed = intersectIntegrationAllowlists(allowed, config?.allowedIntegrations ?? null)
  }
  return allowed
}
