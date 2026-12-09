import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { isBillingEnabled, isForkingEnabled } from '@/lib/core/config/env-flags'
import { HttpError } from '@/lib/core/utils/http-error'
import { checkWorkspaceAccess, type WorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'
import { getWorkspaceCreationPolicy, type WorkspaceCreationPolicy } from '@/lib/workspaces/policy'
import { type ForkEdge, resolveForkEdge } from '@/ee/workspace-forking/lib/lineage/lineage'

/**
 * Gate shared by every fork/promote route. The deployment/entitlement gate is
 * unchanged: on Sim Cloud the gate is the Enterprise plan; on self-hosted it's
 * `FORKING_ENABLED`, which 404s when unset so a newer image doesn't silently expose
 * forking. Mirrors the data-drains gate - this repo gates EE features by plan + env
 * flag, not by directory.
 *
 */
export async function assertForkingEnabled(organizationId: string | null): Promise<void> {
  if (!isBillingEnabled && !isForkingEnabled) {
    throw new ForkError('Workspace forking is not enabled on this deployment', 404)
  }
  if (isBillingEnabled) {
    const hasEnterprise = organizationId
      ? await isOrganizationOnEnterprisePlan(organizationId)
      : false
    if (!hasEnterprise) {
      throw new ForbiddenOperationError(
        'ENTERPRISE_PLAN_REQUIRED',
        'Workspace forking is available on Enterprise plans only'
      )
    }
  }
}

/**
 * Non-throwing availability verdict of the exact {@link assertForkingEnabled} gate
 * (env/plan), for surfaces that show/hide fork UI. The
 * availability route serves this to the client so tab visibility can never drift
 * from what the fork routes actually enforce.
 */
export async function isForkingAvailableForWorkspace(
  organizationId: string | null
): Promise<boolean> {
  try {
    await assertForkingEnabled(organizationId)
    return true
  } catch {
    return false
  }
}

/**
 * Domain error for fork/promote operations. Carries a concrete `statusCode` so
 * `withRouteHandler` maps it to the right HTTP status and forwards the
 * client-safe `message`.
 */
export class ForkError extends HttpError {
  readonly statusCode: number

  constructor(message: string, statusCode = 400) {
    super(message)
    this.name = 'ForkError'
    this.statusCode = statusCode
  }
}

async function requireWorkspace(
  workspaceId: string,
  userId: string
): Promise<{ workspace: WorkspaceWithOwner; canAdmin: boolean }> {
  const access = await checkWorkspaceAccess(workspaceId, userId)
  if (!access.exists || !access.workspace) {
    throw new ForkError('Workspace not found', 404)
  }
  await assertForkingEnabled(access.workspace.organizationId)
  return { workspace: access.workspace, canAdmin: access.canAdmin }
}

/** Require admin access; returns the (active) workspace. */
export async function assertWorkspaceAdminAccess(
  workspaceId: string,
  userId: string
): Promise<WorkspaceWithOwner> {
  const { workspace, canAdmin } = await requireWorkspace(workspaceId, userId)
  if (!canAdmin) {
    throw new ForkError('Admin access is required for this workspace', 403)
  }
  return workspace
}
