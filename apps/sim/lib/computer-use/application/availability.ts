import type { Principal } from '@sim/auth/principal'
import { defineAuthorizedWorkspaceUseCase, defineWorkspaceOperation } from '@/lib/core/application'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  isOrganizationCapabilityWithheld,
  isWorkspaceCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/** permission-group-exempt: reports whether computer_use.use is withheld instead of refusing; actions declare it. */
const workspaceAvailabilityOperation = defineWorkspaceOperation({
  id: 'desktop.computer.availability',
  minimumRole: 'read',
  workspaceApiKey: 'deny',
  capability: 'none',
  principalKinds: ['session'],
})

/** permission-group-exempt: reports whether computer_use.use is withheld instead of refusing; actions declare it. */
const organizationAvailabilityOperation = defineOrganizationOperation({
  id: 'desktop.computer.availability',
  minimumRole: 'member',
  capability: 'none',
  principalKinds: ['session'],
})

/** Whether the permission group governing this workspace lets its chats use computer use. */
export const workspaceComputerUseAvailability = defineAuthorizedWorkspaceUseCase({
  operation: workspaceAvailabilityOperation,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ principal, input, context }) =>
    // permission-group-enforced: computer_use.use — an availability read answers false rather than 403
    !(await isWorkspaceCapabilityWithheld(
      principal.userId,
      input.workspaceId,
      'computer_use.use',
      context.workspaceOrganizationId
    )),
})

/**
 * Whether the member's account-level access in this organization (its default permission group,
 * plus their grants that apply everywhere) lets their chats use computer use.
 */
export const organizationComputerUseAvailability = defineAuthorizedOrganizationUseCase({
  operation: organizationAvailabilityOperation,
  execute: async ({
    input,
    context,
  }: {
    input: { organizationId: string }
    context: { userId: string }
  }) =>
    // permission-group-enforced: computer_use.use — an availability read answers false rather than 403
    !(await isOrganizationCapabilityWithheld(
      input.organizationId,
      context.userId,
      'computer_use.use'
    )),
})

/** The chat whose permission group applies: exactly one of a workspace or an organization. */
type ComputerUseOwner = { workspaceId: string } | { organizationId: string }

/**
 * Whether the chat owner's access allows computer use: an organization chat follows their
 * account-level access (the default group plus grants that apply everywhere), a workspace chat
 * the group governing that workspace plus their grants there.
 */
export function isComputerUseAvailableFor(
  principal: Principal,
  owner: ComputerUseOwner
): Promise<boolean> {
  return 'organizationId' in owner
    ? organizationComputerUseAvailability.execute({ principal, input: owner })
    : workspaceComputerUseAvailability.execute({ principal, input: owner })
}
