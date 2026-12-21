import type { InvitationStatus } from '@sim/db/schema'
import { isOrgAdminRole } from '@sim/platform-authz/workspace'
import type { KeysetPage } from '@/lib/api/list-query'
import {
  getOrganizationSeatAnalytics,
  getOrganizationSeatInfo,
} from '@/lib/billing/validation/seat-management'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { requireOAuthOperationScope } from '@/lib/core/application/oauth-authorization'
import type { OperationUseCase } from '@/lib/core/application/operation'
import {
  authorizeOrganizationOperation,
  type OrganizationMembershipContext,
} from '@/lib/core/application/organization-authorization'
import { PrincipalKindAuthorizationError } from '@/lib/core/application/workspace-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resolveKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { organizationOperations } from '@/lib/organizations/application/operations'
import {
  type OrganizationChatAccess,
  projectOrganizationChatAccess,
} from '@/lib/organizations/chat-access'
import {
  type OrganizationMemberPageInput,
  readOrganizationMemberPage,
} from '@/lib/organizations/member-queries'
import {
  listOrganizationInvitationRecords,
  listOrganizationInvitationWorkspaceRecords,
  listOrganizationRecordsForUser,
  listOrganizationWorkspaceRecords,
  organizationCursorKeys,
  type OrganizationInvitationSortBy,
  type OrganizationListOptions,
  type OrganizationSortBy,
  type OrganizationWorkspaceFilters,
  type OrganizationWorkspaceListSortBy,
  type OrganizationWorkspaceSortBy,
  requireOrganizationInvitationRecord,
  requireOrganizationRecord,
} from '@/lib/organizations/queries'
import { refuseCapability } from '@/lib/permission-groups/capabilities'
import { isOrganizationCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { getUserPermissionConfigForOrganization } from '@/lib/permission-groups/resolve.server'
import { withWorkspaceActivity, type WorkspaceActivity } from '@/lib/workspaces/inactivity'

type OrganizationWorkspaceRecord = Awaited<
  ReturnType<typeof listOrganizationWorkspaceRecords>
>['data'][number]

export interface OrganizationInput {
  organizationId: string
}
export interface OrganizationInvitationInput extends OrganizationInput {
  invitationId: string
}

export const listOrganizations: OperationUseCase<
  typeof organizationOperations.list,
  OrganizationListOptions<OrganizationSortBy>,
  Awaited<ReturnType<typeof listOrganizationRecordsForUser>>
> = {
  operation: organizationOperations.list,
  async execute({ principal, input }) {
    if (
      principal.kind !== 'session' &&
      principal.kind !== 'personal_api_key' &&
      principal.kind !== 'oauth_access_token'
    )
      throw new PrincipalKindAuthorizationError(principal.kind, organizationOperations.list.id)
    requireOAuthOperationScope(principal, organizationOperations.list)
    const data: Awaited<ReturnType<typeof listOrganizationRecordsForUser>>['data'] = []
    let cursorKeys = input.cursorKeys
    do {
      const page = await listOrganizationRecordsForUser(principal.userId, { ...input, cursorKeys })
      for (const row of page.data) {
        try {
          const context = await authorizeOrganizationOperation(
            principal,
            organizationOperations.list,
            { organizationId: row.id }
          )
          data.push({ ...row, role: context.role })
          if (data.length > input.limit) {
            return {
              data: data.slice(0, input.limit),
              nextCursorKeys: organizationCursorKeys(data[input.limit - 1]!, input.sortBy),
            }
          }
        } catch (error) {
          if (
            !(error instanceof OrchestrationError) ||
            (error.code !== 'forbidden' && error.code !== 'not_found')
          )
            throw error
        }
      }
      cursorKeys = page.nextCursorKeys ?? undefined
    } while (cursorKeys)
    return { data, nextCursorKeys: null }
  },
}

export const getOrganization = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.read,
  async execute({
    input,
    context,
  }: OrganizationUseCaseContext<
    OrganizationInput & { includeSeats?: boolean; includeChatAccess?: boolean }
  >) {
    const organization = await requireOrganizationRecord(context.organizationId)
    const hasAdminAccess = isOrgAdminRole(context.role)
    const seats = input.includeSeats ? await getOrganizationSeatInfo(context.organizationId) : null
    const seatAnalytics =
      input.includeSeats && hasAdminAccess
        ? await getOrganizationSeatAnalytics(context.organizationId)
        : null
    let chatAccess: OrganizationChatAccess | undefined
    if (input.includeChatAccess) {
      const [config, searchAccess] = await Promise.all([
        getUserPermissionConfigForOrganization(
          context.organizationId,
          context.grants ? context.userId : null
        ),
        resolveKnowledgeAccessAvailability({ organizationId: context.organizationId }),
      ])
      chatAccess = projectOrganizationChatAccess({
        role: context.role,
        seatClass: context.seatClass,
        config,
        searchAccess,
      })
    }
    return {
      ...organization,
      role: context.role,
      hasAdminAccess,
      ...(seats ? { seats } : {}),
      ...(seatAnalytics ? { seatAnalytics } : {}),
      ...(chatAccess ? { chatAccess } : {}),
    }
  },
})

/** permission-group-enforced: organization.member_directory — administrators retain their member-management surface. */
export async function requireOrganizationMemberDirectory(
  membership: Pick<OrganizationMembershipContext, 'organizationId' | 'userId' | 'role' | 'grants'>
) {
  if (
    !isOrgAdminRole(membership.role) &&
    (await isOrganizationCapabilityWithheld(
      membership.organizationId,
      membership.grants ? membership.userId : null,
      'organization.member_directory'
    ))
  )
    refuseCapability('organization.member_directory')
}

/**
 * An organization key reads the directory because an administrator granted it
 * `org-members:read`, so the member-directory restriction for ordinary members
 * does not apply to it. It is not an administrator, so it never reads usage.
 */
export const listOrganizationMembers = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.listMembers,
  authorizeResource: ({ context }) =>
    'role' in context ? requireOrganizationMemberDirectory(context) : undefined,
  async execute({
    input,
    context,
  }: {
    input: OrganizationInput & OrganizationMemberPageInput
    context: { role: string } | { organizationId: string }
  }) {
    const role = 'role' in context ? context.role : null
    const hasAdminAccess = role !== null && isOrgAdminRole(role)
    const page = await readOrganizationMemberPage(input.organizationId, {
      ...input,
      includeUsage: Boolean(input.includeUsage && hasAdminAccess),
    })
    return { ...page, userRole: role, hasAdminAccess }
  },
})

/**
 * A page of the organization's workspaces. The inactive ones also carry their activity, so an
 * administrator can see who owns each one and how long it has gone unused before archiving it.
 */
export const listOrganizationWorkspaces = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.listWorkspaces,
  async execute({
    input,
  }: {
    input: OrganizationInput &
      OrganizationListOptions<OrganizationWorkspaceListSortBy> &
      OrganizationWorkspaceFilters
  }): Promise<KeysetPage<OrganizationWorkspaceRecord & { activity?: WorkspaceActivity | null }>> {
    const page = await listOrganizationWorkspaceRecords(input.organizationId, input)
    if (input.activity !== 'inactive') return page
    return { ...page, data: await withWorkspaceActivity(page.data) }
  },
})

export const listOrganizationInvitations = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.listInvitations,
  execute: ({
    input,
  }: {
    input: OrganizationInput &
      OrganizationListOptions<OrganizationInvitationSortBy> & { status?: InvitationStatus }
  }) => listOrganizationInvitationRecords(input.organizationId, input),
})

export const getOrganizationInvitation = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.readInvitation,
  execute: ({ input }: { input: OrganizationInvitationInput }) =>
    requireOrganizationInvitationRecord(input.organizationId, input.invitationId),
})

export const listOrganizationInvitationWorkspaces = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.listInvitationWorkspaces,
  async execute({
    input,
  }: {
    input: OrganizationInvitationInput & OrganizationListOptions<OrganizationWorkspaceSortBy>
  }) {
    await requireOrganizationInvitationRecord(input.organizationId, input.invitationId)
    return listOrganizationInvitationWorkspaceRecords(
      input.organizationId,
      input.invitationId,
      input
    )
  },
})
