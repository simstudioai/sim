import type { ApiKeyAccess } from '@sim/auth/principal'
import { generalPersonalKeyRefusal } from '@/lib/api-key/application/personal-key-scopes'
import type { CliAuthScope } from '@/lib/api/contracts/cli-auth'
import { capabilityRefusal } from '@/lib/permission-groups/capability-assertions'
import { isCapabilityWithheldForUser } from '@/lib/permission-groups/user-scope.server'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

/** A CLI handoff as the browser approved it: who, and what key it redeems for. */
export interface CliHandoff {
  userId: string
  scope: CliAuthScope
  /** Platform scope only: the workspace the person picked. */
  workspaceId: string | null
  /** Whether the key is bound to `workspaceId`, which makes it a workspace API key. */
  workspaceBound: boolean
  access: ApiKeyAccess
}

/** Names the sign-in in the audit entry for an admin exemption. */
const ATTEMPT = 'cli.sign_in'

export interface CliHandoffRefusal {
  status: 403 | 404
  error: string
}

/**
 * Why `userId` may not have the key this CLI handoff redeems for, or `null`
 * when they may: membership of the workspace it names, admin rights for a key
 * bound to it, CLI access, and the right to mint that key.
 *
 * The approve route asks while the person is present, and the poll asks again
 * just before it mints, so a role or permission group changed after approval
 * stops the key instead of minting it from the stored consent. The approval
 * mints nothing, so only the poll's check records an admin exemption it lets
 * through.
 *
 * permission-group-enforced: cli.use, api_keys.manage — a device-auth handoff owns no workspace resource for the authorization funnel to authorize.
 */
export async function cliHandoffRefusal(handoff: CliHandoff): Promise<CliHandoffRefusal | null> {
  const { userId, workspaceId, workspaceBound } = handoff
  if (workspaceId) {
    const permission = await getUserEntityPermissions(userId, 'workspace', workspaceId)
    /**
     * Reading the workspace at all requires membership. Without this, the
     * terminal could be handed the id of a workspace the approver cannot see:
     * harmless for the key, but it would silently become the profile default and
     * every later command would 403 with no explanation.
     */
    if (!permission) return { status: 404, error: 'Workspace not found' }
    /**
     * Minting a workspace key is an admin action wherever else it is offered;
     * the terminal is not a lower bar. Refused outright rather than downgraded to
     * a personal key, so the CLI never stores a different credential than the
     * browser said it would.
     */
    if (workspaceBound && permission !== 'admin') {
      return {
        status: 403,
        error: 'Workspace admin permission is required to issue a workspace API key',
      }
    }
  }

  /** A personal-scope login names no workspace, so the organization's default group decides. */
  if (
    await isCapabilityWithheldForUser(userId, 'cli.use', {
      grants: true,
      workspaceId: workspaceId ?? undefined,
      attempt: ATTEMPT,
    })
  ) {
    return { status: 403, error: capabilityRefusal('cli.use') }
  }

  /**
   * Only the platform scope redeems for a Sim API key; a copilot key is not one,
   * so `cli.use` is its whole gate.
   */
  if (handoff.scope !== 'platform') return null
  const mintWithheld =
    workspaceBound && workspaceId
      ? await isCapabilityWithheldForUser(userId, 'api_keys.manage', {
          grants: true,
          workspaceId,
          attempt: ATTEMPT,
        })
      : (await generalPersonalKeyRefusal(userId, handoff.access, ATTEMPT)) !== null
  return mintWithheld ? { status: 403, error: capabilityRefusal('api_keys.manage') } : null
}
