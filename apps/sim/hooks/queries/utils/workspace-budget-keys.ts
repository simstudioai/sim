/**
 * Query keys for workspace credit budgets. Each budget is read through two surfaces, the
 * organization admin's and the workspace member's, so a write invalidates the `details` prefix.
 */
export const workspaceBudgetKeys = {
  all: ['workspace-budgets'] as const,
  details: () => [...workspaceBudgetKeys.all, 'detail'] as const,
  organization: (organizationId: string, workspaceId: string) =>
    [...workspaceBudgetKeys.details(), 'organization', organizationId, workspaceId] as const,
  workspace: (workspaceId: string) =>
    [...workspaceBudgetKeys.details(), 'workspace', workspaceId] as const,
}
