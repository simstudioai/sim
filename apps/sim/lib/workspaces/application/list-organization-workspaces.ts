import type { Principal } from '@sim/auth/principal'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { isTeamOrganization } from '@/lib/billing/core/payer-organization'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import {
  CAPABILITY_RULES,
  type StaticPermissionGroupCapability,
} from '@/lib/permission-groups/capabilities'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import { organizationWorkspaceOperations } from '@/lib/workspaces/application/organization-operations'
import { listOrganizationWorkspacePageForUser } from '@/lib/workspaces/utils'

/** Current membership and capability discovery; returned inventory never grants operation access. */
export const listOrganizationWorkspaces = {
  operation: organizationWorkspaceOperations.list,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: {
      organizationId: string
      workspaceId?: string
      query?: string
      limit: number
      cursor?: string
    }
  }) {
    const context = await authorizeOrganizationOperation(
      principal,
      organizationWorkspaceOperations.list,
      input
    )
    /** One row past the page tells whether another page follows. */
    const rows = await listOrganizationWorkspacePageForUser({
      userId: context.userId,
      organizationId: context.organizationId,
      /** Only a team's owners and admins inherit its workspaces; a personal organization grants none. */
      isOrganizationAdmin:
        isOrgAdminRole(context.role) && (await isTeamOrganization(context.organizationId)),
      workspaceId: input.workspaceId,
      search: input.query || undefined,
      afterId: input.cursor,
      limit: input.limit + 1,
    })
    const page = rows.slice(0, input.limit)
    const workspaces = await mapWithConcurrency(page, 8, async ({ workspace, permissionType }) => {
      const config = await resolvePermissionGroupConfig(
        context.userId,
        workspace.id,
        context.organizationId
      )
      const capabilities: Record<string, boolean> = {}
      for (const [id, rule] of Object.entries(CAPABILITY_RULES)) {
        if (rule.kind !== 'static') continue
        capabilities[id] = !capabilityDeniedBy(id as StaticPermissionGroupCapability, config)
      }
      capabilities['personal_api_key.use'] &&= workspace.allowPersonalApiKeys
      return {
        id: workspace.id,
        name: workspace.name,
        role: permissionType,
        ...(input.workspaceId
          ? {
              capabilityDetail: 'full' as const,
              capabilities,
            }
          : {
              capabilityDetail: 'restrictions' as const,
              copilotAllowed: capabilities['copilot.use'] === true,
              deniedCapabilities: Object.keys(capabilities).filter(
                (id) => capabilities[id] === false
              ),
            }),
      }
    })
    return {
      workspaces,
      nextCursor: rows.length > input.limit ? (page.at(-1)?.workspace.id ?? null) : null,
    }
  },
}
