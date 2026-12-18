import type { ListSortOrder } from '@/lib/api/list-query'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import {
  authorizeWorkspaceOperation,
  type OperationUseCase,
  requireAllowedWorkspacePrincipal,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import {
  loadOAuthClientRedirectUris,
  oauthClientDeniedBy,
} from '@/lib/permission-groups/oauth-client-access'
import {
  mergeEnvAllowlist,
  resolveUserPermissionConfigsForWorkspaces,
} from '@/lib/permission-groups/resolve.server'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { workspaceOperations } from '@/lib/workspaces/application/operations'
import {
  getPublicWorkspaceDetail,
  getPublicWorkspaceDetails,
  listPersonalKeyWorkspaceCandidates,
  type PublicWorkspaceDetail,
} from '@/lib/workspaces/public-queries'

export interface ListPublicWorkspacesInput {
  sortBy: 'name' | 'createdAt' | 'updatedAt'
  sortOrder: ListSortOrder
  limit: number
  offset: number
}

export interface ListPublicWorkspacesResult {
  workspaces: PublicWorkspaceDetail[]
  hasMore: boolean
  offset: number
  limit: number
}

type WorkspaceRow = Awaited<ReturnType<typeof listPersonalKeyWorkspaceCandidates>>[number]

function compareWorkspaceRows(
  left: WorkspaceRow,
  right: WorkspaceRow,
  sortBy: ListPublicWorkspacesInput['sortBy'],
  sortOrder: ListSortOrder
): number {
  const direction = sortOrder === 'asc' ? 1 : -1
  const primary =
    sortBy === 'name'
      ? left.name.localeCompare(right.name)
      : left[sortBy].getTime() - right[sortBy].getTime()
  return primary === 0 ? left.id.localeCompare(right.id) * direction : primary * direction
}

async function requirePublicWorkspaceDetail(workspaceId: string): Promise<PublicWorkspaceDetail> {
  const workspace = await getPublicWorkspaceDetail(workspaceId)
  if (!workspace) throw new Error(`Accessible workspace ${workspaceId} disappeared during listing`)
  return workspace
}

/**
 * The permission-group config governing the caller in each candidate, resolved per organization in a
 * fixed number of reads, as {@link resolvePermissionGroupConfig} resolves one workspace's.
 */
async function resolveCandidateConfigs(
  userId: string,
  candidates: readonly WorkspaceRow[]
): Promise<Map<string, PermissionGroupConfig | null>> {
  const byOrganization = new Map<string, string[]>()
  const configs = new Map<string, PermissionGroupConfig | null>()
  for (const { id, organizationId } of candidates) {
    if (!organizationId) {
      configs.set(id, mergeEnvAllowlist(null))
      continue
    }
    const ids = byOrganization.get(organizationId)
    if (ids) ids.push(id)
    else byOrganization.set(organizationId, [id])
  }
  const resolved = await Promise.all(
    [...byOrganization].map(([organizationId, workspaceIds]) =>
      resolveUserPermissionConfigsForWorkspaces(userId, organizationId, workspaceIds)
    )
  )
  for (const organizationConfigs of resolved) {
    for (const [id, config] of organizationConfigs) configs.set(id, config)
  }
  return configs
}

export const listPublicWorkspaces: OperationUseCase<
  typeof workspaceOperations.listPublic,
  ListPublicWorkspacesInput,
  ListPublicWorkspacesResult
> = {
  operation: workspaceOperations.listPublic,
  async execute({ principal, input }) {
    requireAllowedWorkspacePrincipal(principal, workspaceOperations.listPublic)

    if (principal.kind === 'workspace_api_key') {
      const context = await loadActiveWorkspaceApplicationContext(principal.workspaceId)
      if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
      await authorizeWorkspaceOperation(principal, workspaceOperations.listPublic, context)
      const workspace = await requirePublicWorkspaceDetail(context.workspaceId)
      return {
        workspaces: input.offset === 0 ? [workspace] : [],
        hasMore: false,
        offset: input.offset,
        limit: input.limit,
      }
    }

    const candidates = await listPersonalKeyWorkspaceCandidates(principal.userId)
    const configs = await resolveCandidateConfigs(principal.userId, candidates)
    /** Read once, and only when some workspace's group restricts OAuth apps. */
    const redirectUris =
      principal.kind === 'oauth_access_token' &&
      [...configs.values()].some((config) => config && config.allowedOAuthApps !== null)
        ? await loadOAuthClientRedirectUris(principal.clientId)
        : []
    const governed = candidates.filter(({ id }) => {
      const config = configs.get(id) ?? null
      if (principal.kind === 'personal_api_key')
        return !capabilityDeniedBy('personal_api_key.use', config)
      if (principal.kind !== 'oauth_access_token') return true

      /** permission-group-enforced: oauth_apps.use — omit restricted workspaces before pagination. */
      if (capabilityDeniedBy('oauth_apps.use', config)) return false

      /** permission-group-enforced: oauth_apps.client — omit workspaces whose group doesn't allow this app. */
      if (oauthClientDeniedBy(config, redirectUris)) return false

      return principal.clientId !== SIM_CLI_CLIENT_ID || !capabilityDeniedBy('cli.use', config)
    })
    const sorted = governed.sort((left, right) =>
      compareWorkspaceRows(left, right, input.sortBy, input.sortOrder)
    )
    const page = sorted.slice(input.offset, input.offset + input.limit)
    const details = await getPublicWorkspaceDetails(page.map(({ id }) => id))
    const workspaces = page.map(({ id }) => {
      const workspace = details.get(id)
      if (!workspace) throw new Error(`Accessible workspace ${id} disappeared during listing`)
      return workspace
    })

    return {
      workspaces,
      hasMore: sorted.length > input.offset + input.limit,
      offset: input.offset,
      limit: input.limit,
    }
  },
}
