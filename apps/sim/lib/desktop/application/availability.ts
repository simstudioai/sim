import type { Principal } from '@sim/auth/principal'
import { defineAuthorizedWorkspaceUseCase, defineWorkspaceOperation } from '@/lib/core/application'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { capabilityDeniedBy } from '@/lib/permission-groups/capabilities'
import { resolvePermissionGroupConfig } from '@/lib/permission-groups/config-scope.server'
import type { PermissionGroupConfig } from '@/lib/permission-groups/fields'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/** The chat whose permission group applies: exactly one of a workspace or an organization. */
type DesktopChatOwner = { workspaceId: string } | { organizationId: string }

/** The owner whose permission group governs a chat: its organization first, else its workspace. */
export function desktopChatOwner(chat: {
  organizationId?: string | null
  workspaceId?: string | null
}): DesktopChatOwner | null {
  if (chat.organizationId) return { organizationId: chat.organizationId }
  if (chat.workspaceId) return { workspaceId: chat.workspaceId }
  return null
}

/** Which desktop tools the chat owner's permission group leaves available. */
interface DesktopChatAvailability {
  computerUse: boolean
  savedLoginSignIn: boolean
}

/** permission-group-exempt: reports which desktop capabilities are withheld instead of refusing; actions declare them. */
const workspaceAvailabilityOperation = defineWorkspaceOperation({
  id: 'desktop.availability',
  minimumRole: 'read',
  workspaceApiKey: 'deny',
  capability: 'none',
  principalKinds: ['session'],
})

/** permission-group-exempt: reports which desktop capabilities are withheld instead of refusing; actions declare them. */
const organizationAvailabilityOperation = defineOrganizationOperation({
  id: 'desktop.availability',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session'],
})

/** Both answers from one permission-group config, so a chat turn reads the group once. */
function availabilityUnder(config: PermissionGroupConfig | null): DesktopChatAvailability {
  return {
    // permission-group-enforced: computer_use.use — an availability read answers false rather than 403
    computerUse: !capabilityDeniedBy('computer_use.use', config),
    // permission-group-enforced: browser.saved_logins — the chat request omits the tool rather than 403
    savedLoginSignIn: !capabilityDeniedBy('browser.saved_logins', config),
  }
}

/** What the permission group governing this workspace lets its chats do on the desktop. */
export const workspaceDesktopAvailability = defineAuthorizedWorkspaceUseCase({
  operation: workspaceAvailabilityOperation,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ principal, input, context }) =>
    availabilityUnder(
      await resolvePermissionGroupConfig(
        principal.userId,
        input.workspaceId,
        context.workspaceOrganizationId
      )
    ),
})

/**
 * What the member's account-level access in this organization (its default permission group,
 * plus their grants that apply everywhere) lets their chats do on the desktop.
 */
export const organizationDesktopAvailability = defineAuthorizedOrganizationUseCase({
  operation: organizationAvailabilityOperation,
  execute: async ({
    input,
    context,
  }: {
    input: { organizationId: string }
    context: { userId: string }
  }) =>
    availabilityUnder(
      await getUserPermissionConfigForOrganization(input.organizationId, context.userId)
    ),
})

/**
 * What the chat owner's access allows on the desktop: an organization chat follows their
 * account-level access, a workspace chat the group governing that workspace plus their grants
 * there. Only the agent tools are governed here; saving a login and the user's own account list
 * stay on the device, where an organization needs device management to turn them off.
 */
export function desktopAvailabilityFor(
  principal: Principal,
  owner: DesktopChatOwner
): Promise<DesktopChatAvailability> {
  return 'organizationId' in owner
    ? organizationDesktopAvailability.execute({ principal, input: owner })
    : workspaceDesktopAvailability.execute({ principal, input: owner })
}

/**
 * Whether a call to the agent's saved-login tool in this chat may run: the
 * same decision that offers the tool, made again when the desktop claims the
 * call, so a call offered before an administrator withheld it never runs. A
 * chat with neither an organization nor a workspace is refused.
 */
export async function isSavedLoginSignInAllowedForChat(
  principal: Principal | undefined,
  chat: { organizationId?: string | null; workspaceId?: string | null }
): Promise<boolean> {
  const owner = desktopChatOwner(chat)
  return Boolean(
    principal && owner && (await desktopAvailabilityFor(principal, owner)).savedLoginSignIn
  )
}
