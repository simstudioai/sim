import { v2GetWorkspaceBudgetContract } from '@/lib/api/contracts/v2/organization-usage'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { presentWorkspaceBudget } from '@/lib/api/server/routes/workspace-budgets'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import {
  getWorkspaceBudget,
  requireHostedWorkspaceBudgets,
} from '@/lib/billing/application/workspace-budgets/use-cases'
import { v2WorkspaceErrorPolicies } from '@/lib/workspaces/api/route-policies'

export const GET = defineV2JsonRoute({
  contract: v2GetWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.readForWorkspace,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: v2WorkspaceErrorPolicies.concealWorkspaceAuthorization,
  mapInput: ({ params }) => params,
  useCase: getWorkspaceBudget,
  present: (budget) => ({ data: presentWorkspaceBudget(budget) }),
})
