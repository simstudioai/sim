import {
  clearOrganizationWorkspaceBudgetContract,
  getOrganizationWorkspaceBudgetContract,
  setOrganizationWorkspaceBudgetContract,
} from '@/lib/api/contracts/workspace-budgets'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalMemberUsageLimitErrorPolicy } from '@/lib/api/server/routes/member-usage-limits'
import { presentWorkspaceBudget } from '@/lib/api/server/routes/workspace-budgets'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import {
  clearOrganizationWorkspaceBudget,
  getOrganizationWorkspaceBudget,
  requireHostedWorkspaceBudgets,
  setOrganizationWorkspaceBudget,
} from '@/lib/billing/application/workspace-budgets/use-cases'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.read,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated organization admin read, like the member credit limit read.',
  }),
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: internalMemberUsageLimitErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, workspaceId: params.workspaceId }),
  useCase: getOrganizationWorkspaceBudget,
  present: (budget) => ({
    success: true,
    data: { ...presentWorkspaceBudget(budget), teamWorkspace: budget.teamWorkspace },
  }),
})

export const PUT = defineInternalJsonRoute({
  contract: setOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.update,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated organization admin mutation, like the member credit limit update.',
  }),
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: internalMemberUsageLimitErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    workspaceId: params.workspaceId,
    creditLimit: body.creditLimit,
  }),
  useCase: setOrganizationWorkspaceBudget,
  present: (budget) => ({ success: true, data: presentWorkspaceBudget(budget) }),
})

export const DELETE = defineInternalJsonRoute({
  contract: clearOrganizationWorkspaceBudgetContract,
  operation: workspaceBudgetOperations.update,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'An authenticated organization admin mutation, like the member credit limit update.',
  }),
  beforeParse: requireHostedWorkspaceBudgets,
  errorPolicy: internalMemberUsageLimitErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, workspaceId: params.workspaceId }),
  useCase: clearOrganizationWorkspaceBudget,
  present: (budget) => ({ success: true, data: presentWorkspaceBudget(budget) }),
})
