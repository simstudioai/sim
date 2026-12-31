import {
  v2ClearOrganizationWorkspaceBudgetContract,
  v2GetOrganizationWorkspaceBudgetContract,
  v2SetOrganizationWorkspaceBudgetContract,
} from '@/lib/api/contracts/v2/organization-usage'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { presentWorkspaceBudget } from '@/lib/api/server/routes/workspace-budgets'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import {
  clearOrganizationWorkspaceBudget,
  getOrganizationWorkspaceBudget,
  requireHostedWorkspaceBudgets,
  setOrganizationWorkspaceBudget,
} from '@/lib/billing/application/workspace-budgets/use-cases'

export const GET = defineV2JsonRoute({
  contract: v2GetOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.read,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getOrganizationWorkspaceBudget,
  present: (budget) => ({ data: presentWorkspaceBudget(budget) }),
})

export const PUT = defineV2JsonRoute({
  contract: v2SetOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.update,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: setOrganizationWorkspaceBudget,
  present: (budget) => ({ data: presentWorkspaceBudget(budget) }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2ClearOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.update,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: clearOrganizationWorkspaceBudget,
  present: (budget) => ({ data: presentWorkspaceBudget(budget) }),
})
