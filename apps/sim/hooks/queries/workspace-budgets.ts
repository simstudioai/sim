import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  clearOrganizationWorkspaceBudgetContract,
  getOrganizationWorkspaceBudgetContract,
  getWorkspaceBudgetContract,
  type OrganizationWorkspaceBudgetData,
  setOrganizationWorkspaceBudgetContract,
  type WorkspaceBudgetData,
} from '@/lib/api/contracts/workspace-budgets'
import { invalidateWorkspaceUsage } from '@/hooks/queries/utils/invalidate-usage'
import { workspaceBudgetKeys } from '@/hooks/queries/utils/workspace-budget-keys'

/** Also the poll interval while a budget view is open, as the organization summary does, so other members' usage shows. */
const WORKSPACE_BUDGET_STALE_TIME = 30 * 1000

/** Null for a workspace that cannot have a budget: deleted, or no longer the organization's. */
async function fetchOrganizationWorkspaceBudget(
  organizationId: string,
  workspaceId: string,
  signal?: AbortSignal
): Promise<OrganizationWorkspaceBudgetData | null> {
  try {
    const response = await requestJson(getOrganizationWorkspaceBudgetContract, {
      params: { id: organizationId, workspaceId },
      signal,
    })
    return response.data
  } catch (error) {
    if (isApiClientError(error) && error.status === 404) return null
    throw error
  }
}

async function fetchWorkspaceBudget(
  workspaceId: string,
  signal?: AbortSignal
): Promise<WorkspaceBudgetData> {
  const response = await requestJson(getWorkspaceBudgetContract, {
    params: { id: workspaceId },
    signal,
  })
  return response.data
}

/**
 * A workspace's credit budget as its organization's admins manage it. `forEditing` refetches on
 * every mount and never on window focus, since the budget modal seeds an editable draft from it.
 */
export function useOrganizationWorkspaceBudget(
  organizationId: string,
  workspaceId: string,
  options: { forEditing?: boolean } = {}
) {
  return useQuery({
    queryKey: workspaceBudgetKeys.organization(organizationId, workspaceId),
    queryFn: ({ signal }) => fetchOrganizationWorkspaceBudget(organizationId, workspaceId, signal),
    enabled: Boolean(organizationId && workspaceId),
    staleTime: WORKSPACE_BUDGET_STALE_TIME,
    refetchInterval: WORKSPACE_BUDGET_STALE_TIME,
    refetchOnMount: options.forEditing ? 'always' : true,
    refetchOnWindowFocus: !options.forEditing,
  })
}

/** The credit budget a workspace's own members see. */
export function useWorkspaceBudget(workspaceId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: workspaceBudgetKeys.workspace(workspaceId),
    queryFn: ({ signal }) => fetchWorkspaceBudget(workspaceId, signal),
    enabled: Boolean(workspaceId) && (options.enabled ?? true),
    staleTime: WORKSPACE_BUDGET_STALE_TIME,
    refetchInterval: WORKSPACE_BUDGET_STALE_TIME,
  })
}

interface UpdateWorkspaceBudgetParams {
  organizationId: string
  workspaceId: string
  /** Whole credits per month, or null to remove the budget. */
  creditLimit: number | null
}

/**
 * Sets or removes a workspace's credit budget. Both budget views refetch, and so do the workspace
 * usage gates, since the budget decides whether the workspace's runs are admitted.
 */
export function useUpdateWorkspaceBudget() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: ({ organizationId, workspaceId, creditLimit }: UpdateWorkspaceBudgetParams) => {
      const params = { id: organizationId, workspaceId }
      return creditLimit === null
        ? requestJson(clearOrganizationWorkspaceBudgetContract, { params })
        : requestJson(setOrganizationWorkspaceBudgetContract, { params, body: { creditLimit } })
    },
    onSuccess: () => invalidateWorkspaceUsage(queryClient),
  })
}
