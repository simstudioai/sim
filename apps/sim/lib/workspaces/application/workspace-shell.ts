import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { getViewerOrganizationId } from '@/lib/organizations/membership-read'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

const workspaceShellOperations = {
  // permission-group-exempt: names the organization whose navigation frames a workspace the viewer can already read; it discloses only an organization they belong to
  read: defineWorkspaceOperation({
    id: 'workspaces.shell.read',
    minimumRole: 'read',
    workspaceApiKey: 'deny',
    capability: 'none',
    principalKinds: ['session'],
  }),
} as const

interface ReadWorkspaceShellInput {
  workspaceId: string
}

export interface WorkspaceShell {
  /** The organization the workspace's pages render in: the viewer's; `null` when they have none. */
  organizationId: string | null
}

/**
 * Which organization's shell a workspace the viewer can read opens in: the viewer's own
 * ({@link getViewerOrganizationId}), whatever organization the workspace belongs to. Billing and
 * permissions stay the workspace's own.
 *
 * Read-only: a viewer in no organization gets `null`, and the caller decides whether to provision
 * one (`ensureViewerOrganization`). A workspace the viewer cannot read is refused (not found or
 * forbidden; see {@link isWorkspaceShellRefusal}), so its organization never shows.
 */
export const readWorkspaceShell = defineAuthorizedWorkspaceUseCase({
  operation: workspaceShellOperations.read,
  resolveContext: ({ input }: { input: ReadWorkspaceShellInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: async ({ principal }): Promise<WorkspaceShell> => ({
    organizationId: await getViewerOrganizationId(principal.userId),
  }),
})

/** A refusal of {@link readWorkspaceShell}: the viewer cannot open the workspace, or it is gone. */
export function isWorkspaceShellRefusal(error: unknown): boolean {
  return (
    error instanceof OrchestrationError &&
    (error.code === 'not_found' || error.code === 'forbidden')
  )
}
