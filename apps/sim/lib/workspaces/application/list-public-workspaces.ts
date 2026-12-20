import { db } from '@sim/db'
import type { ListSortOrder } from '@/lib/api/list-query'
import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import {
  authorizeWorkspaceOperation,
  type OperationUseCase,
  requireAllowedWorkspacePrincipal,
} from '@/lib/core/application'
import { readOrganizationRole } from '@/lib/core/application/organization-role'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  loadOAuthClientRegistration,
  oauthClientDeniedBy,
} from '@/lib/permission-groups/oauth-client-access'
import {
  getEntitledOrganizationPermissionConfig,
  isOrganizationPermissionRegimeActive,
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
  candidates: readonly WorkspaceRow[],
  grants: boolean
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
      resolveUserPermissionConfigsForWorkspaces(userId, organizationId, workspaceIds, { grants })
    )
  )
  for (const organizationConfigs of resolved) {
    for (const [id, config] of organizationConfigs) configs.set(id, config)
  }
  return configs
}

/**
 * The account-level config of the organization that owns a candidate, for a caller who is its
 * member: as the workspace funnel holds their OAuth token to it on every request, the listing
 * omits what it refuses. Organizations the caller is not a member of are left out.
 */
async function resolveOwningOrganizationConfigs(
  userId: string,
  candidates: readonly WorkspaceRow[]
): Promise<Map<string, PermissionGroupConfig | null>> {
  const organizationIds = [
    ...new Set(
      candidates.flatMap(({ organizationId }) => (organizationId ? [organizationId] : []))
    ),
  ]
  const configs = await Promise.all(
    organizationIds.map(async (organizationId) =>
      /** An ungoverned organization allows every app, so it needs no membership or config read. */
      (await isOrganizationPermissionRegimeActive(organizationId)) &&
      (await readOrganizationRole(userId, organizationId))
        ? ([
            [
              organizationId,
              await getEntitledOrganizationPermissionConfig(organizationId, userId, db),
            ],
          ] as const)
        : []
    )
  )
  return new Map(configs.flat())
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
    const [configs, accountConfigs] = await Promise.all([
      resolveCandidateConfigs(
        principal.userId,
        candidates,
        principalHoldsGrants(principal, principal.userId)
      ),
      principal.kind === 'oauth_access_token'
        ? resolveOwningOrganizationConfigs(principal.userId, candidates)
        : new Map<string, PermissionGroupConfig | null>(),
    ])
    /** Read once, and only when some workspace's group or owning organization restricts OAuth apps. */
    const client =
      principal.kind === 'oauth_access_token' &&
      [...configs.values(), ...accountConfigs.values()].some(
        (config) => config && config.allowedOAuthApps !== null
      )
        ? await loadOAuthClientRegistration(principal.clientId)
        : null
    const allowsApp = (config: PermissionGroupConfig | null, clientId: string) =>
      /** permission-group-enforced: oauth_apps.use — omit restricted workspaces before pagination. */
      !capabilityDeniedBy('oauth_apps.use', config) &&
      /** permission-group-enforced: oauth_apps.client — omit workspaces whose group doesn't allow this app. */
      !oauthClientDeniedBy(config, client) &&
      (clientId !== SIM_CLI_CLIENT_ID || !capabilityDeniedBy('cli.use', config))
    const governed = candidates.filter(({ id, organizationId }) => {
      const config = configs.get(id) ?? null
      if (principal.kind === 'personal_api_key')
        return !capabilityDeniedBy('personal_api_key.use', config)
      if (principal.kind !== 'oauth_access_token') return true
      return (
        allowsApp(config, principal.clientId) &&
        allowsApp(
          organizationId ? (accountConfigs.get(organizationId) ?? null) : null,
          principal.clientId
        )
      )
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
