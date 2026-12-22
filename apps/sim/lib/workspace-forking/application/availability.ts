import { defineForkUseCase } from '@/lib/workspace-forking/application/authorized-fork-use-case'
import { forkOperations } from '@/lib/workspace-forking/application/operations'
import { isForkingAvailableForWorkspace } from '@/lib/workspace-forking/authz'

interface WorkspaceInput {
  workspaceId: string
}

export const getWorkspaceForkAvailability = defineForkUseCase({
  operation: forkOperations.discover,
  availability: true,
  execute: async ({
    context,
    input: _input,
  }: {
    context: { workspace: { organizationId: string | null }; userId: string }
    input: WorkspaceInput
  }) => ({
    available: await isForkingAvailableForWorkspace(context.workspace.organizationId),
  }),
})
