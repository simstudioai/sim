import {
  replaceWorkspaceBudgetTx,
  workspaceBudgetChangedAudit,
} from '@/lib/billing/application/workspace-budgets/use-cases'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import {
  getWorkspaceBudgetMonthUsage,
  readWorkspaceBudgetRow,
} from '@/lib/billing/organizations/workspace-budgets'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { loadAccessRequestMembership } from '@/ee/access-requests/lib/application/authorization'
import { permissionKind } from '@/ee/access-requests/lib/application/kinds/permission'
import {
  decisionFromPreview,
  fingerprintOf,
  readRaisedCreditLimit,
} from '@/ee/access-requests/lib/application/kinds/shared'
import type { AccessRequestKindResolver } from '@/ee/access-requests/lib/application/kinds/types'
import { actingUserId } from '@/ee/access-requests/lib/application/principal'
import { getAccessRequestDeploymentUnavailableReason } from '@/ee/access-requests/lib/catalog'
import { presentAccessRequest, type StoredAccessRequest } from '@/ee/access-requests/lib/repository'
import { isAccessRequestEnabled } from '@/ee/access-requests/lib/settings'
import type { AccessRequestPreview } from '@/ee/access-requests/lib/types'
import {
  loadWorkspaceScope,
  type WorkspaceScopeState,
} from '@/ee/access-requests/lib/workspace-scope'

type WorkspaceBudgetPreview = Extract<
  AccessRequestPreview,
  { resolutionKind: 'workspace_usage_limit' }
>

const SCOPE_UNAVAILABLE: Record<Exclude<WorkspaceScopeState, 'live'>, string> = {
  gone: 'The workspace was deleted or moved to another organization.',
  retired: 'Only team workspaces can have a credit budget.',
  member: 'Only team workspaces can have a credit budget.',
}

function budgetWorkspaceId(row: StoredAccessRequest): string {
  if (!row.workspaceId)
    throw new OrchestrationError('internal', 'Workspace budget request has no workspace')
  return row.workspaceId
}

const BUDGET_TARGET = { kind: 'workspace_usage_limit', id: 'workspace' } as const

/** Why the request can no longer be approved as it stands, or null when it can. */
function budgetUnavailableReason(state: {
  row: StoredAccessRequest
  enabled: boolean
  scope: WorkspaceScopeState
  membership: { membershipId: string; role: string } | null
  hasBudget: boolean
}): string | null {
  const { row, membership } = state
  if (row.status !== 'pending') return 'This request has already been resolved.'
  const deploymentReason = getAccessRequestDeploymentUnavailableReason(BUDGET_TARGET)
  if (deploymentReason) return deploymentReason
  if (!state.enabled) return 'Access requests are turned off for this organization.'
  if (state.scope !== 'live') return SCOPE_UNAVAILABLE[state.scope]
  if (!membership || membership.membershipId !== row.membershipId)
    return 'The requester’s membership changed. Ask them to send a new request.'
  if (membership.role !== 'admin') return 'The requester is no longer an admin of this workspace.'
  if (!state.hasBudget) return 'The workspace no longer has a credit budget.'
  return null
}

/**
 * Everything a budget approval depends on: the request, the workspace still the organization's
 * and live, the requester still the admin of it who filed, the budget as it stands, and requests
 * turned on.
 */
function fingerprintInputs(state: {
  row: StoredAccessRequest
  workspace: WorkspaceScopeState
  membership: { membershipId: string; role: string } | null
  budget: { limitDollars: number; updatedAt: Date } | null
  enabled: boolean
  unavailableReason: string | null
}) {
  return {
    requestId: state.row.id,
    status: state.row.status,
    target: state.row.targetKey,
    workspace: state.workspace,
    membership: state.membership?.membershipId ?? null,
    role: state.membership?.role ?? null,
    budget: state.budget
      ? { limitDollars: state.budget.limitDollars, updatedAt: state.budget.updatedAt.toISOString() }
      : null,
    enabled: state.enabled,
    unavailableReason: state.unavailableReason,
  }
}

/**
 * A workspace admin's request for a higher monthly credit budget for their workspace: approval
 * sets the budget to `newWorkspaceLimitCredits`, which must be above the budget it has now,
 * through the same write as setting it directly.
 */
export const workspaceUsageLimitKind: AccessRequestKindResolver = {
  label: 'workspace credit budget',
  applyField: 'newWorkspaceLimitCredits',
  /** Usage is a billing read, so it is read before any lock is taken; it is not fingerprinted. */
  async prepare(row) {
    const { used } = await getWorkspaceBudgetMonthUsage(row.organizationId, budgetWorkspaceId(row))
    return { budgetCreditsUsed: dollarsToCredits(used) }
  },
  /**
   * The budget write's lock order: the organization mutation lock, then the workspace row FOR
   * SHARE, so a move or archive, which locks that row before the workspace's requests, waits.
   */
  async lock(executor, row) {
    await acquireOrganizationMutationLock(executor, row.organizationId)
    await loadWorkspaceScope(executor, budgetWorkspaceId(row), row.organizationId, {
      lock: 'share',
    })
    return undefined
  },
  async review({ executor: reader, row, prepared, lockingTx }) {
    const executor = lockingTx ?? reader
    const forUpdate = Boolean(lockingTx)
    const workspaceId = budgetWorkspaceId(row)
    const request = await presentAccessRequest(executor, row)
    const scope = await loadWorkspaceScope(executor, workspaceId, row.organizationId)
    const live = scope.state === 'live'
    const membership = live
      ? await loadAccessRequestMembership(
          executor,
          row.requesterId,
          { kind: 'workspace', workspaceId },
          row.organizationId,
          forUpdate
        )
      : null
    const budget = live
      ? await readWorkspaceBudgetRow(executor, row.organizationId, workspaceId, { forUpdate })
      : null
    const enabled = await isAccessRequestEnabled(row.organizationId, executor)
    const unavailableReason = budgetUnavailableReason({
      row,
      enabled,
      scope: scope.state,
      membership,
      hasBudget: budget !== null,
    })
    const fingerprint = fingerprintOf(
      fingerprintInputs({
        row,
        workspace: scope.state,
        membership,
        budget,
        enabled,
        unavailableReason,
      })
    )
    const currentLimitCredits = budget ? dollarsToCredits(budget.limitDollars) : null
    const preview: WorkspaceBudgetPreview = {
      resolutionKind: 'workspace_usage_limit',
      request,
      changes: [],
      impact: {
        memberCount: 0,
        workspaceCount: 1,
        workspaceNames: scope.name ? [scope.name] : [],
        truncated: false,
      },
      group: null,
      currentLimitCredits: null,
      newLimitCredits: null,
      workspaceBudget: {
        workspace: { id: workspaceId, name: scope.name ?? request.targetLabel },
        currentLimitCredits,
        creditsUsed: prepared?.budgetCreditsUsed ?? 0,
        appliedLimitCredits: null,
      },
      fingerprint,
      canApply: !unavailableReason,
      unavailableReason,
    }
    return {
      preview,
      async apply({ executor: tx, decision, source }) {
        const appliedLimitCredits = readRaisedCreditLimit(
          decision.newWorkspaceLimitCredits,
          currentLimitCredits ?? 0,
          'Enter a whole-number workspace credit budget greater than the current budget'
        )
        const previous = await replaceWorkspaceBudgetTx(tx, {
          organizationId: row.organizationId,
          workspaceId,
          creditLimit: appliedLimitCredits,
          setBy: actingUserId(source.actor),
        })
        return {
          decision: decisionFromPreview(preview, {
            workspaceBudget: {
              ...preview.workspaceBudget,
              currentLimitCredits: previous,
              appliedLimitCredits,
            },
          }),
        }
      },
    }
  },
  presentFulfilled: (decision, common) =>
    decision.workspaceBudget
      ? {
          ...common,
          resolutionKind: 'workspace_usage_limit',
          group: null,
          currentLimitCredits: null,
          workspaceBudget: decision.workspaceBudget,
        }
      : permissionKind.presentFulfilled(decision, common),
  projectAudit: (decision, request) =>
    decision.workspaceBudget
      ? [
          workspaceBudgetChangedAudit(
            {
              workspaceId: decision.workspaceBudget.workspace.id,
              creditLimit: decision.workspaceBudget.appliedLimitCredits,
              previousCreditLimit: decision.workspaceBudget.currentLimitCredits,
            },
            { requestId: request.id }
          ),
        ]
      : [],
}
