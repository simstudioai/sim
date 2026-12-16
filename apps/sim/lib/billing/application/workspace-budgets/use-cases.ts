import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import { creditsToDollars, dollarsToCredits } from '@/lib/billing/credits/conversion'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  clearWorkspaceBudget,
  getWorkspaceBudgetMonthUsage,
  getWorkspaceBudgetStatus,
  loadWorkspaceBudgetTarget,
  readWorkspaceBudgetRow,
  setWorkspaceBudget,
} from '@/lib/billing/organizations/workspace-budgets'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import {
  authorizeOrganizationAuthority,
  type OrganizationContextFor,
} from '@/lib/core/application/organization-authorization'
import { isHosted } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { findLivePendingWorkspaceBudgetRequest } from '@/ee/access-requests/lib/filing'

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
  /** The workspace's pending request for a higher budget, whoever filed it; null when none. */
  pendingRequestId: string | null
}

/** Used before HTTP parsing as well as within the authorized application lifecycle. */
export function requireHostedWorkspaceBudgets() {
  if (!isHosted) throw new OrchestrationError('not_found', 'Not found')
}

const WORKSPACE_NOT_FOUND = 'Workspace not found'

async function readPendingRequestId(
  organizationId: string | null,
  workspaceId: string,
  executor: DbOrTx = db
) {
  if (organizationId === null) return null
  const pending = await findLivePendingWorkspaceBudgetRequest(executor, organizationId, workspaceId)
  return pending?.id ?? null
}

async function readWorkspaceBudget(
  organizationId: string | null,
  workspaceId: string
): Promise<WorkspaceBudget> {
  const [{ limit, used, period }, pendingRequestId] = await Promise.all([
    getWorkspaceBudgetStatus(organizationId, workspaceId),
    readPendingRequestId(organizationId, workspaceId),
  ])
  return {
    creditLimit: limit === null ? null : dollarsToCredits(limit),
    creditsUsed: dollarsToCredits(used),
    exhausted: limit !== null && used >= limit,
    period,
    pendingRequestId,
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
 * Sets the workspace's budget to `creditLimit` whole credits per budget month, or removes it with
 * null, and returns the budget it had. Every budget write runs through here, inside its caller's
 * transaction, after the organization mutation lock (which role changes also take, so a demotion
 * cannot land mid-write) and the actor's authority recheck. It locks the workspace row FOR SHARE
 * (a move or archive waits) and the budget row FOR UPDATE to read the previous budget. An
 * unchanged budget writes nothing. Only a live team workspace of the organization takes one.
 */
export async function replaceWorkspaceBudgetTx(
  tx: DbTransaction,
  params: OrganizationWorkspaceBudgetInput & { creditLimit: number | null; setBy: string | null }
): Promise<number | null> {
  const { organizationId, workspaceId, creditLimit, setBy } = params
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
  const previousRow = await readWorkspaceBudgetRow(tx, organizationId, workspaceId, {
    forUpdate: true,
  })
  const previous = previousRow === null ? null : dollarsToCredits(previousRow.limitDollars)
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
}

/**
 * Usage is read first, so nothing that can fail runs after the write commits and loses its audit;
 * the target workspace is checked only under the write's locks.
 */
async function writeWorkspaceBudget(
  principal: Principal,
  input: OrganizationWorkspaceBudgetInput,
  creditLimit: number | null,
  setBy: string | null
): Promise<WorkspaceBudgetChange> {
  const { organizationId, workspaceId } = input
  const usage = await getWorkspaceBudgetMonthUsage(organizationId, workspaceId)
  /** The pending request is read in the write's transaction too, so nothing fallible runs between the commit and the audit. */
  const { previousCreditLimit, pendingRequestId } = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, organizationId)
    await authorizeOrganizationAuthority(principal, workspaceBudgetOperations.update, input, {
      executor: tx,
      forUpdate: true,
    })
    return {
      previousCreditLimit: await replaceWorkspaceBudgetTx(tx, {
        organizationId,
        workspaceId,
        creditLimit,
        setBy,
      }),
      pendingRequestId: await readPendingRequestId(organizationId, workspaceId, tx),
    }
  })
  return {
    creditLimit,
    creditsUsed: dollarsToCredits(usage.used),
    exhausted: creditLimit !== null && usage.used >= creditsToDollars(creditLimit),
    period: usage.period,
    pendingRequestId,
    previousCreditLimit,
  }
}

type WorkspaceBudgetWriteContext<I> = OrganizationUseCaseContext<
  I,
  OrganizationContextFor<typeof workspaceBudgetOperations.update>
>

/** The audit record of a budget change; `metadata` adds to what every budget change records. */
export function workspaceBudgetChangedAudit(
  change: { workspaceId: string; creditLimit: number | null; previousCreditLimit: number | null },
  metadata: Record<string, unknown> = {}
): WorkspaceUseCaseAuditEntry {
  return {
    workspaceId: change.workspaceId,
    action: AuditAction.WORKSPACE_USAGE_BUDGET_CHANGED,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: change.workspaceId,
    description:
      change.creditLimit === null
        ? 'Removed the workspace credit budget'
        : `Set the workspace credit budget to ${change.creditLimit} credits per month`,
    metadata: {
      ...metadata,
      creditLimit: change.creditLimit,
      previousCreditLimit: change.previousCreditLimit,
    },
  }
}

function projectBudgetAudit({
  input,
  result,
}: {
  input: OrganizationWorkspaceBudgetInput
  result: WorkspaceBudgetChange
}) {
  if (result.creditLimit === result.previousCreditLimit) return []
  return workspaceBudgetChangedAudit({ workspaceId: input.workspaceId, ...result })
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
