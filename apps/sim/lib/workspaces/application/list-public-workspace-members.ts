import { resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { workspaceOperations } from '@/lib/workspaces/application/operations'
import { canViewInheritedAdmins } from '@/lib/workspaces/permissions/viewer'
import {
  queryPublicWorkspaceMembers,
  type WorkspaceMemberPage,
} from '@/lib/workspaces/public-queries'

export interface ListPublicWorkspaceMembersInput {
  workspaceId: string
  limit: number
  afterEmail?: string
}

export interface ListPublicWorkspaceMembersResult {
  page: WorkspaceMemberPage
}

export const listPublicWorkspaceMembers = defineAuthorizedWorkspaceUseCase({
  operation: workspaceOperations.listPublicMembers,
  resolveContext: async ({ input }: { input: ListPublicWorkspaceMembersInput }) => {
    const context = await loadActiveWorkspaceApplicationContext(input.workspaceId)
    if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
    return context
  },
  authorizationOptions: { delegation: { audience: 'sim:workspaces', isWithinScope: () => true } },
  execute: async ({ principal, input, context }): Promise<ListPublicWorkspaceMembersResult> => {
    const page = await queryPublicWorkspaceMembers(context.workspaceId, {
      limit: input.limit,
      afterEmail: input.afterEmail,
      includeInheritedAdmins: await canViewInheritedAdmins(
        context.workspaceOrganizationId,
        resolvePrincipalSubjectUserId(principal)
      ),
    })
    if (!page) throw new OrchestrationError('not_found', 'Workspace not found')
    return { page }
  },
})
