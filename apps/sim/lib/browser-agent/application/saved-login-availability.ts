import type { Principal } from '@sim/auth/principal'
import { defineAuthorizedWorkspaceUseCase, defineWorkspaceOperation } from '@/lib/core/application'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  isOrganizationCapabilityWithheld,
  isWorkspaceCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/** permission-group-exempt: reports whether browser.saved_logins is withheld; the chat request leaves the tool out. */
const workspaceSavedLoginOperation = defineWorkspaceOperation({
  id: 'desktop.browser_saved_logins.availability',
  minimumRole: 'read',
  workspaceApiKey: 'deny',
  capability: 'none',
  principalKinds: ['session'],
})

/** permission-group-exempt: reports whether browser.saved_logins is withheld; the chat request leaves the tool out. */
const organizationSavedLoginOperation = defineOrganizationOperation({
  id: 'desktop.browser_saved_logins.availability',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session'],
})

/** Whether the permission group governing this workspace lets its chats sign in with saved logins. */
const workspaceSavedLoginAvailability = defineAuthorizedWorkspaceUseCase({
  operation: workspaceSavedLoginOperation,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ principal, input, context }) =>
    // permission-group-enforced: browser.saved_logins — the chat request omits the tool rather than 403
    !(await isWorkspaceCapabilityWithheld(
      principal.userId,
      input.workspaceId,
      'browser.saved_logins',
      context.workspaceOrganizationId
    )),
})

/** Whether the member's account-level access in this organization lets their chats sign in with saved logins. */
const organizationSavedLoginAvailability = defineAuthorizedOrganizationUseCase({
  operation: organizationSavedLoginOperation,
  execute: async ({
    input,
    context,
  }: {
    input: { organizationId: string }
    context: { userId: string }
  }) =>
    // permission-group-enforced: browser.saved_logins — the chat request omits the tool rather than 403
    !(await isOrganizationCapabilityWithheld(
      input.organizationId,
      context.userId,
      'browser.saved_logins'
    )),
})

/**
 * Whether the chat owner's access allows the agent to sign in with saved
 * browser logins: an organization chat follows their account-level access, a
 * workspace chat the group governing that workspace. Only the agent tool is
 * governed here; saving a login and the user's own account list stay on the
 * device, where an organization needs device management to turn them off.
 */
export function isSavedLoginSignInAvailableFor(
  principal: Principal,
  owner: { workspaceId: string } | { organizationId: string }
): Promise<boolean> {
  return 'organizationId' in owner
    ? organizationSavedLoginAvailability.execute({ principal, input: owner })
    : workspaceSavedLoginAvailability.execute({ principal, input: owner })
}

/**
 * Whether a call to the agent's saved-login tool in this chat may run: the
 * same decision that offers the tool, made again when the desktop claims the
 * call, so a call offered before an administrator withheld it never runs. A
 * chat with neither an organization nor a workspace is refused.
 */
export function isSavedLoginSignInAllowedForChat(
  principal: Principal | undefined,
  chat: { organizationId?: string | null; workspaceId?: string | null }
): Promise<boolean> {
  if (!principal) return Promise.resolve(false)
  if (chat.organizationId)
    return isSavedLoginSignInAvailableFor(principal, { organizationId: chat.organizationId })
  if (chat.workspaceId)
    return isSavedLoginSignInAvailableFor(principal, { workspaceId: chat.workspaceId })
  return Promise.resolve(false)
}
