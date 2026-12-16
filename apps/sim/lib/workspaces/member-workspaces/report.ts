import type { RetiredWorkspaceReportKind } from '@/lib/api/contracts/v2/retired-workspaces'
import type { CursorKey, ListSortOrder } from '@/lib/api/list-query'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import {
  countRetiredWorkspaceItems,
  findRetiredWorkspaceSummary,
  listRetiredWorkspaceItems,
} from '@/lib/workspaces/retirement/report'

interface RetiredWorkspaceInput {
  organizationId: string
  workspaceId: string
}

/**
 * What a departed member's retired workspace holds, counted by kind, for the administrators who
 * decide what to keep before it is deleted. Not found unless the workspace is retired, in this
 * organization, and not yet deleted.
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
    input,
  }: {
    input: RetiredWorkspaceInput & {
      kind: RetiredWorkspaceReportKind
      sortOrder: ListSortOrder
      limit: number
      cursorKeys?: CursorKey[]
    }
  }) {
    const workspace = await findRetiredWorkspaceSummary(input.organizationId, input.workspaceId)
    return listRetiredWorkspaceItems({
      workspaceId: workspace.id,
      deletesAt: workspace.deletesAt,
      kind: input.kind,
      sortOrder: input.sortOrder,
      limit: input.limit,
      cursorKeys: input.cursorKeys,
    })
  },
})
