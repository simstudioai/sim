import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import { creditsToDollars, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  clearWorkspaceBudget,
  getWorkspaceBudgetLimitForUpdate,
  getWorkspaceBudgetMonthUsage,
  getWorkspaceBudgetStatus,
  loadWorkspaceBudgetTarget,
  setWorkspaceBudget,
} from '@/lib/billing/organizations/workspace-budgets'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import {
  authorizeOrganizationAuthority,
  type OrganizationContextFor,
} from '@/lib/core/application/organization-authorization'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

interface OrganizationWorkspaceBudgetInput {
  organizationId: string
  workspaceId: string
}

export interface SetOrganizationWorkspaceBudgetInput extends OrganizationWorkspaceBudgetInput {
  /** Whole credits per budget month. */
  creditLimit: number
}

/** A workspace's credit budget as every surface reports it, in credits. */
export interface WorkspaceBudget {
  /** The monthly budget, or null when the workspace has none. */
  creditLimit: number | null
  /** Credits counted against the workspace's budget this budget month, rounded for display. */
  creditsUsed: number
  /**
   * Whether the budget is used up, so new runs in the workspace are refused: the unrounded dollar
   * comparison admission makes, never one of the rounded credit figures.
   */
  exhausted: boolean
  /** The budget month, `[start, end)`. */
  period: { start: Date; end: Date }
  /**
   * The workspace's pending request for a higher budget. Always null until workspace budget
   * increase requests exist (SIM-1156's follow-up adds the request kind).
   */
  pendingRequestId: string | null
}

/** Used before HTTP parsing as well as within the authorized application lifecycle. */
export function requireHostedWorkspaceBudgets() {
  if (!isHosted) throw new OrchestrationError('not_found', 'Not found')
}

const WORKSPACE_NOT_FOUND = 'Workspace not found'

async function readWorkspaceBudget(
  organizationId: string | null,
  workspaceId: string
): Promise<WorkspaceBudget> {
  const { limit, used, period } = await getWorkspaceBudgetStatus(organizationId, workspaceId)
  return {
    creditLimit: limit === null ? null : dollarsToCredits(limit),
    creditsUsed: dollarsToCredits(used),
    exhausted: limit !== null && used >= limit,
    period,
    pendingRequestId: null,
  }
}

export const getOrganizationWorkspaceBudget = defineAuthorizedOrganizationUseCase({
  operation: workspaceBudgetOperations.read,
  authorizeResource: requireHostedWorkspaceBudgets,
  async execute({ input }: { input: OrganizationWorkspaceBudgetInput }) {
    const { organizationId, workspaceId } = input
    const [target, budget] = await Promise.all([
      loadWorkspaceBudgetTarget(organizationId, workspaceId),
      readWorkspaceBudget(organizationId, workspaceId),
    ])
    if (!target) throw new OrchestrationError('not_found', WORKSPACE_NOT_FOUND)
    /** Member workspaces never take a budget; the settings UI offers none for them. */
    return { ...budget, teamWorkspace: !target.isMemberWorkspace }
  },
})

interface WorkspaceBudgetChange extends WorkspaceBudget {
  previousCreditLimit: number | null
}

/**
 * Same lock order as the member cap writes: the organization mutation lock first (which role
 * changes also take, so a demotion cannot land mid-write), then the actor's authority is rechecked
 * under its member row lock, then the workspace row is locked FOR SHARE (a move or archive waits)
 * and the budget row FOR UPDATE to read the previous budget. An unchanged budget writes nothing.
 * Usage is read first, so nothing that can fail runs after the write commits and loses its audit;
 * the target workspace is checked only under those locks.
 */
async function writeWorkspaceBudget(
  principal: Principal,
  input: OrganizationWorkspaceBudgetInput,
  creditLimit: number | null,
  setBy: string | null
): Promise<WorkspaceBudgetChange> {
  const { organizationId, workspaceId } = input
  const usage = await getWorkspaceBudgetMonthUsage(organizationId, workspaceId)
  const previousCreditLimit = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    await authorizeOrganizationAuthority(principal, workspaceBudgetOperations.update, input, {
      executor: tx,
      forUpdate: true,
    })
    const target = await loadWorkspaceBudgetTarget(organizationId, workspaceId, {
      executor: tx,
      lock: true,
    })
    if (!target) throw new OrchestrationError('not_found', WORKSPACE_NOT_FOUND)
    if (creditLimit !== null && target.isMemberWorkspace) {
      throw new OrchestrationError(
        'conflict',
        'Only team workspaces can have a credit budget; this is a member workspace'
      )
    }
    const previousDollars = await getWorkspaceBudgetLimitForUpdate(tx, organizationId, workspaceId)
    const previous = previousDollars === null ? null : dollarsToCredits(previousDollars)
    if (previous === creditLimit) return previous
    if (creditLimit === null) {
      await clearWorkspaceBudget(tx, workspaceId)
    } else {
      await setWorkspaceBudget(tx, {
        organizationId,
        workspaceId,
        limitDollars: creditsToDollars(creditLimit),
        setBy,
      })
    }
    return previous
  })
  return {
    creditLimit,
    creditsUsed: dollarsToCredits(usage.used),
    exhausted: creditLimit !== null && usage.used >= creditsToDollars(creditLimit),
    period: usage.period,
    pendingRequestId: null,
    previousCreditLimit,
  }
}

type WorkspaceBudgetWriteContext<I> = OrganizationUseCaseContext<
  I,
  OrganizationContextFor<typeof workspaceBudgetOperations.update>
>

function projectBudgetAudit({
  input,
  result,
}: {
  input: OrganizationWorkspaceBudgetInput
  result: WorkspaceBudgetChange
}) {
  if (result.creditLimit === result.previousCreditLimit) return []
  return {
    workspaceId: input.workspaceId,
    action: AuditAction.WORKSPACE_USAGE_BUDGET_CHANGED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: input.workspaceId,
    description:
      result.creditLimit === null
        ? 'Removed the workspace credit budget'
        : `Set the workspace credit budget to ${result.creditLimit} credits per month`,
    metadata: {
      creditLimit: result.creditLimit,
      previousCreditLimit: result.previousCreditLimit,
    },
  }
}

function actingUserId(context: WorkspaceBudgetWriteContext<unknown>['context']): string | null {
  return 'userId' in context ? context.userId : null
}

export const setOrganizationWorkspaceBudget = defineAuthorizedOrganizationUseCase({
  operation: workspaceBudgetOperations.update,
  authorizeResource: requireHostedWorkspaceBudgets,
  execute: ({
    principal,
    input,
    context,
  }: WorkspaceBudgetWriteContext<SetOrganizationWorkspaceBudgetInput>) =>
    writeWorkspaceBudget(principal, input, input.creditLimit, actingUserId(context)),
  projectAudit: projectBudgetAudit,
})

export const clearOrganizationWorkspaceBudget = defineAuthorizedOrganizationUseCase({
  operation: workspaceBudgetOperations.update,
  authorizeResource: requireHostedWorkspaceBudgets,
  execute: ({ principal, input }: WorkspaceBudgetWriteContext<OrganizationWorkspaceBudgetInput>) =>
    writeWorkspaceBudget(principal, input, null, null),
  projectAudit: projectBudgetAudit,
})

/** The budget a workspace's own members see: their workspace's, whichever organization funds it. */
export const getWorkspaceBudget = defineAuthorizedWorkspaceUseCase({
  operation: workspaceBudgetOperations.readForWorkspace,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ context }): Promise<WorkspaceBudget> {
    requireHostedWorkspaceBudgets()
    return readWorkspaceBudget(context.workspaceOrganizationId, context.workspaceId)
  },
})
