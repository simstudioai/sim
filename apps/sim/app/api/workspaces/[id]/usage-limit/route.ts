import { getWorkspaceBudgetContract } from '@/lib/api/contracts/workspace-budgets'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { presentWorkspaceBudget } from '@/lib/api/server/routes/workspace-budgets'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import {
  getWorkspaceBudget,
  requireHostedWorkspaceBudgets,
} from '@/lib/billing/application/workspace-budgets/use-cases'
import { internalWorkspaceErrorPolicies } from '@/lib/workspaces/api/route-policies'

export const GET = defineInternalJsonRoute({
  contract: getWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.readForWorkspace,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated workspace member read of one budget row and one usage sum.',
  }),
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: internalWorkspaceErrorPolicies.concealWorkspaceAuthorization,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: getWorkspaceBudget,
  present: (budget) => ({ success: true, data: presentWorkspaceBudget(budget) }),
})
