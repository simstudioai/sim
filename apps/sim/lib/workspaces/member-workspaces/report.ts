import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import {
  countRetiredWorkspaceItems,
  findRetiredWorkspaceSummary,
  type ListRetiredWorkspaceItemsInput,
  listRetiredWorkspaceItems,
} from '@/lib/workspaces/retirement/report'

interface RetiredWorkspaceInput {
  organizationId: string
  workspaceId: string
}

/**
 * What a departed member's retired workspace holds, counted by kind, for the administrators who
 * decide what to keep before it is deleted. Still answers
 * once it is deleted, from the record. Not found unless it is retired and in this organization.
 */
export const readRetiredWorkspaceReport = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.readReport,
  async execute({ input }: { input: RetiredWorkspaceInput }) {
    const workspace = await findRetiredWorkspaceSummary(input.organizationId, input.workspaceId)
    return { workspace, counts: await countRetiredWorkspaceItems(workspace.id) }
  },
})

/** One page of one kind of item a retired workspace holds, in name order. */
export const listRetiredWorkspaceReportItems = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.readReport,
  async execute({
    input: { organizationId, workspaceId, ...list },
  }: {
    input: RetiredWorkspaceInput & Omit<ListRetiredWorkspaceItemsInput, 'workspace'>
  }) {
    const workspace = await findRetiredWorkspaceSummary(organizationId, workspaceId)
    return listRetiredWorkspaceItems({ workspace, ...list })
  },
})
